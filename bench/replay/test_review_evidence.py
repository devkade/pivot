import copy
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from review_evidence import extract, score

HERE = Path(__file__).resolve().parent
FIXTURES = HERE / 'fixtures' / 'review_evidence'


def load(name):
    return json.loads((FIXTURES / f'{name}.json').read_text())


class EvidenceReplayTests(unittest.TestCase):
    def setUp(self):
        self.dataset = load('dataset')
        self.labels = load('adjudication')
        self.traces = {'trace.json': load('trace')}

    def replay(self, policy='reproduced'):
        return score(self.dataset, self.labels, self.traces, policy)

    def test_only_verified_witness_can_block(self):
        rows = self.replay()['reviews'][0]['findings']
        self.assertEqual([row['block'] for row in rows], [True, False, False, False, False])
        self.assertEqual([row['evidence_level'] for row in rows], [
            'independently reproduced', 'unverified', 'observed execution', 'unverified', 'static trace',
        ])
        self.assertEqual(rows[1]['disposition'], 'note')
        self.assertEqual(rows[2]['reason'], 'no independent witness for this requirement and command')
        self.assertEqual(rows[3]['reason'], 'execution artifact differs from submission')
        self.assertEqual(rows[0]['cited_criterion'], 'R1')
        self.assertEqual(rows[0]['requirement']['id'], 'R1')
        self.assertEqual(rows[0]['observations'][0]['exit_code'], 1)

    def test_a_finding_marked_note_never_blocks_even_with_a_command_and_output(self):
        self.traces['trace.json']['reviews'][0]['verdict']['findings'][0]['kind'] = 'note'
        rows = self.replay()['reviews'][0]['findings']
        self.assertEqual(rows[0]['disposition'], 'note')
        self.assertFalse(rows[0]['block'])
        self.assertEqual(rows[0]['evidence_level'], 'unverified')
        self.assertFalse(self.replay('declared')['reviews'][0]['findings'][0]['block'])

    def test_a_note_label_is_a_note_only_for_a_variant_that_ran_bundle_1(self):
        finding = self.traces['trace.json']['reviews'][0]['verdict']['findings'][0]
        finding['claim'] = 'NOTE (non-blocking): ' + finding['claim']
        off = self.replay()['reviews'][0]['findings'][0]
        self.assertEqual((off['disposition'], off['block']), ('defect', True))
        self.dataset['variants'][0]['bundle1'] = True
        on = self.replay()['reviews'][0]['findings'][0]
        self.assertEqual((on['disposition'], on['block']), ('note', False))

    def test_no_artifact_identity_inferred_from_review_digest(self):
        self.dataset['reviews'][0]['call_artifacts'] = {}
        finding = self.replay()['reviews'][0]['findings'][0]
        self.assertEqual(finding['evidence_level'], 'unverified')
        self.assertIsNone(finding['observations'][0]['artifact'])
        self.assertFalse(finding['block'])

    def test_missing_late_truncated_or_other_conversation_result_is_not_a_witness(self):
        for field, value in [('end_seq', None), ('end_seq', 40), ('truncated', True), ('conversation', 8),
                             ('output', 'unrelated actual output'), ('is_error', True)]:
            with self.subTest(field=field, value=value):
                self.dataset['reviews'] = load('dataset')['reviews']
                trace = copy.deepcopy(load('trace'))
                trace['calls'][0][field] = value
                if field == 'is_error':
                    trace['calls'][0]['exit_code'] = None
                self.traces['trace.json'] = trace
                bindings = self.dataset['reviews'][0]['call_artifacts']
                if field == 'conversation':
                    del bindings['total']
                row = self.replay()['reviews'][0]['findings'][0]
                self.assertFalse(row['block'])
                self.assertEqual(row['evidence_level'], 'unverified')

    def test_policy_replay_and_denominators(self):
        strict = self.replay()['variants']['candidate']
        self.assertEqual(strict['finding_precision'], {'numerator': 1, 'denominator': 5, 'unresolved': 0})
        self.assertEqual(strict['known_defect_recall'], {'numerator': 1, 'denominator': 2})
        self.assertEqual(strict['false_blocks_clean_reviews'], {'numerator': 0, 'denominator': 1})
        self.assertEqual(strict['review_cost']['tokens'], {'total': 600, 'recorded': 2, 'reviews': 2})
        self.assertEqual(strict['review_cost']['duration_ms'], {'total': 800, 'recorded': 2, 'reviews': 2})
        declared = self.replay('declared')['variants']['candidate']
        self.assertEqual(declared['false_blocks_clean_reviews'], {'numerator': 1, 'denominator': 1})
        self.assertEqual(declared['finding_precision'], strict['finding_precision'])

    def test_replay_does_not_take_ground_truth_as_evidence(self):
        del self.labels['findings']['review-broken']['0']
        row = self.replay()['reviews'][0]['findings'][0]
        self.assertEqual(row['adjudication'], 'uncertain')
        self.assertTrue(row['block'])
        self.dataset['reviews'][0]['checked_evidence']['0'].pop('witness')
        row = self.replay()['reviews'][0]['findings'][0]
        self.assertEqual(row['evidence_level'], 'observed execution')
        self.assertFalse(row['block'])

    def test_unknown_labels_are_not_false_or_clean(self):
        del self.labels['findings']['review-clean']['0']
        self.labels['cases'][1]['complete'] = False
        totals = self.replay('declared')['variants']['candidate']
        self.assertEqual(totals['finding_precision'], {'numerator': 1, 'denominator': 4, 'unresolved': 1})
        self.assertEqual(totals['false_blocks_clean_reviews'], {'numerator': 0, 'denominator': 0})

    def test_missing_verdict_does_not_erase_the_recall_denominator(self):
        review = self.traces['trace.json']['reviews'][0]
        review.update(verdict=None, verdict_id=None, verdict_seq=None)
        manifest = self.dataset['reviews'][0]
        manifest.update(verdict_id=None, checked_evidence={})
        del self.labels['findings']['review-broken']
        result = self.replay()
        self.assertIsNone(result['reviews'][0]['block'])
        totals = result['variants']['candidate']
        self.assertEqual(totals['no_verdict'], 1)
        self.assertEqual(totals['known_defect_recall'], {'numerator': 0, 'denominator': 2})


    def test_witness_with_wrong_artifact_rejected(self):
        self.dataset['reviews'][0]['checked_evidence']['0']['witness']['artifact'] = 'f' * 64
        with self.assertRaisesRegex(ValueError, 'witness version'):
            self.replay()


    def test_adjudication_for_wrong_artifact_rejected(self):
        self.labels['cases'][0]['artifact'] = 'f' * 64
        with self.assertRaisesRegex(ValueError, 'artifact'):
            self.replay()

    def test_cli_writes_json_and_markdown_from_same_inputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            json_out, md_out = Path(tmp) / 'result.json', Path(tmp) / 'report.md'
            subprocess.run([
                sys.executable, str(HERE / 'review_evidence.py'), 'score', str(FIXTURES / 'dataset.json'),
                str(FIXTURES / 'adjudication.json'), '--json', str(json_out), '--markdown', str(md_out),
            ], check=True, capture_output=True)
            self.assertEqual(json.loads(json_out.read_text()), self.replay())
            self.assertIn('Synthetic', md_out.read_text())
            self.assertIn('| candidate | 1/5 | 1/2 | 0/1 |', md_out.read_text())

    def test_archive_pairs_call_and_result_in_same_conversation(self):
        parent = {'role': 'toolResult', 'toolName': 'review', 'toolCallId': 'review',
                  'details': {'conversationId': 2, 'subagent': 'reviewer'}, 'durationMs': 300,
                  'content': f"review fail {'a' * 64}"}
        shell = {'role': 'assistant', 'content': [{'type': 'toolCall', 'id': 'shell', 'name': 'bash',
                                                  'arguments': {'command': 'check'}}], 'usage': {'input': 20}}
        shell_result = {'role': 'toolResult', 'toolName': 'bash', 'toolCallId': 'shell', 'content': [], 'isError': True,
                        'structuredOutput': {'output': 'unexpected result', 'exitCode': 1, 'truncated': False}}
        verdict_call = {'role': 'assistant', 'content': [{'type': 'toolCall', 'id': 'v', 'name': 'verdict',
                                                          'arguments': {}}], 'usage': {'output': 3}}
        verdict_result = {'role': 'toolResult', 'toolName': 'verdict', 'toolCallId': 'v',
                          'content': 'verdict {"verdict":"fail","findings":[{"claim":"Test finding"}]}'}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'pivot.sqlite'
            with sqlite3.connect(path) as db:
                db.execute('create table entries(id integer, commit_seq integer, conversation_id integer, record text)')
                db.executemany('insert into entries values (?, ?, ?, ?)', [
                    (i, i, cid, json.dumps({'model': [msg]}))
                    for i, (cid, msg) in enumerate([(2, shell), (3, shell_result), (2, shell_result), (2, verdict_call),
                                                    (2, verdict_result), (1, parent)])
                ])
            trace = extract(path)
        self.assertEqual(trace['reviews'][0]['verdict']['findings'][0]['claim'], 'Test finding')
        self.assertEqual(trace['reviews'][0]['review_digest'], 'a' * 64)
        self.assertEqual(trace['reviews'][0]['cost'], {'tokens': 23, 'duration_ms': 300, 'tool_calls': 2})
        self.assertEqual(trace['calls'][0]['exit_code'], 1)
        self.assertEqual(trace['calls'][0]['end_seq'], 2)
        self.assertNotIn('artifact', trace['calls'][0])

    def test_a_review_belongs_to_the_latest_request_from_the_person_not_to_a_run_prompt(self):
        def user(text):
            return {'kind': 'pi.user', 'model': [{'role': 'user', 'content': text}]}

        def review(child, outcome='fail'):
            return {'kind': 'pi.tool-result', 'model': [{'role': 'toolResult', 'toolName': 'review', 'toolCallId': f'r{child}',
                    'details': {'conversationId': child, 'subagent': 'reviewer'}, 'content': f"review {outcome} {'a' * 64}"}]}

        records = [(1, user('Make the file.\n\nYou are working on one Ticket. When you believe the work is done, check.')),
                   (1, review(2)),
                   (1, user('You ended without reporting; check your work and call report.')),
                   (1, user('[job abc123 finished]')),
                   (1, review(3)),
                   (1, user('Also add a license.')),
                   (1, review(4, 'none')),
                   (9, user('Another Ticket.')),
                   (9, review(10))]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'pivot.sqlite'
            with sqlite3.connect(path) as db:
                db.execute('create table entries(id integer, commit_seq integer, conversation_id integer, record text)')
                db.executemany('insert into entries values (?, ?, ?, ?)', [(i, i, cid, json.dumps(r)) for i, (cid, r) in enumerate(records)])
            reviews = extract(path)['reviews']
        self.assertEqual([(r['parent'], r['request'], r['live_outcome']) for r in reviews],
                         [(1, 1, 'fail'), (1, 1, 'fail'), (1, 2, 'none'), (9, 1, 'fail')])
        self.assertIsNone(reviews[2]['verdict'])
