from __future__ import annotations

from pathlib import Path
from typing import Any

from .device import FileBlockDevice
from .scheduler import SELECTORS, locality_penalty_ms
from .workload import copy_ops


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    pos = (len(ordered) - 1) * (p / 100.0)
    low = int(pos)
    high = min(low + 1, len(ordered) - 1)
    frac = pos - low
    return ordered[low] * (1.0 - frac) + ordered[high] * frac


def _classify_dominance(queue_ms: float, service_ms: float) -> tuple[str, str]:
    if queue_ms <= 0.001 and service_ms <= 0.001:
        return "none", "无样本"
    if queue_ms > service_ms * 1.25:
        return "queue", "长队列 / 调度等待"
    if service_ms > queue_ms * 1.25:
        return "device", "设备处理 / 刷盘"
    return "mixed", "队列与设备处理叠加"


def _max_queue_depth(ops: list[dict[str, Any]]) -> int:
    events: list[tuple[float, int]] = []
    for op in ops:
        events.append((float(op["submitted_ms"]), 1))
        events.append((float(op["dispatched_ms"]), -1))
    events.sort(key=lambda item: (item[0], -item[1]))
    depth = 0
    maximum = 0
    for _, delta in events:
        depth += delta
        maximum = max(maximum, depth)
    return maximum


def build_batches(ops: list[dict[str, Any]]) -> list[dict[str, Any]]:
    batches: dict[str, list[dict[str, Any]]] = {}
    for op in ops:
        batches.setdefault(op["batch_id"], []).append(op)

    result: list[dict[str, Any]] = []
    for batch_id, batch_ops in sorted(batches.items()):
        submitted = [float(op["submitted_ms"]) for op in batch_ops]
        completed = [float(op["complete_ms"]) for op in batch_ops]
        totals = [float(op["total_ms"]) for op in batch_ops]
        by_kind: dict[str, int] = {}
        bytes_by_kind: dict[str, int] = {}
        for op in batch_ops:
            by_kind[op["kind"]] = by_kind.get(op["kind"], 0) + 1
            bytes_by_kind[op["kind"]] = bytes_by_kind.get(op["kind"], 0) + int(op["bytes"])

        start = min(submitted)
        end = max(completed)
        seq_batch_ops = [op for op in batch_ops if op["kind"] == "seq_read"]
        seq_bytes = sum(int(op["bytes"]) for op in seq_batch_ops)
        seq_rate = 0.0
        if seq_batch_ops:
            seq_start = min(float(op["submitted_ms"]) for op in seq_batch_ops)
            seq_end = max(float(op["complete_ms"]) for op in seq_batch_ops)
            seq_rate = seq_bytes / 1048576.0 / max((seq_end - seq_start) / 1000.0, 1e-9)
        result.append(
            {
                "batch_id": batch_id,
                "submitted_ms": round(start, 3),
                "complete_ms": round(end, 3),
                "lifetime_ms": round(end - start, 3),
                "op_count": len(batch_ops),
                "counts": by_kind,
                "bytes_by_kind": bytes_by_kind,
                "seq_throughput_mib_s": round(seq_rate, 1),
                "queue_ms_sum": round(sum(float(op["queue_ms"]) for op in batch_ops), 3),
                "service_ms_sum": round(sum(float(op["service_ms"]) for op in batch_ops), 3),
                "max_total_ms": round(max(totals), 3),
                "p95_total_ms": round(percentile(totals, 95), 3),
            }
        )
    return result


