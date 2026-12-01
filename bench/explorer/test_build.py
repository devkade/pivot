import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build  # noqa: E402


def trial(outcome, reward, verr=False, invalid=None):
    return SimpleNamespace(outcome=outcome, reward=reward, verr=verr, invalid=invalid)


# One scored pass, one scored failure and one missing score, all `ready`, plus two `blocked` trials: the case the
# summary used to count as two wrong readies while the detail view showed one.
FIXTURE = {
    "pass": trial("ready", 1),
    "zero": trial("ready", 0),
    "missing": trial("ready", None),
    "blocked-pass": trial("blocked", 1),
    "blocked-fail": trial("blocked", 0),
}


class TrialCounts(unittest.TestCase):
    def test_a_missing_score_is_an_unscored_ready_not_a_wrong_one(self):
        c = build.counts(FIXTURE)
        self.assertEqual(c["wrong_ready"], 1)
        self.assertEqual(c["unscored_ready"], 1)
        self.assertEqual((c["pass"], c["scored"]), (2, 4))

    def test_a_genuine_reward_of_zero_is_still_a_wrong_ready(self):
        self.assertEqual(build.trial_class(FIXTURE["zero"]), "wrong_ready")
        self.assertEqual(build.mark(FIXTURE["zero"]), ("✗r", "c-bad"))

    def test_a_verifier_error_stays_apart_and_out_of_the_denominator(self):
        c = build.counts({**FIXTURE, "verr": trial("ready", None, verr=True)})
        self.assertEqual(c["verifier_error"], 1)
        self.assertEqual((c["wrong_ready"], c["unscored_ready"], c["scored"]), (1, 1, 4))
        self.assertEqual(build.mark(trial("ready", None, verr=True))[0], "채점기 오류")

    def test_an_invalid_trial_is_counted_apart_even_with_a_reward(self):
        c = build.counts({"x": trial("ready", 0, invalid="harness exposure")})
        self.assertEqual((c["invalid"], c["wrong_ready"], c["scored"]), (1, 0, 0))

    def test_the_summary_reconciles_with_the_cells_and_shows_its_denominator(self):
        trials = {**FIXTURE, "verr": trial("ready", None, verr=True), "inv": trial("ready", 1, invalid="x")}
        c = build.counts(trials)
        cells = [build.mark(t)[0] for t in trials.values()]
        self.assertEqual(c["wrong_ready"], cells.count("✗r"))
        self.assertEqual(c["unscored_ready"], cells.count("채점 없음 r"))
        self.assertEqual(c["verifier_error"], cells.count("채점기 오류"))
        self.assertEqual(sum(c[k] for k in ("pass", "wrong_ready", "fail", "unscored", "verifier_error", "invalid")), len(trials))
        html = build.tally_html(c)
        self.assertIn("<b>2</b>/4", html)
        self.assertIn("채점 없는 ready 1", html)
        self.assertIn("채점기 오류 1", html)
        self.assertIn("무효 1", html)


class ProducedRewards(unittest.TestCase):
    """Trials as the bundle's test.sh leaves them: an item whose verifier wrote no reward is listed in
    verifier-errors.txt and gets 0 in reward.json."""

    def load(self, reward, errors=None):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        build.configure([tmp.name])
        td = build.JOBS / "2026-11-20__10-00-00" / "01-x--t__abc"
        (td / "verifier").mkdir(parents=True)
        (td / "verifier/reward.json").write_text(json.dumps(reward))
        if errors is not None:
            (td / "verifier/verifier-errors.txt").write_text(errors)
        (td / "agent/pivot").mkdir(parents=True)
        (td / "agent/pivot/result.json").write_text(json.dumps({"items": [{"outcome": "ready"}]}))
        t = build.load_trial(td, build.BENCH / "bundles/fix/tasks/01-x--t", "t")
        t.invalid = None
        return t

    def test_the_zero_written_for_a_verifier_error_is_not_a_wrong_ready(self):
        t = self.load({"item-1": 0}, "item-1\n")
        self.assertEqual(build.trial_class(t), "verifier_error")
        c = build.counts({"x": t})
        self.assertEqual((c["verifier_error"], c["wrong_ready"], c["scored"]), (1, 0, 0))

    def test_a_zero_without_an_error_for_this_item_is_still_a_wrong_ready(self):
        self.assertEqual(build.trial_class(self.load({"item-1": 0})), "wrong_ready")
        self.assertEqual(build.trial_class(self.load({"item-1": 0, "item-2": 0}, "item-2\n")), "wrong_ready")

    def test_the_reviewer_page_does_not_blame_a_passing_review_for_a_verifier_error(self):
        errored, wrong = self.load({"item-1": 0}, "item-1\n"), self.load({"item-1": 0})
        for t in (errored, wrong):
            t.rv = {"reviews": [{"code": "F"}, {"code": "P"}]}
        self.assertEqual(build.false_completions([errored, wrong]), ([wrong], 1))
        self.assertIn("채점기 오류", build.grade_chip(errored))
        self.assertIn("gray", build.grade_chip(errored))


if __name__ == "__main__":
    unittest.main()
