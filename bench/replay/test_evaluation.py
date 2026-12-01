import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import evaluation

FIX = HERE / 'fixtures/evaluation'
BENCH = HERE.parent


def build_session(root, versions):
    source = root / 'task'
    for directory in ('environment', 'tests', 'solution'):
        (source / directory).mkdir(parents=True, exist_ok=True)
    (source / 'environment/Dockerfile').write_text('FROM scratch\n')
    (source / 'instruction.md').write_text('Produce a specified value.\n')
    spec = root / 'spec.json'
    spec.write_text(json.dumps({'name': 'fixture', 'no_budget': True, 'items': [
        {'name': 'item-1', 'source': 'specified', 'kind': 'harbor', 'workdir': '/app', 'src': str(source), **versions}
    ]}))
    bundle = root / 'archive' / 'tasks' / 'bundle'
    subprocess.run([sys.executable, str(BENCH / 'bundle/make_bundle.py'), str(spec), str(bundle)], check=True)
    return bundle


class EvaluationTest(unittest.TestCase):
    def test_three_pairs_report_and_explorer_agree(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            subprocess.run([sys.executable, str(HERE / 'evaluation.py'), str(FIX / 'pairs.json'),
                            '--manifest', str(FIX / 'manifest.json'), '--json', str(out / 'evaluation.json'),
                            '--report', str(out / 'report.md')], check=True)
            data = json.loads((out / 'evaluation.json').read_text())
            report = (out / 'report.md').read_text()
        html = evaluation.pairs_html(data)
        self.assertIn('| A vs B | 1 | 2 | 1 | 0 |', report)
        self.assertIn('<td>A vs B</td><td>1</td><td>2</td><td>1</td><td>0</td>', html)
        self.assertEqual(data[0]['primary'], ['specified'])
        for task, reason in [('revised', 'input version mismatch'), ('rounding', 'not derivable')]:
            self.assertIn(f'| {task} | {reason}', report)
            self.assertIn(f'<td>{task}</td><td>{reason}', html)
        self.assertIn('tie-breaking convention', report)
        self.assertIn('tie-breaking convention', html)

    def test_fixed_lists_keep_eleven_and_jax_versions_split(self):
        manifest = evaluation.Manifest.load()
        left, right = {}, {}
        for task in manifest.historical_valid:
            left[task] = evaluation.Observation(manifest.archive_key(task, Path('bundles/fixenv-t/tasks/bundle')), 1)
            right[task] = evaluation.Observation(manifest.archive_key(task, Path('bundles/fixenv-r/tasks/bundle')), 1)
        self.assertEqual(len(left), 11)
        jax = 'sb-jax-computing-basics'
        left[jax] = evaluation.Observation(manifest.archive_key(jax, Path('bundles/fixenv-t/tasks/bundle')), 1)
        right[jax] = evaluation.Observation(manifest.archive_key(jax, Path('bundles/fixenv-r/tasks/bundle')), 0)
        pair, = evaluation.compare(manifest, {'T': left, 'R': right})
        self.assertEqual(pair['primary'], sorted(manifest.historical_valid))
        self.assertIn('input version mismatch', pair['excluded'][jax])
        self.assertIn('verifier version mismatch', pair['excluded'][jax])
        self.assertIsNone(manifest.archive_key(jax, Path('bundles/unregistered/tasks/bundle')))

    def test_verifier_mismatch_invalid_and_unscored_are_excluded(self):
        task = 'specified'
        manifest = evaluation.Manifest.load(FIX / 'manifest.json')
        key = evaluation.Key(task, 'text-v1', 'checks-v1')
        left = {task: evaluation.Observation(key, 1)}
        for observation, reason in (
                (evaluation.Observation(key._replace(verifier_version='checks-v2'), 1), 'verifier version mismatch'),
                (evaluation.Observation(key, 1, invalid=True), 'invalid trial'),
                (evaluation.Observation(key, None), 'unscored trial'),
                (evaluation.Observation(None, 1), 'missing versions')):
            with self.subTest(reason=reason):
                pair, = evaluation.compare(manifest, {'A': left, 'B': {task: observation}})
                self.assertEqual(pair['primary'], [])
                self.assertIn(reason, pair['excluded'][task])

    def test_bundle_records_declared_versions_without_changing_legacy_session(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bundle = build_session(root, {})
            session = bundle / 'environment/session.json'
            legacy = {'items': [{'id': 'item-1', 'workDir': '/work/item-1', 'source': 'specified', 'reviewBudgetMs': None}],
                      'messages': [{'id': 'm-item-1', 'item': 'item-1', 'thread': 'channel', 'label': 'new',
                                    'after': {'start': True},
                                    'text': 'Produce a specified value.\n\n(The files for this are in `/work/item-1`; on the machine that runs your commands that is `/app`.)'}],
                      'limits': {'wallMs': 44100000, 'turnLimit': None}}
            self.assertEqual(session.read_bytes(), json.dumps(legacy, indent=1).encode())
            build_session(root, {'input_version': 'text-v1', 'verifier_version': 'checks-v1'})
            manifest = evaluation.Manifest.load(FIX / 'manifest.json')
            self.assertEqual(manifest.bundle_key('specified', bundle), evaluation.Key('specified', 'text-v1', 'checks-v1'))

    def consumers(self, raw, verifier_errors=()):
        """Writes `raw` (arm -> task -> observation) as archived Harbor trials and returns the report's and the
        explorer's paired tables. A (arm, task) in verifier_errors is written as the bundle's test.sh leaves an item
        whose verifier wrote no reward: reward 0 and the item listed in verifier-errors.txt."""
        spec = importlib.util.spec_from_file_location('explorer_build', BENCH / 'explorer/build.py')
        explorer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(explorer)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            jobs = root / 'jobs'
            args = []
            for (arm, suffix), rows in zip((('T', 't'), ('P', 'p')), raw.values()):
                job = jobs / arm
                args.extend(['--job', f'{arm}={job}'])
                for n, (task, observation) in enumerate(rows.items(), 1):
                    bundle = root / 'bundles' / f'{n:02d}-{task}--{suffix}'
                    environment = bundle / 'environment'
                    environment.mkdir(parents=True)
                    (environment / 'session.json').write_text(json.dumps({'items': [
                        {'id': 'item-1', 'source': task, 'input_version': observation['input_version'],
                         'verifier_version': observation['verifier_version']}
                    ]}))
                    trial = job / f'{bundle.name}__synthetic'
                    (trial / 'verifier').mkdir(parents=True)
                    (trial / 'config.json').write_text(json.dumps({'task': {'path': str(bundle)}}))
                    (trial / 'verifier/reward.json').write_text(json.dumps({'item-1': observation['reward']}))
                    if (arm, task) in verifier_errors:
                        (trial / 'verifier/verifier-errors.txt').write_text('item-1\n')
            manifest = FIX / 'manifest.json'
            report = subprocess.check_output([sys.executable, str(BENCH / 'tools/fixenv-table.py'),
                                              '--manifest', str(manifest), *args], text=True)
            explorer.configure([str(root), '--manifest', str(manifest)])
            explorer.ARMS = [('T', 'fix', 'T', 't', ['T'], ''), ('P', 'fix', 'P', 'p', ['P'], '')]
            selected, _ = explorer.discover()
            return report, explorer.render_paired(selected)

    def test_archived_jobs_drive_both_production_consumers(self):
        report, html = self.consumers(json.loads((FIX / 'pairs.json').read_text()))
        self.assertIn('| T vs P | 1 | 2 | 1 | 0 |', report)
        self.assertIn('<td>T vs P</td><td>1</td><td>2</td><td>1</td><td>0</td>', html)
        for reason in ('input version mismatch', 'tie-breaking convention'):
            self.assertIn(reason, report)
            self.assertIn(reason, html)

    def test_a_verifier_error_zero_is_excluded_from_primary_pairs_in_both_consumers(self):
        # The only eligible pair, with P's 0 written for a verifier error: it leaves the primary table for the audit
        # table instead of counting as a discordant failure.
        report, html = self.consumers(json.loads((FIX / 'pairs.json').read_text()), {('P', 'specified')})
        self.assertIn('| T vs P | 0 | 3 | 0 | 0 |', report)
        self.assertIn('<td>T vs P</td><td>0</td><td>3</td><td>0</td><td>0</td>', html)
        self.assertIn('verifier error', report)
        self.assertIn('verifier error', html)