def compute_metrics(ops: list[dict[str, Any]]) -> dict[str, Any]:
    horizon = max((float(op["complete_ms"]) for op in ops), default=0.0) - min(
        (float(op["submitted_ms"]) for op in ops), default=0.0
    )
    horizon = max(horizon, 0.001)

    def stats_for(subset: list[dict[str, Any]]) -> dict[str, Any]:
        totals = [float(op["total_ms"]) for op in subset]
        queues = [float(op["queue_ms"]) for op in subset]
        services = [float(op["service_ms"]) for op in subset]
        return {
            "count": len(subset),
            "p50_total_ms": round(percentile(totals, 50), 3),
            "p95_total_ms": round(percentile(totals, 95), 3),
            "p99_total_ms": round(percentile(totals, 99), 3),
            "max_total_ms": round(max(totals, default=0.0), 3),
            "avg_queue_ms": round(sum(queues) / len(queues), 3) if queues else 0.0,
            "avg_service_ms": round(sum(services) / len(services), 3) if services else 0.0,
            "p95_queue_ms": round(percentile(queues, 95), 3),
            "p99_queue_ms": round(percentile(queues, 99), 3),
            "p95_service_ms": round(percentile(services, 95), 3),
            "p99_service_ms": round(percentile(services, 99), 3),
        }

    by_kind = {
        kind: [op for op in ops if op["kind"] == kind]
        for kind in ("seq_read", "random_write", "flush")
    }
    kind_stats = {kind: stats_for(subset) for kind, subset in by_kind.items()}

    seq_ops = by_kind["seq_read"]
    seq_bytes = sum(int(op["bytes"]) for op in seq_ops)
    seq_start = min((float(op["submitted_ms"]) for op in seq_ops), default=0.0)
    seq_end = max((float(op["complete_ms"]) for op in seq_ops), default=0.0)
    seq_span = max(seq_end - seq_start, 0.001)
    seq_service_ms = sum(float(op["service_ms"]) for op in seq_ops)

    queue_area_ms = sum(float(op["queue_ms"]) for op in ops)
    service_by_kind_ms = {
        kind: round(sum(float(op["service_ms"]) for op in subset), 3)
        for kind, subset in by_kind.items()
    }
    completion_ms = sum(float(op["completion_phase_ms"]) for op in ops)

    all_totals = [float(op["total_ms"]) for op in ops]
    tail_cut = percentile(all_totals, 90)
    tail_ops = [op for op in ops if float(op["total_ms"]) >= tail_cut - 1e-9]
    tail_queue = sum(float(op["queue_ms"]) for op in tail_ops) / max(len(tail_ops), 1)
    tail_service = sum(float(op["service_ms"]) for op in tail_ops) / max(len(tail_ops), 1)
    tail_dominance, tail_label = _classify_dominance(tail_queue, tail_service)

    flush_ops = by_kind["flush"]
    flush_tail_cut = percentile([float(op["total_ms"]) for op in flush_ops], 82)
    flush_tail_ops = [op for op in flush_ops if float(op["total_ms"]) >= flush_tail_cut - 1e-9]
    flush_tail_queue = sum(float(op["queue_ms"]) for op in flush_tail_ops) / max(
        len(flush_tail_ops), 1
    )
    flush_tail_service = sum(float(op["service_ms"]) for op in flush_tail_ops) / max(
        len(flush_tail_ops), 1
    )
    flush_dominance, flush_label = _classify_dominance(flush_tail_queue, flush_tail_service)

    return {
        "horizon_ms": round(horizon, 3),
        "operation_count": len(ops),
        "max_queue_depth": _max_queue_depth(ops),
        "avg_queue_depth": round(queue_area_ms / horizon, 2),
        "queue_wait_total_ms": round(queue_area_ms, 3),
        "device_busy_share": round(
            sum(float(op["service_ms"]) for op in ops) / horizon, 3
        ),
        "service_by_kind_ms": service_by_kind_ms,
        "completion_phase_total_ms": round(completion_ms, 3),
        "seq_bytes_mib": round(seq_bytes / 1048576.0, 2),
        "seq_throughput_mib_s": round(seq_bytes / 1048576.0 / (seq_span / 1000.0), 1),
        "seq_device_throughput_mib_s": round(
            seq_bytes / 1048576.0 / max(seq_service_ms / 1000.0, 1e-9), 1
        ),
        "all": stats_for(ops),
        "by_kind": kind_stats,
        "tail": {
            "percentile": 90,
            "cut_ms": round(tail_cut, 3),
            "count": len(tail_ops),
            "avg_queue_ms": round(tail_queue, 3),
            "avg_service_ms": round(tail_service, 3),
            "dominance": tail_dominance,
            "label": tail_label,
        },
        "flush_tail": {
            "percentile": 82,
            "cut_ms": round(flush_tail_cut, 3),
            "count": len(flush_tail_ops),
            "avg_queue_ms": round(flush_tail_queue, 3),
            "avg_service_ms": round(flush_tail_service, 3),
            "dominance": flush_dominance,
            "label": flush_label,
        },
    }


