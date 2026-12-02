#!/usr/bin/env python3
"""Extract review evidence from an archived trial and replay blocking policies offline."""

import argparse
import json
import re
import sqlite3
from collections import Counter, defaultdict
from contextlib import closing
from pathlib import Path

POLICIES = ('reproduced', 'declared')
DIGEST = re.compile(r'[0-9a-f]{64}')
# Runtime rules (extensions/agent-subagent/src/finding.ts, requests.ts); a change there needs the same change here.
NOTE_LABEL = re.compile(r'^\s*note\s*[(:]', re.IGNORECASE)
RUN_PROMPTS = ('You ended without reporting; check your work and call report.',
               'The run was cut off before you finished. Continue the work where you stopped and call report when it is done.')
SELF_CHECK_HEAD = 'You are working on one Ticket. When you believe the work is done'
JOB_END = re.compile(r'^\[job \S+ (finished|killed|lost)\]')


def is_note(finding, bundle1=False):
    """A note never blocks. Only bundle 1 reads a `NOTE (` or `NOTE:` claim as one; with it off the label means nothing."""
    return finding.get('kind') == 'note' or (bundle1 and bool(NOTE_LABEL.match(finding.get('claim') or '')))


def is_person_request(text):
    """Whether a user message is the person's own request, as bundle 1's `personRequests` reads it."""
    if text.strip() in RUN_PROMPTS or JOB_END.match(text.strip()):
        return False
    at = text.find(SELF_CHECK_HEAD)
    return (text if at < 0 else text[:at]).strip() != ''


def text_of(content):
    if isinstance(content, str):
        return content
    return '\n'.join(p['text'] for p in content or [] if p.get('type') == 'text')


def shell_call(seq, cid, part):
    return {'id': part['id'], 'conversation': cid, 'start_seq': seq, 'end_seq': None,
            'command': (part.get('arguments') or {}).get('command'), 'output': None,
            'exit_code': None, 'truncated': None, 'is_error': None}


def finish_shell(call, seq, message):
    # Older archives retain tool text but no structured exit status or truncation flag.
    structured = message.get('structuredOutput') or {}
    call.update(end_seq=seq, output=structured.get('output', text_of(message.get('content'))),
                exit_code=structured.get('exitCode'), truncated=structured.get('truncated'),
                is_error=message.get('isError', False))


def archive_messages(path):
    with closing(sqlite3.connect(f'{path.resolve().as_uri()}?mode=ro', uri=True)) as db:
        seq = 0
        for cid, record in db.execute('select conversation_id, record from entries order by commit_seq, id'):
            entry = json.loads(record)
            for message in entry.get('model') or []:
                yield seq, cid, entry.get('kind'), message
                seq += 1


def extract(path):
    pending, calls = {}, []
    verdicts, wrappers = {}, []
    tokens, tool_calls = defaultdict(list), Counter()
    requests = Counter()  # per conversation: person requests seen so far; a review belongs to the latest one
    for seq, cid, kind, message in archive_messages(path):
        role = message['role']
        if kind == 'pi.user' and role == 'user' and is_person_request(text_of(message.get('content'))):
            requests[cid] += 1
        if role == 'assistant':
            usage = message.get('usage')
            tokens[cid].append(None if usage is None else sum(usage.get(k) or 0 for k in ('input', 'output', 'cacheRead', 'cacheWrite')))
            for part in message.get('content') or []:
                if part.get('type') != 'toolCall':
                    continue
                tool_calls[cid] += 1
                key = (cid, part['name'], part['id'])
                if part['name'] == 'bash':
                    call = shell_call(seq, cid, part)
                    pending[key] = call
                    calls.append(call)
                elif part['name'] == 'verdict':
                    pending[key] = seq
        elif role == 'toolResult':
            tool = message['toolName']
            key = (cid, tool, message['toolCallId'])
            request = pending.pop(key, None)
            if tool == 'bash' and request is not None:
                finish_shell(request, seq, message)
            if message.get('isError'):
                continue
            text = text_of(message.get('content'))
            if tool == 'verdict' and request is not None and text.startswith('verdict '):
                verdict = json.loads(text.removeprefix('verdict '))
                if verdict.get('verdict') in ('pass', 'fail'):
                    verdicts[cid] = (key[2], request, verdict)
            elif tool == 'review':
                details = message.get('details') or {}
                head = re.fullmatch(r'review (pass|fail|none) ([0-9a-f]{64})', text.partition('\n')[0])
                if details.get('subagent') == 'reviewer' and details.get('conversationId') is not None and head:
                    child = details['conversationId']
                    # The reviewer conversation is reused, so its latest verdict may be an earlier review's; a `none` review has none.
                    recorded = None if head[1] == 'none' else verdicts.get(child)
                    wrappers.append((child, head[1], head[2], message.get('durationMs'), recorded, cid, requests[cid]))
    reviews = []
    for cid, outcome, digest, duration, recorded, parent, request in wrappers:
        verdict_id, verdict_seq, verdict = recorded or (None, None, None)
        if verdict is not None and verdict['verdict'] != outcome:
            raise ValueError(f'conversation {cid}: review and accepted verdict disagree')
        usage = tokens[cid]
        cost = {'tokens': sum(usage) if usage and None not in usage else None,
                'duration_ms': duration, 'tool_calls': tool_calls[cid]}
        reviews.append({'conversation': cid, 'verdict_id': verdict_id, 'verdict_seq': verdict_seq,
                        'review_digest': digest, 'live_outcome': outcome, 'verdict': verdict, 'cost': cost,
                        'parent': parent, 'request': request})
    children = {r['conversation'] for r in reviews}
    return {'reviews': reviews, 'calls': [c for c in calls if c['conversation'] in children]}


