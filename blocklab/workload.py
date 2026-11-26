from __future__ import annotations

import random
from copy import deepcopy
from typing import Any

BLOCK_SIZE = 4096
SEQ_BLOCKS = 32  # 128 KiB sequential request
KIND_LABELS = {
    "seq_read": "顺序读",
    "random_write": "随机写",
    "flush": "主动刷盘",
}


def _op(
    *,
    op_id: str,
    batch_id: str,
    kind: str,
    submitted_ms: float,
    rng: random.Random,
    order: int,
    lba: int = 0,
    blocks: int = 1,
    flush_index: int | None = None,
) -> dict[str, Any]:
    """Create one trace operation with scheduler-independent service noise."""
    if kind == "seq_read":
        # A fast contiguous request: roughly 180-220 MiB/s in this simple model.
        base_service_ms = round(0.20 + blocks * 0.014 + rng.uniform(-0.025, 0.07), 3)
    elif kind == "random_write":
        # Sub-millisecond to ~1.2 ms 4 KiB random writes, with occasional GC wobble.
        base_service_ms = round(0.42 + rng.random() * 0.62, 3)
        if rng.random() < 0.14:
            base_service_ms += round(rng.uniform(0.45, 1.25), 3)
    elif kind == "flush":
        # Cache/FS journal flush. Every sixth flush has a device-side tail spike.
        base_service_ms = round(3.0 + rng.random() * 2.1, 3)
        if flush_index is not None and flush_index % 6 == 5:
            base_service_ms += round(rng.uniform(5.5, 10.5), 3)
    else:
        raise ValueError(f"unknown operation kind: {kind}")

    completion_overhead_ms = round(0.018 + rng.random() * 0.055, 4)
    return {
        "id": op_id,
        "batch_id": batch_id,
        "kind": kind,
        "submitted_ms": round(submitted_ms, 3),
        "lba": int(lba),
        "blocks": int(blocks),
        "bytes": int(blocks * BLOCK_SIZE),
        "order": int(order),
        "base_service_ms": max(0.05, base_service_ms),
        "completion_overhead_ms": completion_overhead_ms,
    }


def build_scenarios(seed: int = 26110890) -> list[dict[str, Any]]:
    """Build the two required workload shapes from one deterministic seed.

    Every scheduler receives a deep copy of exactly the same operation list.
    """
    rng = random.Random(seed)
    scenarios: list[dict[str, Any]] = []

    # ------------------------------------------------------------------
    # Workload A: concentrated flush bursts.
    # A long sequential queue and random writes are followed by a tight group
    # of flushes in every batch. The device is close to saturation, so FIFO /
    # throughput batching creates large scheduler queues before the flushes.
    # ------------------------------------------------------------------
    ops: list[dict[str, Any]] = []
    order = 0
    seq_lba = 0
    global_flush_index = 0
    batch_count = 10
    batch_period_ms = 54.0

    for batch in range(batch_count):
        batch_id = f"C{batch + 1:02d}"
        t0 = batch * batch_period_ms

        seq_count = 18
        for j in range(seq_count):
            ops.append(
                _op(
                    op_id=f"c-{batch:02d}-r{j:02d}",
                    batch_id=batch_id,
                    kind="seq_read",
                    submitted_ms=t0 + j * 0.10,
                    rng=rng,
                    order=order,
                    lba=seq_lba,
                    blocks=SEQ_BLOCKS,
                )
            )
            seq_lba += SEQ_BLOCKS
            order += 1

        write_count = 14
        for j in range(write_count):
            submitted = t0 + 0.8 + rng.random() * 15.0
            lba = 24576 + rng.randrange(0, 6000)
            ops.append(
                _op(
                    op_id=f"c-{batch:02d}-w{j:02d}",
                    batch_id=batch_id,
                    kind="random_write",
                    submitted_ms=submitted,
                    rng=rng,
                    order=order,
                    lba=lba,
                    blocks=1,
                )
            )
            order += 1

        # Four flush submissions packed into ~2 ms, while earlier requests
        # can still be queued.
        for j in range(4):
            ops.append(
                _op(
                    op_id=f"c-{batch:02d}-f{j}",
                    batch_id=batch_id,
                    kind="flush",
                    blocks=0,
                    submitted_ms=t0 + 6.0 + j * 0.55,
                    rng=rng,
                    order=order,
                    flush_index=global_flush_index,
                )
            )
            global_flush_index += 1
            order += 1

    ops.sort(key=lambda op: (op["submitted_ms"], op["order"]))
    scenarios.append(
        {
            "id": "concentrated",
            "name": "集中刷盘批次",
            "subtitle": "长顺序读队列 + 随机写 + 每批 4 个紧密提交的 flush",
            "question": "长尾主要来自长队列，还是 flush 自身的设备处理？",
            "seed": seed,
            "rng_stream": "shared build_scenarios stream (concentrated then spaced)",
            "block_size": BLOCK_SIZE,
            "device_blocks": 32768,
            "ops": ops,
        }
    )

    # ------------------------------------------------------------------
    # Workload B: spaced flushes.
    # One flush per 52 ms interval against a fresh sequential scan and random
    # writes. Device utilization is lower; queues usually drain before flush.
    # ------------------------------------------------------------------
    ops = []
    order = 0
    seq_lba = 0
    global_flush_index = 0
    batch_count = 12
    batch_period_ms = 52.0

    for batch in range(batch_count):
        batch_id = f"I{batch + 1:02d}"
        t0 = batch * batch_period_ms

        seq_count = 20
        for j in range(seq_count):
            ops.append(
                _op(
                    op_id=f"i-{batch:02d}-r{j:02d}",
                    batch_id=batch_id,
                    kind="seq_read",
                    submitted_ms=t0 + j * 0.08,
                    rng=rng,
                    order=order,
                    lba=seq_lba,
                    blocks=SEQ_BLOCKS,
                )
            )
            seq_lba += SEQ_BLOCKS
            order += 1

        write_count = 16
        for j in range(write_count):
            submitted = t0 + rng.random() * 18.0
            lba = 24576 + rng.randrange(0, 6000)
            ops.append(
                _op(
                    op_id=f"i-{batch:02d}-w{j:02d}",
                    batch_id=batch_id,
                    kind="random_write",
                    submitted_ms=submitted,
                    rng=rng,
                    order=order,
                    lba=lba,
                    blocks=1,
                )
            )
            order += 1

        ops.append(
            _op(
                op_id=f"i-{batch:02d}-f0",
                batch_id=batch_id,
                kind="flush",
                blocks=0,
                submitted_ms=t0 + 30.0,
                rng=rng,
                order=order,
                flush_index=global_flush_index,
            )
        )
        global_flush_index += 1
        order += 1

    ops.sort(key=lambda op: (op["submitted_ms"], op["order"]))
    scenarios.append(
        {
            "id": "spaced",
            "name": "间隔刷盘批次",
            "subtitle": "每 52 ms 仅一个 flush，顺序流与随机写持续到达",
            "question": "队列较短时，是否还值得让 flush 打断顺序流？",
            "seed": seed,
            "rng_stream": "shared build_scenarios stream (concentrated then spaced)",
            "block_size": BLOCK_SIZE,
            "device_blocks": 32768,
            "ops": ops,
        }
    )
    return scenarios


def copy_ops(scenario: dict[str, Any]) -> list[dict[str, Any]]:
    """Return an isolated trace copy for one scheduler run."""
    return deepcopy(scenario["ops"])
