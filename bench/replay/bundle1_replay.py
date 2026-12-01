#!/usr/bin/env python3
"""Replay stored trials' review sequences against reviewer bundle 1 and list the trials whose outcome would change."""

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from review_evidence import extract

ROUNDS = 3
NOTE = re.compile(r'^\s*note\s*[(:]', re.IGNORECASE)
MARK = {'pass': '✓', 'fail': '✕', 'none': '∅'}


def reading(review):
    verdict = review['verdict']
    if verdict is None:
        return 'none'
    return verdict['verdict']


def is_note(finding):
    return finding.get('kind') == 'note' or bool(NOTE.match(finding.get('claim') or ''))


def unmet(verdict):
    return [c for c in verdict.get('criteria') or [] if c.get('result') != 'met']


def blocks_under_bundle1(verdict):
    defects = [f for f in verdict.get('findings') or [] if f.get('command') and f.get('output') and not is_note(f)]
    carried = [p for p in verdict.get('previous') or [] if p.get('status') == 'open']
    proven_unmet = [c for c in unmet(verdict) if (c.get('evidence') or '').strip()]
    return bool(defects or carried or proven_unmet)


def replay(reviews, reward, rounds=ROUNDS):
    kinds = [reading(r) for r in reviews]
    changes = []
    for i, review in enumerate(reviews):
        verdict = review['verdict']
        if kinds[i] == 'pass' and unmet(verdict):
            changes.append({'rule': 'missed criterion blocks a pass', 'review': i + 1, 'criteria': [c.get('id') for c in unmet(verdict)]})
        if kinds[i] == 'fail' and not blocks_under_bundle1(verdict):
            changes.append({'rule': 'a note does not block', 'review': i + 1})
    failing = [i for i, k in enumerate(kinds) if k == 'fail']
    capped = len(failing) >= rounds
    if capped:
        stop = failing[rounds - 1] + 1
        changes.append({'rule': f'third failing review ends the review (cap {rounds})', 'review': stop, 'refused_after': len(kinds) - stop})
    return {'sequence': ''.join(MARK[k] for k in kinds), 'none': kinds.count('none'), 'reward': reward,
            'none_limit_hit': kinds.count('none') >= 3, 'capped': capped, 'changes': changes}


def trial_reward(trial):
    path = trial / 'verifier' / 'reward.json'
    if not path.is_file():
        return None
    values = list(json.loads(path.read_text()).values())
    return None if not values else min(values)


def trials(job):
    for trial in sorted(job.iterdir()):
        db = trial / 'agent' / 'pivot' / 'pivot.sqlite'
        if db.is_file():
            yield trial, db


def arm_of(job):
    return 'R-terra' if 'rterra' in job.name else 'R'


def run(jobs):
    rows = []
    for job in jobs:
        for trial, db in trials(job):
            reviews = extract(db)['reviews']
            item = re.sub(r'__[A-Za-z0-9]{7}$', '', trial.name).split('--')[0]
            rows.append({'arm': arm_of(job), 'job': job.name, 'item': item, **replay(reviews, trial_reward(trial))})
    return rows


def markdown(rows):
    changed = [r for r in rows if r['changes']]
    lines = ['# Reviewer bundle 1 replay over stored trials', '',
             f'{len(rows)} trials with a stored conversation, {sum(1 for r in rows if r["sequence"])} with at least one review, {len(changed)} would change.', '',
             'Sequence: ✓ pass, ✕ fail, ∅ no verdict. Reward is the grader result of the stored run.', '',
             '| Arm | Item | Reviews | Reward | What changes |', '| --- | --- | --- | --- | --- |']
    for r in changed:
        what = '; '.join(f"{c['rule']} (review {c['review']}" + (f", {c['refused_after']} later reviews refused" if 'refused_after' in c else '') + ')' for c in r['changes'])
        lines.append(f"| {r['arm']} | {r['item']} | {r['sequence']} | {r['reward']} | {what} |")
    return '\n'.join(lines) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('jobs', nargs='+', type=Path)
    parser.add_argument('--json', type=Path, required=True)
    parser.add_argument('--markdown', type=Path, required=True)
    args = parser.parse_args()
    rows = run(args.jobs)
    args.json.write_text(json.dumps(rows, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    args.markdown.write_text(markdown(rows), encoding='utf-8')


if __name__ == '__main__':
    main()