def run_simulation(
    scenario: dict[str, Any],
    scheduler_id: str,
    *,
    device_path: str | Path | None = None,
    apply_to_file: bool = True,
) -> dict[str, Any]:
    if scheduler_id not in SELECTORS:
        raise KeyError(f"unknown scheduler: {scheduler_id}")

    ops = copy_ops(scenario)
    arrival_order = sorted(ops, key=lambda op: (op["submitted_ms"], op["order"]))
    selector = SELECTORS[scheduler_id]
    device: FileBlockDevice | None = None
    if apply_to_file:
        if device_path is None:
            raise ValueError("device_path is required when apply_to_file=True")
        device = FileBlockDevice(device_path, int(scenario["device_blocks"]), int(scenario["block_size"]))
        try:
            device.__enter__()
        except BaseException:
            device.close()
            raise

    try:
        now = 0.0
        arrival_index = 0
        pending: list[dict[str, Any]] = []
        running: dict[str, Any] | None = None
        completed: list[dict[str, Any]] = []
        last: dict[str, Any] | None = None
        total = len(ops)

        while len(completed) < total:
            while (
                arrival_index < total
                and float(arrival_order[arrival_index]["submitted_ms"]) <= now + 1e-9
            ):
                pending.append(arrival_order[arrival_index])
                arrival_index += 1

            if running is None:
                if not pending:
                    if arrival_index < total:
                        now = max(now, float(arrival_order[arrival_index]["submitted_ms"]))
                        continue
                    break

                op = selector(pending, now, last)
                pending.remove(op)
                queue_ms = max(0.0, now - float(op["submitted_ms"]))
                penalty_ms = locality_penalty_ms(op, last)
                service_ms = round(float(op["base_service_ms"]) + penalty_ms, 4)
                device_end_ms = round(now + service_ms, 4)
                complete_ms = round(device_end_ms + float(op["completion_overhead_ms"]), 4)

                host_io_ms: float | None = None
                if device is not None:
                    host_io_ms = round(device.apply(op), 4)

                op.update(
                    {
                        "scheduler": scheduler_id,
                        "dispatched_ms": round(now, 4),
                        "device_start_ms": round(now, 4),
                        "queue_ms": round(queue_ms, 4),
                        "locality_penalty_ms": round(penalty_ms, 4),
                        "service_ms": service_ms,
                        "device_end_ms": device_end_ms,
                        "completion_phase_ms": round(
                            float(op["completion_overhead_ms"]), 4
                        ),
                        "complete_ms": complete_ms,
                        "completed_ms": complete_ms,
                        "total_ms": round(complete_ms - float(op["submitted_ms"]), 4),
                        "host_io_ms": host_io_ms,
                    }
                )
                running = op
                continue

            next_arrival_ms: float | None = None
            if arrival_index < total:
                next_arrival_ms = float(arrival_order[arrival_index]["submitted_ms"])

            if next_arrival_ms is not None and next_arrival_ms < float(running["device_end_ms"]):
                now = next_arrival_ms
                continue

            now = float(running["complete_ms"])
            completed.append(running)
            last = running
            running = None

        metrics = compute_metrics(ops)
        batches = build_batches(ops)
        seq_rates = sorted(
            b["seq_throughput_mib_s"] for b in batches if b["seq_throughput_mib_s"] > 0
        )
        if seq_rates:
            mid = len(seq_rates) // 2
            metrics["seq_batch_throughput_median_mib_s"] = (
                seq_rates[mid]
                if len(seq_rates) % 2
                else round((seq_rates[mid - 1] + seq_rates[mid]) / 2.0, 1)
            )
        else:
            metrics["seq_batch_throughput_median_mib_s"] = 0.0
        return {
            "scheduler": scheduler_id,
            "metrics": metrics,
            "batches": batches,
            "ops": ops,
        }
    finally:
        if device is not None:
            device.close()
