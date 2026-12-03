#!/usr/bin/env python3
"""Replay stored trials' review sequences against reviewer bundle 1 and list the trials whose outcome would change."""

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from review_evidence import extract, is_note

ROUNDS = 3
UNJUDGED_LIMIT = 3  # extensions/agent-subagent/src/review.ts
MARK = {'pass': '✓', 'fail': '✕', 'none': '∅'}


def reading(review):
    verdict = review['verdict']
    if verdict is None:
        return 'none'
    return verdict['verdict']


def unmet(verdict):
    return [c for c in verdict.get('criteria') or [] if c.get('result') != 'met']


def blocks_under_bundle1(verdict):
    defects = [f for f in verdict.get('findings') or [] if f.get('command') and f.get('output') and not is_note(f, True)]
    carried = [p for p in verdict.get('previous') or [] if p.get('status') == 'open']
    proven_unmet = [c for c in unmet(verdict) if (c.get('evidence') or '').strip()]
    return bool(defects or carried or proven_unmet)


def replay(reviews, reward, rounds=ROUNDS):
    """Bundle 1 counts each person request on its own: the third failing review, or the third without a verdict, ends
    that request's reviews, and a later message from the person starts a new count. A review past a limit is refused,
    so what it would have changed is not counted. The limits count each verdict as bundle 1 reads it. Once a verdict in
    a request reads differently, the stored reviews after it answer a run that would not have happened, so a limit the
    request reaches after that is an estimate and is marked uncertain."""
    kinds = [reading(r) for r in reviews]
    keys = [(r.get('parent'), r.get('request', 0)) for r in reviews]  # one count per conversation and request
    changes = []
    failing, unjudged, ended, refused, none, diverged = Counter(), Counter(), {}, Counter(), 0, set()
    for i, review in enumerate(reviews):
        key = keys[i]
        if key in ended:
            refused[key] += 1
            continue
        verdict = review['verdict']
        kind = kinds[i]
        if kind == 'pass' and unmet(verdict):
            changes.append({'rule': 'missed criterion blocks a pass', 'review': i + 1, 'criteria': [c.get('id') for c in unmet(verdict)]})
            kind = 'fail'
        elif kind == 'fail' and not blocks_under_bundle1(verdict):
            changes.append({'rule': 'a note does not block', 'review': i + 1})
            kind = 'pass'
        if kind == 'fail':
            failing[key] += 1
        if kind == 'none':
            unjudged[key] += 1
            none += 1
        uncertain = {'uncertain': True} if key in diverged else {}
        if failing[key] >= rounds:
            ended[key] = {'rule': f'failing-review limit ({rounds}) ends the request', 'review': i + 1, 'request': key[1], **uncertain}
        elif unjudged[key] >= UNJUDGED_LIMIT:
            ended[key] = {'rule': f'no-verdict limit ({UNJUDGED_LIMIT}) ends the request', 'review': i + 1, 'request': key[1], **uncertain}
        if kind != kinds[i]:
            diverged.add(key)
    changes += [{**end, 'refused_after': refused[key]} for key, end in ended.items()]
    sequence = ''.join(MARK[k] if i == 0 or keys[i] == keys[i - 1] else '/' + MARK[k] for i, k in enumerate(kinds))
    caps = [e for e in ended.values() if e['rule'].startswith('failing-review')]
    return {'sequence': sequence, 'none': none, 'reward': reward,
            'none_limit_hit': any(e['rule'].startswith('no-verdict') for e in ended.values()),
            'capped': bool(caps), 'cap_uncertain': any(e.get('uncertain') for e in caps), 'changes': changes}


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
             'Sequence: ✓ pass, ✕ fail, ∅ no verdict, / a new request from the person. Reward is the grader result of the stored run.', '',
             '| Arm | Item | Reviews | Reward | What changes |', '| --- | --- | --- | --- | --- |']
    for r in changed:
        what = '; '.join(f"{c['rule']} (review {c['review']}" + (f", {c['refused_after']} later reviews refused" if 'refused_after' in c else '')
                         + (', uncertain: an earlier verdict in the request changed' if c.get('uncertain') else '') + ')' for c in r['changes'])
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
