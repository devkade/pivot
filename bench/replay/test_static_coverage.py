import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from static_coverage import analyze

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "fixtures" / "static_coverage" / "replay.json"


class StaticCoverageTest(unittest.TestCase):
    def setUp(self):
        self.archive = json.loads(FIXTURE.read_text(encoding="utf-8"))

    def test_clean_static_and_task_fix_do_not_hide_regression(self):
        report = analyze(self.archive)
        clean = report["patches"][0]
        self.assertEqual(clean["static_profile"], "clean")
        self.assertEqual(clean["task_fix"], "pass")
        self.assertEqual(clean["regression"], "fail")
        self.assertEqual(clean["pass_to_pass"]["failed"], ["legacy"])
        summary = report["summary"]
        self.assertEqual(summary["per_test_regression"], {"numerator": 2, "denominator": 4, "rate": 0.5})
        self.assertEqual(summary["per_patch_regression"], {"numerator": 2, "denominator": 2, "rate": 1.0})
        self.assertEqual(summary["static_clean_with_regression"]["numerator"], 1)

    def test_selected_pass_misses_unselected_failure(self):
        report = analyze(self.archive)
        selected = report["patches"][1]["selected"]
        self.assertEqual(selected["missed_failures"], ["unselected-legacy"])
        self.assertEqual(selected["results"]["passed"], ["selected-stable"])
        self.assertEqual(selected["unselected"], ["unselected-legacy"])
        summary = report["summary"]
        self.assertEqual(summary["selector"]["coverage"], {"numerator": 1, "denominator": 2, "rate": 0.5})
        self.assertEqual(summary["selector"]["failure_coverage"]["numerator"], 0)
        self.assertEqual(summary["selector"]["paired_seconds"], {"selected": 4, "full": 10})

    def test_errors_missing_evidence_and_empty_selection_are_not_passes(self):
        patch = self.archive["patches"][1]
        patch["full"]["results"] = {"selected-stable": "pass"}
        patch["selected"]["tests"] = []
        patch["selected"]["results"] = {}
        report = analyze(self.archive)
        row = report["patches"][1]
        self.assertEqual(row["task_fix"], "unknown")
        self.assertEqual(row["regression"], "unknown")
        self.assertEqual(row["static"]["dependencies"]["status"], "not_run")
        self.assertEqual(row["selected"]["results"]["passed"], [])
        summary = report["summary"]
        self.assertEqual(summary["checks"]["typecheck"], {"pass": 1, "diagnostics": 0, "error": 1, "not_run": 0, "seconds": 4})
        self.assertEqual(summary["checks"]["dependencies"]["not_run"], 1)
        self.assertEqual(summary["per_patch_regression"]["denominator"], 1)
        self.assertEqual(summary["per_test_regression"]["denominator"], 3)
        self.assertEqual(summary["selector"]["failure_coverage"]["rate"], None)

    def test_missing_selected_result_is_not_a_selector_omission(self):
        patch = self.archive["patches"][1]
        patch["selected"]["tests"].append("unselected-legacy")
        selected = analyze(self.archive)["patches"][1]["selected"]
        self.assertEqual(selected["missed_failures"], [])
        self.assertEqual(selected["results"]["unknown"], ["unselected-legacy"])

    def test_invalid_profile_membership_and_unselected_results_rejected(self):
        patch = self.archive["patches"][1]
        patch["static"].pop("dependencies")
        with self.assertRaisesRegex(ValueError, "profile"):
            analyze(self.archive)
        patch["static"]["dependencies"] = {"status": "not_run"}
        patch["selected"]["results"]["unselected-legacy"] = "pass"
        with self.assertRaisesRegex(ValueError, "unexpected test"):
            analyze(self.archive)

    def test_cli_writes_both_reports(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            json_path, markdown_path = output / "result.json", output / "report.md"
            subprocess.run([sys.executable, str(HERE / "static_coverage.py"), str(FIXTURE),
                            "--json", str(json_path), "--markdown", str(markdown_path)], check=True)
            self.assertEqual(json.loads(json_path.read_text(encoding="utf-8")), analyze(self.archive))
            text = markdown_path.read_text(encoding="utf-8")
            self.assertIn("Per-test regression | 2/4 (50.0%)", text)
            self.assertIn("Per-patch regression | 2/2 (100.0%)", text)
            self.assertIn("unselected-legacy", text)
            self.assertIn("checker crashed", text)
            self.assertIn("toolchain unavailable", text)

    def test_cli_imports_swe_harbor_trial_into_replayable_manifest(self):
        index = FIXTURE.parent / "harbor" / "index.json"
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            json_path = output / "result.json"
            manifest = output / "manifest.json"
            subprocess.run([sys.executable, str(HERE / "static_coverage.py"), str(index), "--swe-archive",
                            "--json", str(json_path), "--markdown", str(output / "report.md"),
                            "--manifest", str(manifest)], check=True)
            report = json.loads(json_path.read_text(encoding="utf-8"))
            self.assertEqual(report, analyze(json.loads(manifest.read_text(encoding="utf-8"))))
            row = report["patches"][0]
            self.assertEqual(row["task_fix"], "pass")
            self.assertEqual(row["pass_to_pass"], {"failed": ["legacy"], "passed": ["stable"],
                                                  "unknown": ["conflicting", "skipped", "unreported"]})
            self.assertEqual(row["static"]["lint"]["status"], "pass")
            self.assertEqual(row["static"]["typecheck"]["status"], "not_run")
            self.assertEqual(row["full"]["seconds"], 9)
            self.assertIsNone(row["selected"])

    def test_harbor_reward_is_not_per_test_evidence_when_output_is_missing(self):
        index = FIXTURE.parent / "harbor" / "index.json"
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            spec = json.loads(index.read_text(encoding="utf-8"))
            spec["patches"][0]["trial"] = str(output)
            spec["patches"][0]["config"] = str(index.parent / spec["patches"][0]["config"])
            (output / "result.json").write_text('{"verifier_result":{"rewards":{"item-1": 1}}}', encoding="utf-8")
            json_path = output / "result-report.json"
            index_path = output / "index.json"
            index_path.write_text(json.dumps(spec), encoding="utf-8")
            subprocess.run([sys.executable, str(HERE / "static_coverage.py"), str(index_path), "--swe-archive",
                            "--json", str(json_path), "--markdown", str(output / "report.md")], check=True)
            row = json.loads(json_path.read_text(encoding="utf-8"))["patches"][0]
            self.assertEqual(row["task_fix"], "unknown")
            self.assertEqual(row["regression"], "unknown")
            self.assertIsNone(row["full"]["seconds"])
