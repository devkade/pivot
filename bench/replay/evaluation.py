#!/usr/bin/env python3
"""Classify archived arm/task observations using a frozen evaluation manifest."""
import argparse
from dataclasses import dataclass
from html import escape
from itertools import combinations
import json
from pathlib import Path
from typing import NamedTuple

DEFAULT_MANIFEST = Path(__file__).with_name('evaluation_manifest.json')
COMPARISON_ARMS = ('T', 'P', 'R', 'RT', 'D', 'U')


class Key(NamedTuple):
    task: str
    input_version: str
    verifier_version: str


def bundle_path(trial):
    try:
        path = json.loads((trial / 'config.json').read_text(encoding='utf-8'))['task']['path']
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return Path(path) if path else None


def key_from(task, row):
    versions = row.get('input_version'), row.get('verifier_version')
    return Key(task, *versions) if all(isinstance(v, str) and v.strip() for v in versions) else None


@dataclass(frozen=True)
class Observation:
    key: Key | None
    reward: float | None
    invalid: bool = False
    # The bundle writes reward 0 for an item whose verifier wrote none and lists it in verifier-errors.txt: not a score.
    verifier_error: bool = False


def validity(row):
    reasons = []
    if row['oracle'] != 1 or row['nop'] != 0:
        reasons.append('controls not established' if None in (row['oracle'], row['nop']) else 'failed controls')
    for field, failed, unknown in (
        ('no_leak', 'answer exposure', 'answer exposure not audited'),
        ('derivable', 'not derivable', 'derivability not audited'),
        ('consistent', 'inconsistent', 'consistency not audited'),
    ):
        if row[field] is not True:
            reasons.append(failed if row[field] is False else unknown)
    return reasons


class Manifest:
    @classmethod
    def load(cls, path=DEFAULT_MANIFEST):
        return cls(json.loads(Path(path).read_text(encoding='utf-8')))

    def __init__(self, data):
        if data['schema_version'] != 1 or data['pairing'] != 'exact-version-scored':
            raise ValueError('Unsupported evaluation manifest schema or pairing rule')
        self.entries = {}
        for row in data['entries']:
            task = row['task']
            key = key_from(task, row)
            if not isinstance(task, str) or not task.strip() or key is None or key in self.entries:
                raise ValueError(f'Missing or duplicate evaluation key: {row}')
            if any(type(row[k]) not in (bool, type(None)) for k in ('no_leak', 'derivable', 'consistent')):
                raise ValueError(f'Expected true, false or null for validity criteria: {key}')
            if any(type(row[k]) not in (int, float, type(None)) for k in ('oracle', 'nop')):
                raise ValueError(f'Expected numeric or null control scores: {key}')
            if not isinstance(row['evidence'], str) or not row['evidence'].strip():
                raise ValueError(f'Missing evaluation evidence: {key}')
            self.entries[key] = row
        self.archive = data.get('archive', {})
        self.historical_valid = frozenset(key.task for key, row in self.entries.items()
                                          if key.input_version == data.get('historical_slice') and not validity(row))

    def archive_key(self, task, bundle):
        if bundle is None or len(bundle.parents) < 2:
            return None
        profile = self.archive.get(bundle.parents[1].name)
        if profile is None:
            return None
        versions = profile.get('overrides', {}).get(task, profile.get('default', {}))
        return key_from(task, versions)

    def bundle_key(self, task, bundle, item_id=None, session=None):
        if bundle is None:
            return None
        if session is None:
            try:
                session = json.loads((bundle / 'environment/session.json').read_text(encoding='utf-8'))
            except (OSError, ValueError):
                return None
        matches = [row for row in session.get('items', []) if row.get('source') == task
                   and (item_id is None or row.get('id') == item_id)]
        if len(matches) != 1:
            return None
        row, = matches
        if 'input_version' in row or 'verifier_version' in row:
            return key_from(task, row)
        # This fallback is for named archive bundle families only. New bundles write both fields.
        return self.archive_key(task, bundle)

    def audit(self, key):
        if key is None:
            return ['missing versions']
        row = self.entries.get(key)
        if row is None:
            return ['unregistered version']
        reasons = validity(row)
        return [*reasons, row['evidence']] if reasons else []


