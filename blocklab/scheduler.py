from __future__ import annotations

from typing import Any, Callable

SCHEDULERS: dict[str, dict[str, str]] = {
    "fifo": {
        "id": "fifo",
        "name": "FIFO / noop",
        "short": "FIFO",
        "description": "严格按提交顺序派发，作为无重排基线。",
    },
    "deadline": {
        "id": "deadline",
        "name": "mq-deadline 风格",
        "short": "Deadline",
        "description": "读、写、flush 分别有截止时间；未超时优先合并连续顺序读。",
    },
    "flush_first": {
        "id": "flush_first",
        "name": "Flush 优先",
        "short": "Flush-Prio",
        "description": "只要队列中有 flush，就在当前请求结束后立即派发最早的 flush。",
    },
    "seq_batch": {
        "id": "seq_batch",
        "name": "顺序攒批 / 吞吐优先",
        "short": "Seq-Batch",
        "description": "在宽松截止时间内先走完连续顺序流并局部性排序，减少打断和寻道。",
    },
}


def _age(op: dict[str, Any], now_ms: float) -> float:
    return now_ms - float(op["submitted_ms"])


def _fifo_key(op: dict[str, Any]) -> tuple[float, int]:
    return float(op["submitted_ms"]), int(op["order"])


def select_fifo(pending: list[dict[str, Any]], now_ms: float, last: dict[str, Any] | None) -> dict[str, Any]:
    return min(pending, key=_fifo_key)


def select_flush_first(
    pending: list[dict[str, Any]], now_ms: float, last: dict[str, Any] | None
) -> dict[str, Any]:
    flushes = [op for op in pending if op["kind"] == "flush"]
    if flushes:
        return min(flushes, key=_fifo_key)
    return min(pending, key=_fifo_key)


def _deadline_choice(
    pending: list[dict[str, Any]],
    now_ms: float,
    last: dict[str, Any] | None,
    deadlines: dict[str, float],
    flush_grace_ms: float = 0.0,
) -> dict[str, Any]:
    # Expired requests are selected by earliest deadline.
    expired: list[tuple[float, dict[str, Any]]] = []
    for op in pending:
        deadline_at = float(op["submitted_ms"]) + deadlines[op["kind"]]
        if op["kind"] == "flush":
            deadline_at += flush_grace_ms
        if now_ms + 1e-9 >= deadline_at:
            expired.append((deadline_at, op))
    if expired:
        return min(
            expired,
            key=lambda item: (
                item[0],
                float(item[1]["submitted_ms"]),
                int(item[1]["order"]),
            ),
        )[1]

    # Before deadlines: continue the exact sequential LBA stream when possible.
    if last is not None and last["kind"] == "seq_read":
        expected_lba = int(last["lba"]) + int(last["blocks"])
        contiguous = [op for op in pending if op["kind"] == "seq_read" and int(op["lba"]) == expected_lba]
        if contiguous:
            return min(contiguous, key=_fifo_key)

    # Otherwise preserve a read -> write -> flush batch order. Flush is still
    # bounded by its deadline above.
    kind_rank = {"seq_read": 0, "random_write": 1, "flush": 2}
    return min(pending, key=lambda op: (kind_rank[op["kind"]], *_fifo_key(op)))


def select_deadline(
    pending: list[dict[str, Any]], now_ms: float, last: dict[str, Any] | None
) -> dict[str, Any]:
    return _deadline_choice(
        pending,
        now_ms,
        last,
        {"seq_read": 14.0, "random_write": 12.0, "flush": 3.5},
    )


def select_seq_batch(
    pending: list[dict[str, Any]], now_ms: float, last: dict[str, Any] | None
) -> dict[str, Any]:
    return _deadline_choice(
        pending,
        now_ms,
        last,
        # Relaxed deadlines let a full sequential run and write batch drain.
        {"seq_read": 24.0, "random_write": 18.0, "flush": 16.0},
        flush_grace_ms=2.0,
    )


SELECTORS: dict[str, Callable[[list[dict[str, Any]], float, dict[str, Any] | None], dict[str, Any]]] = {
    "fifo": select_fifo,
    "deadline": select_deadline,
    "flush_first": select_flush_first,
    "seq_batch": select_seq_batch,
}


def locality_penalty_ms(op: dict[str, Any], last: dict[str, Any] | None) -> float:
    """Small virtual cost for breaking LBA locality or returning after flush."""
    if last is None:
        return 0.18
    kind = op["kind"]
    last_kind = last["kind"]

    if kind == "seq_read":
        expected_lba = int(last["lba"]) + int(last["blocks"])
        if last_kind == "seq_read" and int(op["lba"]) == expected_lba:
            return 0.02
        if last_kind == "flush":
            # Flush priority inserts a barrier/cache drain and breaks the stream.
            return 2.15
        if last_kind == "random_write":
            return 1.25
        return 0.85

    if kind == "random_write":
        if last_kind == "flush":
            return 0.85
        if last_kind == "seq_read":
            return 0.55
        return 0.12

    # Flush command has command overhead in its base service already.
    return 0.0
