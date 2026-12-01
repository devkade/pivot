import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build  # noqa: E402


class CopiedBenchTree(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        build.configure([str(Path(self.tmp.name) / "copy")])
        self.trial = build.JOBS / "2026-11-20__10-00-00" / "01-x--t__abc"
        self.trial.mkdir(parents=True)

    def recorded(self, path):
        (self.trial / "config.json").write_text(json.dumps({"task": {"path": path}}))
        return build.bundle_of(self.trial)

    def bundle(self, source):
        b = build.BENCH / "bundles/fix/tasks/01-x--t"
        (b / "environment").mkdir(parents=True)
        (b / "environment/session.json").write_text(json.dumps({"items": [{"source": source}]}))
        return b

    def test_an_absolute_path_from_another_host_is_read_in_this_tree(self):
        here = self.bundle("item-a")
        self.assertEqual(self.recorded("/elsewhere/bench/bundles/fix/tasks/01-x--t"), here)
        self.assertEqual(build.load_trial(self.trial, here, "t").source, "item-a")

    def test_a_relative_path_is_read_from_the_bench_tree(self):
        self.assertEqual(self.recorded("bundles/fix/tasks/01-x--t"), self.bundle("item-a"))

    def test_a_missing_session_is_reported_not_silently_renamed(self):
        b = build.BENCH / "bundles/fix/tasks/01-x--t"
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            t = build.load_trial(self.trial, b, "t")
        self.assertEqual(t.source, "01-x--t")
        self.assertIn("no session", err.getvalue())
        self.assertIn("번들 메타데이터 없음", t.note)


def stub(work_ms):
    return SimpleNamespace(invalid=None, reward=1, verr=False, outcome="ready", has_db=False, work_ms=work_ms, rv=None, source="s")


class Median(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        build.configure([tmp.name])

    def test_an_even_sample_takes_the_mean_of_the_middle_two(self):
        primary = {"t": {i: stub(ms) for i, ms in enumerate([60000, 120000, 180000, 600000])}}
        self.assertEqual(build.arm_stats(primary, "t")["work_med"], 2.5)


if __name__ == "__main__":
    unittest.main()
