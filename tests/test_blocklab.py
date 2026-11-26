from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from blocklab.device import FileBlockDevice
from blocklab.report import render_html
from blocklab.scheduler import select_fifo
from blocklab.simulator import run_simulation
from blocklab.workload import build_scenarios


class WorkloadTests(unittest.TestCase):
    def test_trace_is_deterministic_and_scheduler_agnostic(self) -> None:
        first = build_scenarios()
        second = build_scenarios()
        self.assertEqual(
            [op["id"] for op in first[0]["ops"]],
            [op["id"] for op in second[0]["ops"]],
        )
        self.assertEqual({s["id"] for s in first}, {"concentrated", "spaced"})
        for scenario in first:
            batches = {op["batch_id"] for op in scenario["ops"]}
            self.assertGreaterEqual(len(batches), 10)
            self.assertTrue(any(op["kind"] == "flush" for op in scenario["ops"]))


class SimulationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.scenarios = build_scenarios()

    def test_every_operation_has_ordered_phases(self) -> None:
        for scenario in self.scenarios:
            result = run_simulation(scenario, "deadline", apply_to_file=False)
            self.assertEqual(len(result["ops"]), len(scenario["ops"]))
            for op in result["ops"]:
                self.assertLessEqual(op["submitted_ms"], op["dispatched_ms"] + 1e-9)
                self.assertLessEqual(op["dispatched_ms"], op["device_end_ms"] + 1e-9)
                self.assertLessEqual(op["device_end_ms"], op["complete_ms"] + 1e-9)
                self.assertAlmostEqual(
                    op["total_ms"],
                    op["complete_ms"] - op["submitted_ms"],
                    places=3,
                )
                self.assertGreaterEqual(op["queue_ms"], 0)
                self.assertGreater(op["service_ms"], 0)

    def test_empty_trace_returns_zeroed_metrics(self) -> None:
        result = run_simulation({"id": "empty", "ops": []}, "fifo", apply_to_file=False)
        self.assertEqual(result["ops"], [])
        self.assertEqual(result["metrics"]["operation_count"], 0)
        self.assertEqual(result["metrics"]["horizon_ms"], 0.001)
        self.assertEqual(result["metrics"]["all"]["p99_total_ms"], 0.0)

    def test_fifo_selector_uses_submission_order(self) -> None:
        ops = [
            {"id": "later-id", "submitted_ms": 5.0, "order": 9},
            {"id": "early", "submitted_ms": 1.0, "order": 2},
        ]
        self.assertEqual(select_fifo(ops, 6.0, None)["id"], "early")

    def test_concentrated_workload_shows_priority_tradeoff(self) -> None:
        scenario = next(s for s in self.scenarios if s["id"] == "concentrated")
        flush_prio = run_simulation(scenario, "flush_first", apply_to_file=False)["metrics"]
        throughput = run_simulation(scenario, "seq_batch", apply_to_file=False)["metrics"]

        self.assertLess(
            flush_prio["by_kind"]["flush"]["p99_total_ms"],
            throughput["by_kind"]["flush"]["p99_total_ms"] * 0.75,
        )
        self.assertGreater(
            throughput["seq_batch_throughput_median_mib_s"],
            flush_prio["seq_batch_throughput_median_mib_s"] * 1.5,
        )
        self.assertEqual(throughput["flush_tail"]["dominance"], "queue")

    def test_spaced_workload_tail_is_device_service_not_queue(self) -> None:
        scenario = next(s for s in self.scenarios if s["id"] == "spaced")
        result = run_simulation(scenario, "flush_first", apply_to_file=False)
        self.assertEqual(result["metrics"]["flush_tail"]["dominance"], "device")
        self.assertLess(result["metrics"]["flush_tail"]["avg_queue_ms"], 2.0)


class FileDeviceTests(unittest.TestCase):
    def test_pread_pwrite_fsync_are_applied(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "device.img"
            with FileBlockDevice(path, block_count=16, block_size=4096) as device:
                write_op = {"id": "w1", "kind": "random_write", "lba": 2, "blocks": 1}
                flush_op = {"id": "f1", "kind": "flush", "lba": 0, "blocks": 0}
                read_op = {"id": "r1", "kind": "seq_read", "lba": 2, "blocks": 1}
                self.assertGreaterEqual(device.apply(write_op), 0)
                self.assertGreaterEqual(device.apply(flush_op), 0)
                self.assertGreaterEqual(device.apply(read_op), 0)
            self.assertEqual(path.stat().st_size, 16 * 4096)


class ReportTests(unittest.TestCase):
    def test_html_embeds_data_and_interactive_containers(self) -> None:
        scenarios = build_scenarios()
        report = {
            "generated_at": "test",
            "device": {"size_mib": 128},
            "schedulers": {"fifo": {"short": "FIFO", "name": "FIFO"}},
            "scenarios": [
                {
                    "id": scenarios[0]["id"],
                    "runs": {
                        "fifo": run_simulation(scenarios[0], "fifo", apply_to_file=False)
                    },
                }
            ],
        }
        html = render_html(report)
        self.assertIn('id="report-data"', html)
        self.assertIn('id="timeline"', html)
        self.assertIn('id="drill"', html)
        data_text = html.split('<script id="report-data" type="application/json">', 1)[1].split(
            "</script>", 1
        )[0]
        data = json.loads(data_text.replace("<\\/", "</"))
        self.assertEqual(data["scenarios"][0]["id"], "concentrated")


if __name__ == "__main__":
    unittest.main()
