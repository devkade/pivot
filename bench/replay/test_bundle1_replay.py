import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bundle1_replay import markdown, replay

WITNESS = {'command': 'cat hello.txt', 'output': 'bye'}


def fail(*findings, **extra):
    return {'verdict': {'verdict': 'fail', 'findings': list(findings), **extra}}


def pas(**extra):
    return {'verdict': {'verdict': 'pass', **extra}}


NONE = {'verdict': None}


class Bundle1ReplayTests(unittest.TestCase):
    def test_the_third_failing_review_ends_the_review_and_a_non_verdict_is_not_one(self):
        defect = {'claim': 'wrong', **WITNESS}
        row = replay([NONE, NONE, fail(defect), fail(defect), NONE, fail(defect), fail(defect), pas()], 0)
        self.assertEqual(row['sequence'], '∅∅✕✕∅✕✕✓')
        cap = next(c for c in row['changes'] if c['rule'].startswith('third failing'))
        self.assertEqual((cap['review'], cap['refused_after']), (6, 2))

    def test_two_failing_reviews_and_a_pass_do_not_hit_the_cap(self):
        defect = {'claim': 'wrong', **WITNESS}
        row = replay([fail(defect), fail(defect), pas()], 1)
        self.assertFalse(row['capped'])
        self.assertEqual(row['changes'], [])

    def test_a_pass_with_a_missed_or_unproven_criterion_changes(self):
        row = replay([pas(criteria=[{'id': 'c1', 'result': 'met'}, {'id': 'c2', 'result': 'unproven'}])], 1)
        self.assertEqual(row['changes'], [{'rule': 'missed criterion blocks a pass', 'review': 1, 'criteria': ['c2']}])
        self.assertEqual(replay([pas(criteria=[{'id': 'c1', 'result': 'met'}])], 1)['changes'], [])

    def test_a_fail_resting_only_on_notes_no_longer_blocks_but_a_carried_defect_or_other_defect_does(self):
        note = {'claim': 'NOTE (non-blocking): style', **WITNESS}
        self.assertEqual(replay([fail(note)], 0)['changes'], [{'rule': 'a note does not block', 'review': 1}])
        self.assertEqual(replay([fail({'claim': 'x', **WITNESS, 'kind': 'note'})], 0)['changes'][0]['rule'], 'a note does not block')
        self.assertEqual(replay([fail(note, {'claim': 'real', **WITNESS})], 0)['changes'], [])
        self.assertEqual(replay([fail(note, previous=[{'id': 'D1', 'status': 'open'}])], 0)['changes'], [])

    def test_the_report_lists_only_trials_that_change(self):
        rows = [{'arm': 'R', 'item': 'a', 'sequence': '✓', 'reward': 1, 'changes': []},
                {'arm': 'R', 'item': 'b', 'sequence': '✕✕✕', 'reward': 0, 'changes': [{'rule': 'cap', 'review': 3, 'refused_after': 0}]}]
        text = markdown(rows)
        self.assertIn('| R | b | ✕✕✕ | 0 |', text)
        self.assertNotIn('| R | a |', text)


if __name__ == '__main__':
    unittest.main()
