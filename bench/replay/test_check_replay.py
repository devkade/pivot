import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import check_replay


FIXTURE = HERE / "fixtures" / "check_replay"


class CheckReplayTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.archive = self.root / "archive"
        shutil.copytree(FIXTURE, self.archive)
        self.artifacts = json.loads((self.archive / "audit.json").read_text())["artifacts"]

    def check(self, name, script, *, command=None, authorship="builder-authored"):
        return {
            "id": name, "file": "check.sh", "archived_file": script,
            "sha256": hashlib.sha256((self.archive / script).read_bytes()).hexdigest(),
            "command": command or "sh check.sh", "authorship": authorship,
            "assertion_exit": 1,
        }

    def run_cli(self, checks=None, *, trusted=True):
        manifest = self.archive / "audit.json"
        if checks is not None:
            manifest.write_text(json.dumps({"artifacts": self.artifacts, "checks": checks}), encoding="utf-8")
        report = self.root / "report.md"
        data = self.root / "report.json"
        args = [sys.executable, check_replay.__file__, str(manifest),
                "--json", str(data), "--markdown", str(report)]
        if trusted:
            args += ["--trusted"]
        result = subprocess.run(args, cwd=self.root, capture_output=True, text=True, timeout=10)
        if not trusted:
            return result
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(data.read_text()), report.read_text()

    def test_fail_to_pass_can_hide_false_accept_and_other_check_false_rejects(self):
        weak = self.check("weak", "weak.sh")
        strict = self.check("strict", "strict.sh", authorship="independently-specified")
        report, markdown = self.run_cli([weak, strict])
        weak_row, strict_row = report["checks"]
        self.assertTrue(weak_row["fail_to_pass"])
        self.assertEqual([r["status"] for r in weak_row["replays"]], ["assertion_failure", "pass", "pass"])
        self.assertEqual([r["finding"] for r in weak_row["replays"]], [None, None, "false_accept"])
        self.assertFalse(strict_row["fail_to_pass"])
        self.assertEqual(strict_row["replays"][1]["finding"], "false_reject")
        self.assertEqual(strict_row["authorship"], "independently-specified")
        self.assertEqual(report["coverage"], {
            "planned": 6, "scored": 6, "pass": 2, "assertion_failure": 4,
            "runner_error": 0, "missing_artifact": 0, "unavailable_check_version": 0,
        })
        self.assertEqual(report["false_accept"], {"count": 1, "scored": 2})
        self.assertEqual(report["false_reject"], {"count": 1, "scored": 2})
        for phrase in ("False accepts: 1 / 2", "False rejects: 1 / 2", "Replay coverage: 6 / 6"):
            self.assertIn(phrase, markdown)

    def test_example_manifest_uses_archived_hashes_and_leaves_lost_version_unscored(self):
        report, _ = self.run_cli()
        self.assertEqual(report["coverage"]["planned"], 9)
        self.assertEqual(report["coverage"]["scored"], 6)
        self.assertEqual(report["coverage"]["unavailable_check_version"], 3)
        self.assertIsNone(report["checks"][2]["fail_to_pass"])
        self.assertEqual(report["false_accept"], {"count": 1, "scored": 2})
        self.assertEqual(report["false_reject"], {"count": 1, "scored": 2})

    def test_unavailable_version_never_executes_changed_check(self):
        absent = self.check("absent", "weak.sh")
        absent["archived_file"] = "absent.sh"
        changed = self.check("changed", "strict.sh")
        (self.archive / "strict.sh").write_text("exit 0\n")
        # Even a matching check inside an output is not the designated archive.
        shutil.copy2(FIXTURE / "weak.sh", self.archive / "correct" / "check.sh")
        report, _ = self.run_cli([absent, changed])
        self.assertEqual(report["coverage"]["unavailable_check_version"], 6)
        self.assertEqual(report["coverage"]["scored"], 0)
        self.assertTrue(all(row["fail_to_pass"] is None for row in report["checks"]))
        self.assertTrue(all(replay["finding"] is None for row in report["checks"] for replay in row["replays"]))

    def test_runner_error_and_missing_artifact_are_unscored(self):
        self.artifacts[-1]["path"] = "not-saved"
        broken = self.check("broken", "weak.sh", command="check-replay-command-not-installed")
        report, _ = self.run_cli([broken])
        rows = report["checks"][0]["replays"]
        self.assertEqual([r["status"] for r in rows], ["runner_error", "runner_error", "missing_artifact"])
        self.assertEqual(rows[1]["exit_code"], 127)
        self.assertEqual(report["coverage"]["scored"], 0)
        self.assertEqual(report["false_reject"], {"count": 0, "scored": 0})

    def test_check_read_error_is_not_an_assertion_failure(self):
        (self.archive / "correct" / "output.txt").unlink()
        report, _ = self.run_cli([self.check("weak", "weak.sh")])
        row = report["checks"][0]["replays"][1]
        self.assertEqual((row["status"], row["exit_code"], row["finding"]), ("runner_error", 2, None))

    def test_workspace_copy_does_not_follow_an_external_symlink(self):
        correct = self.archive / "correct"
        (correct / "output.txt").unlink()
        (correct / "output.txt").symlink_to("../near-miss/output.txt")
        check = self.check("mutates", "weak.sh", command="echo changed > output.txt; sh check.sh")
        report, _ = self.run_cli([check])
        row = report["checks"][0]["replays"][1]
        self.assertEqual(row["status"], "runner_error")
        self.assertIn("symlink pointing outside", row["diagnostic"])
        self.assertEqual((self.archive / "near-miss" / "output.txt").read_text(), "ready: 41\n")

    def test_each_replay_uses_a_fresh_copy_and_overlays_the_identical_check(self):
        (self.archive / "correct" / "check.sh").write_text("exit 55\n")
        self.artifacts.append({**self.artifacts[1], "id": "second-correct"})
        check = self.check("mutates", "weak.sh", command="test ! -e visited || exit 3; touch visited; sh check.sh")
        report, _ = self.run_cli([check])
        rows = report["checks"][0]["replays"]
        self.assertEqual([r["status"] for r in rows], ["assertion_failure", "pass", "pass", "pass"])
        self.assertEqual((self.archive / "correct" / "check.sh").read_text(), "exit 55\n")
        self.assertFalse((self.archive / "correct" / "visited").exists())

    def test_cli_requires_trusted_input_confirmation(self):
        result = self.run_cli([self.check("weak", "weak.sh")], trusted=False)
        self.assertEqual(result.returncode, 2)
        self.assertIn("--trusted", result.stderr)


if __name__ == "__main__":
    unittest.main()
