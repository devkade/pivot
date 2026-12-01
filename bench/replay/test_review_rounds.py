import json
import hashlib
import sqlite3
import io
import tarfile
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from review_rounds import analyze, grade_snapshots, read_attempts, summarize, token_usage

sys.path[:0] = [str(Path(__file__).resolve().parents[1] / name) for name in ("bundle", "adapters")]
from make_bundle import build
from own_tasks import TASKS, write

FIXTURE = Path(__file__).parent / "fixtures" / "review_rounds" / "trajectory.json"


class ReviewRoundTest(unittest.TestCase):
    def setUp(self):
        self.fixture = json.loads(FIXTURE.read_text())

    def test_pairs_preserve_trigger_and_separate_nonblocking_and_infrastructure(self):
        row = analyze(self.fixture["attempts"], self.fixture["scores"], [(110, 10), (170, 20)])
        repairs = [pair for pair in row["pairs"] if pair["kind"] == "defect"]
        self.assertEqual([pair["outcome"] for pair in repairs], ["gain", "harm"])
        self.assertIn("D2.", repairs[1]["trigger"])
        advisory = next(pair for pair in row["pairs"] if pair["kind"] == "advisory")
        self.assertEqual(advisory["outcome"], "gain")
        infrastructure = next(pair for pair in row["pairs"] if pair["kind"] == "infrastructure")
        self.assertEqual(infrastructure["outcome"], "unmeasured")
        self.assertEqual(row["infrastructureAttempts"], 1)
        self.assertTrue(row["prefixes"][2]["falseBlock"])
        self.assertEqual(row["prefixes"][2]["extraMs"], 80)
        self.assertEqual(row["prefixes"][2]["extraTokens"], 30)
        summary = summarize([row], [1, 2, 3, 4, 5])
        self.assertEqual(summary[2]["gains"], 1)
        self.assertEqual(summary[3]["harms"], 1)
        self.assertEqual(summary[2]["roundMs"], 60)
        self.assertEqual(summary[2]["roundTokens"], 20)
        self.assertEqual(summary[4]["paired"], 1)
        self.assertEqual(summary[5]["reached"], 0)

    def test_fixed_independent_grader_scores_saved_artifacts_instead_of_review_text(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for key, value in self.fixture["scores"].items():
                # The fixture's labels generate deliberately correct/incorrect work; the grader only sees the archive.
                data = b"37\n" if value else b"38\n"
                with tarfile.open(root / f"{key}.tar", "w") as archive:
                    entry = tarfile.TarInfo("count.txt")
                    entry.size = len(data)
                    archive.addfile(entry, io.BytesIO(data))

            def grade(path):
                with tarfile.open(path) as archive:
                    return int(archive.extractfile("count.txt").read().strip() == b"37")

            scores, errors = grade_snapshots(root, self.fixture["attempts"], grade)
            self.assertEqual(scores, self.fixture["scores"])
            self.assertEqual(errors, {"5-before": "missing snapshot"})
            result = analyze(self.fixture["attempts"], scores, None)
            self.assertEqual([p["outcome"] for p in result["pairs"] if p["kind"] == "defect"], ["gain", "harm"])

    def test_reviewer_side_change_is_not_executor_repair(self):
        row = analyze(self.fixture["attempts"][:1], {"1-before": 1, "1-after": 0}, None)
        self.assertEqual(row["pairs"][0]["kind"], "inside_review")
        self.assertEqual(row["pairs"][0]["outcome"], "harm")
        self.assertIsNone(row["prefixes"][0]["extraTokens"])

    def test_grade_snapshot_bytes_and_keep_unavailable_inputs_unmeasured(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            attempts = self.fixture["attempts"][:3]
            for attempt in attempts:
                key = attempt["id"]
                (root / f"{key}.json").write_text(json.dumps(attempt))
                (root / f"{key}-after.tar").write_text(key)
            (root / "1-before.tar.partial").write_text("unfinished")
            seen = []

            def grade(path):
                seen.append(path.name)
                if path.read_text() == "2":
                    raise ValueError("verifier did not report a reward")
                return int(path.read_text() == "1")

            scores, errors = grade_snapshots(root, read_attempts(root), grade)
            self.assertEqual(seen, ["1-after.tar", "2-after.tar", "3-after.tar"])
            self.assertEqual(scores, {"1-after": 1, "3-after": 0})
            self.assertIn("1-before", errors)
            self.assertIn("verifier did not report a reward", errors["2-after"])

    def test_token_usage_includes_reviewer_children_but_not_main(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "history.sqlite"
            with sqlite3.connect(path) as db:
                db.executescript("""
                    CREATE TABLE conversations (id INTEGER, owner_conversation_id INTEGER);
                    INSERT INTO conversations VALUES (1,NULL), (2,1), (3,2);
                    CREATE TABLE entries (conversation_id INTEGER, record TEXT);
                """)
                for conversation in (1, 2, 3):
                    usage = {"input": conversation, "output": 2, "cacheRead": 3, "cacheWrite": 4}
                    row = {"kind": "pi.assistant", "model": [{"timestamp": conversation * 10, "usage": usage}]}
                    db.execute("INSERT INTO entries VALUES (?,?)", (conversation, json.dumps(row)))
            self.assertCountEqual(token_usage(path, 2), [(20, 11), (30, 12)])


class CaptureBundleTest(unittest.TestCase):
    def test_default_bundle_matches_pre_capture_bytes_and_explicit_off(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            task = TASKS[0]
            write(task, root)
            config = root / "config.json"
            config.write_bytes(b'{"extensions":{}}\n')
            spec = {"name": "review-fixture", "main_image": "bench-fixture", "config": str(config), "items": [
                {"name": "item-1", "source": task["name"], "kind": "harbor", "src": str(root / task["name"]), "workdir": "/app"}
            ]}

            def bundle_bytes(name, **options):
                target = root / name
                build({**spec, **options}, target)
                return {path.relative_to(target).as_posix(): path.read_bytes() for path in target.rglob("*") if path.is_file()}

            default = bundle_bytes("default")
            digest = hashlib.sha256()
            for key, value in sorted(default.items()):
                digest.update(key.encode() + b"\0" + hashlib.sha256(value).digest())
            # Generated by the uninstrumented bundle builder for the same synthetic spec.
            self.assertEqual(digest.hexdigest(), "600450f202d8bb8cc41b65c82b2d3f471b7b0513488b5a5dc560de31cda8ac31")
            self.assertEqual(bundle_bytes("off", review_round_snapshots=False), default)
            enabled = bundle_bytes("on", review_round_snapshots=True)
            self.assertEqual({key for key in enabled if enabled[key] != default.get(key)}, {
                "environment/Dockerfile", "environment/review-round-snapshots", "tests/review-replay.compose.yaml",
            })
            self.assertEqual(enabled["environment/pivot-config.json"], config.read_bytes())
            self.assertEqual(enabled["tests/test.sh"], default["tests/test.sh"])
