import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
FIXTURES = HERE / "fixtures" / "rubric_coverage"
sys.path.insert(0, str(HERE.parent / "explorer"))
import build
import rubric_coverage


class RubricCoverageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        shutil.copytree(FIXTURES, self.root, dirs_exist_ok=True)

    def run_report(self):
        return subprocess.run([
            sys.executable, rubric_coverage.__file__,
            str(self.root / "labels.json"), str(self.root / "reviews.json"),
            "--json", str(self.root / "rubric_coverage.json"),
            "--markdown", str(self.root / "rubric_coverage.md"),
        ], capture_output=True, text=True)

    def test_separate_coverage_from_decisions_in_cli_and_explorer(self):
        result = self.run_report()
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads((self.root / "rubric_coverage.json").read_text())
        tune, check = report["samples"]
        self.assertEqual(tune["missing"], ["total"])
        self.assertEqual([r["comparison"] for r in tune["criteria"]], ["correct", "error", "out-of-scope"])
        self.assertEqual(report["totals"]["tuning"], {
            "reviews": 1, "required": 3, "covered": 2, "missing": 1, "added": 1,
            "decided": 2, "errors": 1, "unproven": 0,
        })
        self.assertEqual(check["split"], "validation")
        self.assertEqual(report["totals"]["validation"]["errors"], 0)
        self.assertEqual(report["totals"]["validation"]["missing"], 0)
        self.assertIn("Synthetic example", (self.root / "rubric_coverage.md").read_text())
        with patch.object(build, "RES", self.root):
            section = build.rubric_coverage_section()
        self.assertIn("<td>total</td><td>B4</td><td>Numeric 20</td><td>missed</td><td>B4 stores 0, not 20</td><td>필수 요건 누락</td>", section)
        self.assertIn("<td>balance</td><td>met</td><td>met</td><td>판정 일치</td>", section)
        self.assertIn("<td>tax</td><td>met</td><td>missed</td><td>판정 오류</td>", section)
        self.assertIn("<td>B5 is USD</td><td>—</td><td>met</td><td>—</td><td>범위 밖 기준</td>", section)
        self.assertIn("검증 (별도 산출물)", section)

    def test_no_audit_is_not_zero_errors(self):
        with patch.object(build, "RES", self.root):
            self.assertEqual(build.rubric_coverage_section(), "")

    def test_rejects_artifact_changed_after_labeling(self):
        (self.root / "tuning.csv").write_text("different\n")
        result = self.run_report()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SHA-256 mismatch", result.stderr)
        self.assertFalse((self.root / "rubric_coverage.json").exists())

    def test_rejects_artifact_reused_under_a_new_id_in_validation(self):
        path = self.root / "labels.json"
        labels = json.loads(path.read_text())
        labels["artifacts"]["ledger-check"].update(labels["artifacts"]["ledger-tune"], split="validation")
        path.write_text(json.dumps(labels))
        result = self.run_report()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("both tuning and validation", result.stderr)

    def test_requires_explicit_mapping_for_every_archived_judgment(self):
        path = self.root / "reviews.json"
        reviews = json.loads(path.read_text())
        del reviews[0]["criteria"]["C"]
        path.write_text(json.dumps(reviews))
        result = self.run_report()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("criterion mapping must match", result.stderr)

    def test_unproven_is_reported_separately(self):
        path = self.root / "tuning.verdict.txt"
        raw = json.loads(path.read_text().removeprefix("verdict "))
        raw["criteria"][1]["result"] = "unproven"
        path.write_text("verdict " + json.dumps(raw))
        result = self.run_report()
        self.assertEqual(result.returncode, 0, result.stderr)
        tuning = json.loads((self.root / "rubric_coverage.json").read_text())["totals"]["tuning"]
        self.assertEqual((tuning["decided"], tuning["errors"], tuning["unproven"]), (1, 0, 1))