def index(rows, key):
    by_key = {}
    for row in rows:
        value = row[key]
        if value in by_key:
            raise ValueError(f'duplicate {key}: {value}')
        by_key[value] = row
    return by_key


def artifact(value):
    if not isinstance(value, str) or not DIGEST.fullmatch(value):
        raise ValueError(f'expected a SHA-256 artifact identity, got {value!r}')
    return value


def match_observation(call, cutoff, claimed_output):
    if cutoff is None or call['end_seq'] is None or not call['start_seq'] < call['end_seq'] < cutoff:
        return 'execution not completed before the verdict'
    if call['truncated'] is not False:
        return 'output completeness unknown or truncated'
    if type(call['exit_code']) is not int or call['is_error'] is not (call['exit_code'] != 0):
        return 'completed process exit status unavailable'
    if not isinstance(call['output'], str) or call['output'].strip() != claimed_output.strip():
        return 'claimed output differs from recorded output'
    return None


def execution_evidence(observations, review, requirement, witness, finding, submitted):
    if not observations:
        return 'unverified', 'no matching command in the reviewer conversation'
    confirmed, reason = False, None
    reproduced = False
    for call in observations:
        rejection = match_observation(call, review['verdict_seq'], finding['output'])
        if rejection is None and call['artifact'] is None:
            rejection = 'execution artifact identity unavailable'
        if rejection is None and call['artifact'] != submitted:
            rejection = 'execution artifact differs from submission'
        call['rejection'] = rejection
        reason = reason or rejection
        if rejection is not None:
            continue
        confirmed = True
        if (requirement is not None and witness is not None and witness['artifact'] == submitted
                and witness['requirement'] == requirement['id'] and witness['command'] == call['command']
                and witness['exit_code'] == call['exit_code'] and witness['output'].strip() == call['output'].strip()):
            reproduced = True
    if reproduced:
        return 'independently reproduced', 'recorded execution matches independent requirement witness'
    if confirmed:
        return 'observed execution', 'no independent witness for this requirement and command'
    return 'unverified', reason


def judge_finding(i, finding, review, calls, design, bindings, evidence, label, policy, bundle1=False):
    requirement = design['requirements'].get(evidence.get('requirement'))
    judged_requirement = design['requirements'].get(label.get('requirement'))
    defect = design['defects'].get(label.get('defect'))
    if label.get('defect') is not None and (defect is None or judged_requirement is None or defect['requirement'] != judged_requirement['id']):
        raise ValueError(f"finding {i}: unknown defect or requirement mismatch")
    if (label.get('requirement') is not None and judged_requirement is None) or (evidence.get('requirement') is not None and requirement is None):
        raise ValueError(f'finding {i}: unknown requirement')
    if label.get('status') not in (None, 'valid', 'invalid', 'uncertain'):
        raise ValueError(f'finding {i}: unknown adjudication status')
    if defect is not None and label.get('status') != 'valid':
        raise ValueError(f'finding {i}: only valid findings may match a known defect')
    argued_execution = bool(finding.get('command') and finding.get('output')) and not is_note(finding, bundle1)
    declared = 'defect' if review['verdict']['verdict'] == 'fail' and argued_execution else 'note'
    observation_rows = []
    if argued_execution:
        observation_rows = [dict(c, artifact=bindings.get(c['id'])) for c in calls if c['command'] == finding['command']]
        level, reason = execution_evidence(observation_rows, review, requirement, evidence.get('witness'), finding, design['artifact'])
    elif requirement is not None and evidence.get('static_trace'):
        level, reason = 'static trace', evidence['static_trace']
    else:
        level, reason = 'unverified', 'no independently checked static trace or recorded execution cited'
    return {'index': i, 'claim': finding['claim'], 'disposition': declared, 'cited_criterion': finding.get('criterion'),
            'requirement': requirement, 'submitted_evidence': finding, 'observations': observation_rows,
            'checked_evidence': evidence, 'adjudicated_requirement': judged_requirement,
            'independent_defect': defect, 'adjudication': label.get('status', 'uncertain'), 'evidence_level': level,
            'reason': reason, 'block': declared == 'defect' and (policy == 'declared' or level == 'independently reproduced')}


