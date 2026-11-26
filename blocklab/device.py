from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any


class FileBlockDevice:
    """A regular file addressed in fixed-size blocks.

    The deterministic simulator uses a virtual clock, while every dispatched
    request is also applied through real ``pread``/``pwrite``/``fsync`` calls.
    ``host_io_ms`` records the real syscall cost for provenance; it does not
    replace the reproducible simulated device-service model.
    """

    def __init__(self, path: str | os.PathLike[str], block_count: int, block_size: int = 4096):
        self.path = Path(path)
        self.block_count = int(block_count)
        self.block_size = int(block_size)
        self.size = self.block_count * self.block_size
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.fd: int | None = None

    def __enter__(self) -> "FileBlockDevice":
        self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        os.ftruncate(self.fd, self.size)
        try:
            os.posix_fallocate(self.fd, 0, self.size)
        except (AttributeError, OSError):
            # Filesystems without fallocate still work after ftruncate.
            pass
        os.fsync(self.fd)
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()

    def close(self) -> None:
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None

    def _offset(self, op: dict[str, Any]) -> int:
        lba = int(op["lba"])
        if lba < 0 or lba + int(op["blocks"]) > self.block_count:
            raise ValueError(f"operation {op['id']} outside block-device bounds")
        return lba * self.block_size

    def apply(self, op: dict[str, Any]) -> float:
        """Apply one operation to the file and return host syscall ms."""
        if self.fd is None:
            raise RuntimeError("device is not open")
        started = time.perf_counter_ns()
        offset = self._offset(op)
        kind = op["kind"]

        if kind == "seq_read":
            remaining = int(op.get("bytes", int(op["blocks"]) * self.block_size))
            pos = offset
            while remaining > 0:
                chunk = os.pread(self.fd, min(1 << 20, remaining), pos)
                if not chunk:
                    raise OSError("short read from block-device file")
                remaining -= len(chunk)
                pos += len(chunk)

        elif kind == "random_write":
            marker = str(op["id"]).encode("ascii", "replace")
            block = bytearray(self.block_size)
            block[: len(marker)] = marker[: self.block_size]
            for block_index in range(int(op["blocks"])):
                os.pwrite(self.fd, bytes(block), offset + block_index * self.block_size)

        elif kind == "flush":
            os.fsync(self.fd)

        else:
            raise ValueError(f"unknown operation kind: {kind}")

        return (time.perf_counter_ns() - started) / 1_000_000.0