def pair_reasons(manifest, left, right):
    if left is None or right is None:
        return ['missing trial']
    reasons = []
    if left.key is not None and right.key is not None:
        if left.key.input_version != right.key.input_version:
            reasons.append('input version mismatch')
        if left.key.verifier_version != right.key.verifier_version:
            reasons.append('verifier version mismatch')
    for obs in (left, right):
        reasons.extend(manifest.audit(obs.key))
        if obs.invalid:
            reasons.append('invalid trial')
        if obs.verifier_error:
            reasons.append('verifier error')
        elif obs.reward is None:
            reasons.append('unscored trial')
    return list(dict.fromkeys(reasons))


def compare(manifest, arms):
    """Pair one selected observation per arm and task; count every union member once."""
    results = []
    for (first, left), (second, right) in combinations(arms.items(), 2):
        primary, excluded = [], {}
        for task in sorted(left.keys() | right.keys()):
            reasons = pair_reasons(manifest, left.get(task), right.get(task))
            if reasons:
                excluded[task] = reasons
            else:
                primary.append(task)
        px = {task for task in primary if left[task].reward >= 1}
        py = {task for task in primary if right[task].reward >= 1}
        results.append({'arms': [first, second], 'primary': primary, 'excluded': excluded,
                        'first_passed': len(px), 'second_passed': len(py), 'b': len(px - py), 'c': len(py - px)})
    return results


def summary_row(pair):
    return (' vs '.join(pair['arms']), len(pair['primary']), len(pair['excluded']), pair['first_passed'], pair['second_passed'])


def exclusions(pairs):
    for pair in pairs:
        label = ' vs '.join(pair['arms'])
        for task, reasons in pair['excluded'].items():
            yield label, task, '; '.join(reasons)


def pairs_markdown(pairs):
    def row(*cells):
        return '| ' + ' | '.join(str(c).replace('|', r'\|').replace('\n', ' ') for c in cells) + ' |'

    lines = ['### Primary paired comparison', '',
             row('pair', 'primary', 'excluded', 'first passed', 'second passed'), '|---|---|---|---|---|']
    lines.extend(row(*summary_row(pair)) for pair in pairs)
    lines.extend(['', '### Pair audit (not counted as reviewer misses)', '', row('pair', 'item', 'reason'), '|---|---|---|'])
    lines.extend(row(task_pair, task, reasons) for task_pair, task, reasons in exclusions(pairs))
    return '\n'.join(lines) + '\n'


def pairs_html(pairs):
    def row(*cells):
        return '<tr>' + ''.join(f'<td>{escape(str(cell))}</td>' for cell in cells) + '</tr>'

    rows = ''.join(row(*summary_row(pair)) for pair in pairs)
    audit = ''.join(row(*record) for record in exclusions(pairs))
    return ("<h2 id='paired-comparison'>주 비교: 버전이 일치하는 쌍</h2><div class='tw'><table>"
            '<tr><th>비교군</th><th>주 비교</th><th>제외</th><th>첫 실험군 통과</th><th>둘째 실험군 통과</th></tr>'
            f"{rows}</table></div><details><summary>제외 쌍 감사 (리뷰 실패로 세지 않음)</summary><div class='tw'><table>"
            f'<tr><th>비교군</th><th>과제</th><th>근거</th></tr>{audit}</table></div></details>')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('observations', type=Path, help='JSON arm → task → versioned observation')
    parser.add_argument('--manifest', type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument('--json', type=Path, required=True, help='comparison results')
    parser.add_argument('--report', type=Path, required=True, help='comparison report')
    args = parser.parse_args()
    manifest = Manifest.load(args.manifest)
    raw = json.loads(args.observations.read_text(encoding='utf-8'))
    arms = {arm: {task: Observation(key_from(task, row), row['reward'], row.get('invalid', False), row.get('verifier_error', False))
                  for task, row in rows.items()} for arm, rows in raw.items()}
    pairs = compare(manifest, arms)
    args.json.write_text(json.dumps(pairs, indent=2) + '\n', encoding='utf-8')
    args.report.write_text(pairs_markdown(pairs), encoding='utf-8')


if __name__ == '__main__':
    main()
