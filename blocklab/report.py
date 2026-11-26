from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .scheduler import SCHEDULERS
from .simulator import run_simulation
from .workload import build_scenarios

WEB_DIR = Path(__file__).resolve().parent.parent / "web"


def build_report(
    *,
    device_path: str | Path,
    seed: int = 26110890,
    apply_to_file: bool = True,
) -> dict[str, Any]:
    scenarios = build_scenarios(seed=seed)
    report_scenarios: list[dict[str, Any]] = []

    for scenario in scenarios:
        runs: dict[str, Any] = {}
        for scheduler_id in SCHEDULERS:
            runs[scheduler_id] = run_simulation(
                scenario,
                scheduler_id,
                device_path=device_path,
                apply_to_file=apply_to_file,
            )

        report_scenarios.append(
            {
                key: value
                for key, value in scenario.items()
                if key != "ops"
            }
            | {"runs": runs}
        )

    first = scenarios[0]
    return {
        "schema": "blocklab-report-v1",
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "version": "1.0.0",
        "clock": "deterministic virtual milliseconds; host syscall time is separate",
        "device": {
            "path": str(device_path),
            "block_size": first["block_size"],
            "block_count": first["device_blocks"],
            "size_mib": first["block_size"] * first["device_blocks"] / 1048576.0,
            "syscalls": "pread / pwrite / fsync",
        },
        "schedulers": SCHEDULERS,
        "scenarios": report_scenarios,
    }


def render_html(report: dict[str, Any]) -> str:
    template = (WEB_DIR / "template.html").read_text(encoding="utf-8")
    css = (WEB_DIR / "styles.css").read_text(encoding="utf-8")
    app_js = (WEB_DIR / "app.js").read_text(encoding="utf-8")
    report_json = json.dumps(report, ensure_ascii=False, separators=(",", ":"))
    # Prevent a literal </script> sequence from terminating the data island.
    report_json = report_json.replace("</", "<\\/")

    return (
        template.replace("__BLOCKLAB_CSS__", css)
        .replace("__BLOCKLAB_DATA__", report_json)
        .replace("__BLOCKLAB_APP_JS__", app_js)
    )


def write_report(out_dir: str | Path, report: dict[str, Any]) -> tuple[Path, Path]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    json_path = out / "report.json"
    html_path = out / "index.html"
    json_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    html_path.write_text(render_html(report), encoding="utf-8")
    return html_path, json_path
