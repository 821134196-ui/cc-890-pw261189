from __future__ import annotations

import argparse
from pathlib import Path

from .report import build_report, write_report


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="blocklab",
        description="File-backed block-device scheduler simulator and interactive report.",
    )
    parser.add_argument("--out", default="results", help="report output directory")
    parser.add_argument(
        "--device-file",
        default=".blocklab/block-device.img",
        help="regular file used as the block device image",
    )
    parser.add_argument("--seed", type=int, default=26110890, help="deterministic workload seed")
    parser.add_argument(
        "--no-file-io",
        action="store_true",
        help="skip real pread/pwrite/fsync calls (faster tests; virtual timing unchanged)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    device_path = Path(args.device_file)
    if not args.no_file_io:
        device_path.parent.mkdir(parents=True, exist_ok=True)

    report = build_report(
        device_path=device_path,
        seed=args.seed,
        apply_to_file=not args.no_file_io,
    )
    html_path, json_path = write_report(args.out, report)
    print(f"BlockLab report written: {html_path}")
    print(f"Machine-readable data:  {json_path}")
    if not args.no_file_io:
        print(f"Block-device image:     {device_path} ({report['device']['size_mib']:.0f} MiB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
