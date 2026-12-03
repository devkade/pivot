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
        row = replay([NONE, fail(defect), fail(defect), NONE, fail(defect), pas()], 0)
        self.assertEqual(row['sequence'], '∅✕✕∅✕✓')
        cap = next(c for c in row['changes'] if c['rule'].startswith('failing-review'))
        self.assertEqual((cap['review'], cap['refused_after']), (5, 1))
        self.assertEqual((row['capped'], row['none_limit_hit']), (True, False))

    def test_each_request_from_the_person_has_its_own_count_of_failing_reviews(self):
        defect = {'claim': 'wrong', **WITNESS}
        first = [dict(fail(defect), request=1)] * 2
        second = [dict(fail(defect), request=2)] * 2 + [dict(pas(), request=2)]
        row = replay(first + second, 1)
        self.assertEqual(row['sequence'], '✕✕/✕✕✓')
        self.assertEqual((row['capped'], row['changes']), (False, []))
        row = replay(first + [dict(fail(defect), request=1)] + second, 1)
        cap = next(c for c in row['changes'] if c['rule'].startswith('failing-review'))
        self.assertEqual((cap['request'], cap['review'], cap['refused_after']), (1, 3, 0))
        self.assertEqual([c for c in row['changes'] if c is not cap], [])

    def test_the_third_review_without_a_verdict_in_a_request_ends_it_and_is_recorded(self):
        defect = {'claim': 'wrong', **WITNESS}
        row = replay([NONE, NONE, NONE, fail(defect), pas()], 0)
        self.assertEqual((row['none_limit_hit'], row['capped']), (True, False))
        self.assertEqual([(c['rule'], c['review'], c['refused_after']) for c in row['changes']],
                         [('no-verdict limit (3) ends the request', 3, 2)])
        spread = replay([dict(NONE, request=1), dict(NONE, request=1), dict(NONE, request=2), dict(NONE, request=2)], 0)
        self.assertEqual((spread['none_limit_hit'], spread['changes']), (False, []))

    def test_requests_of_different_conversations_are_counted_apart(self):
        two_tickets = [dict(fail({'claim': 'wrong', **WITNESS}), parent=p, request=1) for p in (1, 1, 2)]
        row = replay(two_tickets, 1)
        self.assertEqual((row['capped'], row['changes']), (False, []))

    def test_a_review_the_limit_refuses_changes_nothing(self):
        defect = {'claim': 'wrong', **WITNESS}
        row = replay([fail(defect), fail(defect), fail(defect), pas(criteria=[{'id': 'c1', 'result': 'unproven'}])], 0)
        self.assertEqual([c['rule'] for c in row['changes']], ['failing-review limit (3) ends the request'])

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

    def test_a_fail_that_no_longer_blocks_does_not_count_toward_the_cap(self):
        defect = {'claim': 'wrong', **WITNESS}
        note = {'claim': 'NOTE (non-blocking): style', **WITNESS}
        row = replay([fail(defect), fail(note), fail(defect)], 0)
        self.assertFalse(row['capped'])
        self.assertEqual([c['rule'] for c in row['changes']], ['a note does not block'])

    def test_a_cap_reached_after_a_changed_verdict_is_marked_uncertain(self):
        defect = {'claim': 'wrong', **WITNESS}
        missed = pas(criteria=[{'id': 'c1', 'result': 'unproven'}])
        row = replay([missed, fail(defect), fail(defect), pas()], 0)
        cap = next(c for c in row['changes'] if c['rule'].startswith('failing-review'))
        self.assertEqual((cap['review'], cap['uncertain']), (3, True))
        self.assertEqual((row['capped'], row['cap_uncertain']), (True, True))
        self.assertIn('uncertain: an earlier verdict in the request changed', markdown([{'arm': 'R', 'item': 'x', **row}]))
        sure = replay([fail(defect), fail(defect), fail(defect)], 0)
        self.assertEqual((sure['capped'], sure['cap_uncertain']), (True, False))
        self.assertNotIn('uncertain', next(c for c in sure['changes'] if c['rule'].startswith('failing-review')))

    def test_the_report_lists_only_trials_that_change(self):
        rows = [{'arm': 'R', 'item': 'a', 'sequence': '✓', 'reward': 1, 'changes': []},
                {'arm': 'R', 'item': 'b', 'sequence': '✕✕✕', 'reward': 0, 'changes': [{'rule': 'cap', 'review': 3, 'refused_after': 0}]}]
        text = markdown(rows)
        self.assertIn('| R | b | ✕✕✕ | 0 |', text)
        self.assertNotIn('| R | a |', text)


if __name__ == '__main__':
    unittest.main()