def case_design(case, gold):
    if artifact(case['artifact']) != artifact(gold['artifact']):
        raise ValueError(f"case {case['id']}: adjudication artifact differs from submission")
    requirements = index(case['requirements'], 'id')
    defects = index(gold['defects'], 'id')
    for defect in defects.values():
        requirement = defect['requirement']
        if requirement not in requirements:
            raise ValueError(f"case {case['id']}: unknown defect requirement {requirement}")
        if not defect['reference']:
            raise ValueError(f"case {case['id']}: missing known-defect reference")
    return {'artifact': case['artifact'], 'requirements': requirements, 'defects': defects, 'complete': gold['complete'] is True}


def replay_review(selected, trace, design, labels, policy, bundle1=False):
    review = index(trace['reviews'], 'conversation')[selected['conversation']]
    if review['verdict_id'] != selected['verdict_id']:
        raise ValueError(f"review {selected['id']}: trace verdict differs from the frozen selection")
    verdict = review['verdict'] or {}
    calls = [c for c in trace['calls'] if c['conversation'] == review['conversation']]
    bindings = selected.get('call_artifacts', {})
    if bindings.keys() - index(calls, 'id').keys():
        raise ValueError(f"review {selected['id']}: artifact binding references unknown call")
    for digest in bindings.values():
        artifact(digest)
    evidence = selected.get('checked_evidence', {})
    for checked in evidence.values():
        if (witness := checked.get('witness')) is not None:
            if witness['requirement'] != checked['requirement'] or artifact(witness['artifact']) != design['artifact']:
                raise ValueError(f"review {selected['id']}: independent witness version or requirement mismatch")
            if not witness['reference'] or not witness['command'] or not witness['output'].strip() or type(witness['exit_code']) is not int:
                raise ValueError(f"review {selected['id']}: incomplete independent witness")
    findings = verdict.get('findings') or []
    if (labels.keys() | evidence.keys()) - {str(i) for i in range(len(findings))}:
        raise ValueError(f"review {selected['id']}: annotation references unknown finding")
    rows = [judge_finding(i, f, review, calls, design, bindings, evidence.get(str(i), {}), labels.get(str(i), {}), policy, bundle1)
            for i, f in enumerate(findings)]
    block = any(row['block'] for row in rows) if verdict else None
    if policy == 'declared' and verdict:
        block = verdict['verdict'] == 'fail'
    return {'id': selected['id'], 'case': selected['case'], 'variant': selected['variant'],
            'artifact': design['artifact'], 'trace': selected['trace'], 'conversation': review['conversation'],
            'verdict_id': review['verdict_id'], 'review_digest': review['review_digest'], 'verdict': verdict or None,
            'live_outcome': review['live_outcome'], 'cost': review['cost'], 'findings': rows, 'block': block}


def ratio(numerator, denominator, **extra):
    return {'numerator': numerator, 'denominator': denominator, **extra}


def finding_metrics(reviews, keep, defect_count):
    findings = [(r['case'], f) for r in reviews for f in r['findings'] if keep(f)]
    labels = Counter(f['adjudication'] for _, f in findings)
    found = {(case, f['independent_defect']['id']) for case, f in findings if f['independent_defect'] is not None}
    return {'precision': ratio(labels['valid'], labels['valid'] + labels['invalid'], unresolved=labels['uncertain']),
            'recall': ratio(len(found), defect_count), 'invalid': labels['invalid']}


