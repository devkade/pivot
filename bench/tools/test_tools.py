import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parent


def fake(bin_dir: Path, name: str, body: str) -> None:
    p = bin_dir / name
    p.write_text("#!/bin/bash\n" + body)
    p.chmod(0o755)


class Tools(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.env = {**os.environ, "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}", "BENCH_HOME": str(self.tmp / "bench")}

    def test_rerun_bundles_starts_each_bundle_and_records_the_run(self):
        fake(self.bin, "harbor", 'echo "$@" >> "$BENCH_HOME/started"\n')
        (self.tmp / "bench/bundles/b1/tasks").mkdir(parents=True)
        run = subprocess.run([sys.executable, str(TOOLS / "rerun-bundles.py"), "b1", "again", "01-x", "02-y"], env=self.env, capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        record = json.loads((self.tmp / "bench/runs.jsonl").read_text())
        self.assertEqual(record["trial_exits"], {"01-x": 0, "02-y": 0})
        self.assertEqual(len((self.tmp / "bench/started").read_text().splitlines()), 2)

    def test_rerun_bundles_records_a_failed_trial_and_each_retry(self):
        # 02-y's harbor exits 3 the first time and succeeds on the retry; every attempt leaves its own record and log.
        fake(self.bin, "harbor", '''bundle=$(basename "$4")
echo "attempt $bundle"
if [ "$bundle" = 02-y ] && [ ! -e "$BENCH_HOME/retried" ]; then echo "boom"; exit 3; fi
''')
        (self.tmp / "bench/bundles/b1/tasks").mkdir(parents=True)
        rerun = lambda job, *bundles: subprocess.run([sys.executable, str(TOOLS / "rerun-bundles.py"), "b1", job, *bundles], env=self.env, capture_output=True, text=True)
        first = rerun("again", "01-x", "02-y")
        self.assertEqual(first.returncode, 0, first.stderr)
        (self.tmp / "bench/retried").touch()
        retry = rerun("retry", "02-y")
        self.assertEqual(retry.returncode, 0, retry.stderr)
        records = [json.loads(line) for line in (self.tmp / "bench/runs.jsonl").read_text().splitlines()]
        self.assertEqual([(r["batch"], r["rerun_of"], r["trial_exits"]) for r in records],
                         [("again", "b1", {"01-x": 0, "02-y": 3}), ("retry", "b1", {"02-y": 0})])
        failed_log = Path(records[0]["job"]) / "02-y.harbor.log"
        self.assertEqual(failed_log.read_text().split(), ["attempt", "02-y", "boom"])
        self.assertTrue(all("finished" in r for r in records))

    def test_stop_batch_signals_only_the_trials_of_its_job(self):
        # 01-x--t__zzz99 is the same bundle run by another batch on the host: a bundle name is not enough.
        fake(self.bin, "docker", '''case "$1" in
  ps) printf '%s\\n' 01-x--t__abc12__env-main-1 01-x--t__zzz99__env-main-1 09-z--r__ghi56__env-main-1 unrelated-db-1 ;;
  exec) echo "$2" >> "$BENCH_HOME/exec" ;;
esac
''')
        job = self.tmp / "bench/jobs/2026-11-20__10-00-00"
        (job / "01-x--t__ABC12").mkdir(parents=True)
        (job / "01-x--t.harbor.log").write_text("")
        run = subprocess.run(["bash", str(TOOLS / "stop-batch.sh"), str(job)], env=self.env, capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual((self.tmp / "bench/exec").read_text().split(), ["01-x--t__abc12__env-main-1"])

    def test_io_renders_a_finding_that_carries_a_command(self):
        db_path = self.tmp / "pivot.sqlite"
        db = sqlite3.connect(db_path)
        db.execute("create table conversations (id integer, owner_conversation_id integer)")
        db.execute("create table entries (conversation_id integer, commit_seq integer, record text)")
        db.execute("insert into conversations values (1, null)")
        verdict = {"verdict": "fail", "findings": [{"claim": "off by one", "command": "pytest -k edge", "output": "1 failed " + "x" * 900}]}
        record = {"kind": "pi.assistant", "model": [{"role": "assistant", "content": [{"type": "toolCall", "name": "verdict", "id": "c1", "arguments": verdict}]}]}
        db.execute("insert into entries values (1, 1, ?)", (json.dumps(record),))
        db.commit()
        db.close()
        out = self.tmp / "io.html"
        run = subprocess.run([sys.executable, str(TOOLS / "io.py"), str(db_path), "-o", str(out)], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        page = out.read_text()
        self.assertIn("ran: pytest -k edge", page)
        self.assertIn("full (", page)


if __name__ == "__main__":
    unittest.main()
