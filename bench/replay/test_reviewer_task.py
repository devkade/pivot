import copy
import importlib.util
import json
import shlex
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
FIXTURES = HERE / "fixtures" / "reviewer_task"
sys.path.insert(0, str(HERE))
import reviewer_task as replay


class ReviewerTaskTests(unittest.TestCase):
    def run_fixture(self, verdicts):
        calls = []
        answers = iter(verdicts)

        def reviewer(request):
            calls.append(copy.deepcopy(request))
            return {"content": next(answers), "input_tokens": 100, "output_tokens": 10}

        result = replay.run(FIXTURES / "cases.json", FIXTURES / "labels.json",
                            {"model": "fixture-model", "max_tokens": 100}, reviewer, "fixture")
        return result, calls

    def test_only_verbatim_task_block_changes(self):
        report, calls = self.run_fixture(["pass", "fail", "pass", "pass", "abstain", "pass"])
        cases = {pair["id"]: pair for pair in report["pairs"]}
        self.assertEqual(len(calls), 6)
        for pair in cases.values():
            self.assertTrue(replay.task_only_change(pair))
        brief, plus = cases["wording-disagreement"]["arms"].values()
        self.assertEqual(brief["request"]["messages"][2], plus["request"]["messages"][2])
        self.assertNotIn("Expected verdict", json.dumps(calls))
        self.assertNotIn("labels", json.dumps(calls))
        self.assertTrue(plus["request"]["messages"][1]["content"].endswith("  even if there is only one row.\r\n"))
        self.assertEqual(brief["request"]["messages"][1]["content"],
                         "Delivered brief:\nWrite the number of rows in rows.txt to the output file.\n")
        tampered = copy.deepcopy(cases["wording-disagreement"])
        tampered["arms"]["brief_plus_task"]["request"]["messages"][2]["content"] = "different evidence"
        self.assertFalse(replay.task_only_change(tampered))

    def test_summarizes_flips_abstentions_and_cost_without_unsettled_correctness(self):
        report, _ = self.run_fixture(["pass", "fail", "fail", "pass", "abstain", "pass"])
        summary = replay.summarize(report["pairs"])
        self.assertEqual(summary["assessed_pairs"], 2)
        self.assertEqual(summary["unsettled_pairs"], 1)
        self.assertEqual(summary["true_flips"], 1)
        self.assertEqual(summary["false_flips"], 1)
        self.assertEqual(summary["arms"]["brief_only"]["abstentions"], 1)
        self.assertEqual(summary["arms"]["brief_only"]["input_tokens"], 300)
        self.assertEqual(summary["arms"]["brief_plus_task"]["output_tokens"], 30)
        report, _ = self.run_fixture(["pass", "fail", "pass", "pass", "pass", "fail"])
        self.assertEqual(replay.summarize(report["pairs"])["false_flips"], 0)

    def test_invalid_response_is_error_not_abstention_and_pair_still_runs(self):
        report, calls = self.run_fixture(["probably pass", "fail", "pass", "pass", "abstain", "pass"])
        self.assertEqual(len(calls), 6)
        summary = replay.summarize(report["pairs"])
        self.assertEqual(summary["arms"]["brief_only"]["errors"], 1)
        self.assertEqual(summary["arms"]["brief_only"]["abstentions"], 1)
        self.assertEqual(summary["arms"]["brief_only"]["input_tokens"], 300)
        self.assertEqual(summary["true_flips"], 0)

    def test_explorer_rechecks_requests_and_shows_each_arm(self):
        module_path = HERE.parent / "explorer" / "build.py"
        spec = importlib.util.spec_from_file_location("bench_explorer", module_path)
        explorer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(explorer)
        report, _ = self.run_fixture(["pass", "fail", "pass", "pass", "abstain", "pass"])
        with tempfile.TemporaryDirectory() as tmp, patch.object(explorer, "RES", Path(tmp)), patch.object(explorer, "OUT", Path(tmp)):
            (Path(tmp) / "reviewer_task.json").write_text(json.dumps(report), encoding="utf-8")
            explorer.render_reviewer_task()
            html = (Path(tmp) / "reviewer-task.html").read_text(encoding="utf-8")
            self.assertIn("브리프만", html)
            self.assertIn("원문 추가", html)
            self.assertIn("원문 블록만 추가됨", html)
            self.assertIn("&lt;count&gt;", html)
            report["pairs"][0]["arms"]["brief_plus_task"]["request"]["model"] = "different"
            (Path(tmp) / "reviewer_task.json").write_text(json.dumps(report), encoding="utf-8")
            explorer.render_reviewer_task()
            html = (Path(tmp) / "reviewer-task.html").read_text(encoding="utf-8")
            self.assertIn("원문 외 차이 있음", html)

    def test_cli_writes_report_and_json_using_runner_adapter(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp)
            subprocess.run([sys.executable, str(HERE / "reviewer_task.py"), str(FIXTURES / "cases.json"),
                            "--labels", str(FIXTURES / "labels.json"), "--model", "fixture-model",
                            "--out", str(output), "--runner", f"{shlex.quote(sys.executable)} "
                            f"{shlex.quote(str(FIXTURES / 'fake_reviewer.py'))}"], check=True)
            report = json.loads((output / "reviewer_task.json").read_text(encoding="utf-8"))
            self.assertEqual(replay.summarize(report["pairs"])["true_flips"], 1)
            self.assertIn("Agreement control", (output / "reviewer_task.md").read_text(encoding="utf-8"))