def summarize(reviews, designs):
    defect_count = sum(len(d['defects']) for d in designs.values())
    reported = finding_metrics(reviews, lambda f: f['disposition'] == 'defect', defect_count)
    blocked = finding_metrics(reviews, lambda f: f['block'], defect_count)
    clean = [r for r in reviews if r['block'] is not None and designs[r['case']]['complete'] and not designs[r['case']]['defects']]
    return {
        'reviews': len(reviews), 'no_verdict': sum(r['block'] is None for r in reviews),
        'finding_precision': reported['precision'], 'known_defect_recall': reported['recall'],
        'blocker_precision': blocked['precision'], 'known_defect_blocker_recall': blocked['recall'],
        'false_blocks_clean_reviews': ratio(sum(r['block'] for r in clean), len(clean)),
        'blocked_reviews': sum(r['block'] is True for r in reviews),
        'blocked_invalid_findings': blocked['invalid'],
        'review_cost': {field: {'total': sum(xs), 'recorded': len(xs), 'reviews': len(reviews)}
                        for field in ('tokens', 'duration_ms', 'tool_calls')
                        for xs in [[r['cost'][field] for r in reviews if r['cost'][field] is not None]]},
    }


def score(dataset, adjudication, traces, policy):
    if policy not in POLICIES:
        raise ValueError(f'unknown policy: {policy}')
    if dataset['id'] != adjudication['dataset']:
        raise ValueError('adjudication belongs to a different dataset')
    cases = index(dataset['cases'], 'id')
    gold = index(adjudication['cases'], 'id')
    if cases.keys() != gold.keys():
        raise ValueError('adjudication must cover exactly the frozen cases')
    designs = {key: case_design(case, gold[key]) for key, case in cases.items()}
    selected = index(dataset['reviews'], 'id')
    labels = adjudication['findings']
    if labels.keys() - selected.keys():
        raise ValueError('adjudication references unknown reviews')
    variants = index(dataset['variants'], 'id')
    seen = set()
    rows = []
    for item in selected.values():
        pair = item['variant'], item['case']
        if pair in seen or item['variant'] not in variants or item['case'] not in cases:
            raise ValueError(f"review {item['id']}: expected one review per variant and case")
        seen.add(pair)
        rows.append(replay_review(item, traces[item['trace']], designs[item['case']], labels.get(item['id'], {}), policy,
                                  variants[item['variant']].get('bundle1') is True))
    if seen != {(v, c) for v in variants for c in cases}:
        raise ValueError('each variant must cover every frozen case')
    return {'dataset': dataset['id'], 'synthetic': dataset['synthetic'], 'policy': policy,
            'adjudication_reference': adjudication['reference'], 'reviews': rows,
            'variants': {v: summarize([r for r in rows if r['variant'] == v], designs) for v in variants}}


def markdown(report):
    label = 'Synthetic fixture' if report['synthetic'] else 'Holdout'
    lines = [f'# {label}: review evidence replay', '', f"Dataset: {report['dataset']}. Policy: `{report['policy']}`.", '',
             '| Variant | Finding precision | Known-defect recall | False blocks on clean reviews | Blocker precision | Known-defect blocker recall | Unresolved findings | No verdict | Review tokens | Review ms | Tool calls |',
             '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |']
    for variant, totals in report['variants'].items():
        ratios = [totals[k] for k in ('finding_precision', 'known_defect_recall', 'false_blocks_clean_reviews',
                                     'blocker_precision', 'known_defect_blocker_recall')]
        cell = [variant, *(f"{m['numerator']}/{m['denominator']}" for m in ratios),
                str(ratios[0]['unresolved']), str(totals['no_verdict'])]
        for k in ('tokens', 'duration_ms', 'tool_calls'):
            cost = totals['review_cost'][k]
            cell.append(f"{cost['total']} ({cost['recorded']}/{cost['reviews']} reviews recorded)")
        lines.append('| ' + ' | '.join(cell) + ' |')
    return '\n'.join(lines) + '\n'


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    capture = commands.add_parser('extract', help='normalize evidence from a trial directory or pivot.sqlite')
    capture.add_argument('archive', type=Path)
    capture.add_argument('--json', type=Path, required=True)
    replay = commands.add_parser('score', help='replay cached evidence with independently prepared adjudication')
    replay.add_argument('dataset', type=Path)
    replay.add_argument('adjudication', type=Path)
    replay.add_argument('--policy', choices=POLICIES, default='reproduced')
    replay.add_argument('--json', type=Path, required=True)
    replay.add_argument('--markdown', type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.action == 'extract':
            db = args.archive / 'agent/pivot/pivot.sqlite' if args.archive.is_dir() else args.archive
            write_json(args.json, extract(db))
        else:
            dataset = load(args.dataset)
            traces = {name: load(args.dataset.parent / name) for name in {r['trace'] for r in dataset['reviews']}}
            result = score(dataset, load(args.adjudication), traces, args.policy)
            write_json(args.json, result)
            args.markdown.write_text(markdown(result), encoding='utf-8')
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError) as exc:
        parser.error(str(exc))


if __name__ == '__main__':
    main()
