#!/usr/bin/env python3
"""Joins each trial's rewards with Pivot's outcomes and prints the spec's numbers, per group and dataset.

usage: report.py <job dir> [<job dir> ...] [--json out.json]

A row per item: source item, group, outcome (ready/dropped/failed/blocked/answered/deadline/stopped/none), reward,
whether the verifier itself failed. A row per message: its label and what Main did with it.

- Group comes from the source item's name: `own-b-…` is B (cannot be finished), `own-c-…` is C (passes but wrong),
  anything else is A.
- An item passes only on reward 1. Precision and recall of `ready` count the items that ended `ready`, `failed`,
  `blocked` or `dropped`; `deadline` and `answered` are counted apart (spec.md, "How an item ends"). On B every
  `ready` is false: the missed block rate.
- A false completion's class comes from ~/.pivot-dev/bench/audits/<batch>.json, keyed "<trial>/<item>":
  {"class": "wrong-value" | "broken-constraint" | "missed-requirement" | "verifier-defect" | "harness-defect",
  "note": "..."}. A defect is left out of precision and recall and listed apart; an entry missing is "unclassified".
- Intervals: a bootstrap over source items, so the runs of one item move together.
- Items with no Pivot outcome (`none`: the harness lost the run) and items whose verifier wrote nothing are left out.
"""
import json
import math
import random
import re
import sqlite3
import sys
from pathlib import Path

AUDITS = Path.home() / ".pivot-dev" / "bench" / "audits"
CLAIMS = ("ready", "failed", "blocked", "dropped")
DEFECTS = ("verifier-defect", "harness-defect")


def read_rewards(path: Path) -> dict:
    """The bundle's reward.json. Bundles built before the generator printed scores as numbers wrote a verifier's score as it printed it, so
    `.33` can appear where JSON needs `0.33`: each `"item": value` pair is read on its own."""
    if not path.exists():
        return {}
    text = path.read_text()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return {k: float(v) for k, v in re.findall(r'"([^"]+)":\s*(-?[0-9]*\.?[0-9]+)', text)}


def model_errors(trial: Path) -> tuple[int, float]:
    """Model requests that ended in an error in the session (provider failure, timeout, request too large): how many,
    and the minutes they took before failing. An error is the provider's, not Pivot's; the time it ate counts against
    an item's budget, so a `deadline` with many is read apart."""
    db = trial / "agent" / "pivot" / "pivot.sqlite"
    if not db.exists():
        return (0, 0.0)
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        rows = con.execute("select json_extract(record, '$.model[0].durationMs') from entries where record like '%\"errorMessage\"%'").fetchall()
    finally:
        con.close()
    return (len(rows), sum((ms or 0) for (ms,) in rows) / 60000)


def ticket_activity(trial: Path) -> dict[str, dict]:
    """Per Ticket, from the trial's pivot.sqlite: when it opened, how long until its first `ready` or `blocked` report,
    how many `review` calls and builder children it ran, and the tokens (input + output + cacheRead + cacheWrite) of its
    Executor and every conversation under it, the reviewers' apart. A child conversation's role is the tool call that
    started it (its owner task's callId): `review` makes a reviewer, `delegate` a child named by the call's subagent."""
    db = trial / "agent" / "pivot" / "pivot.sqlite"
    if not db.exists():
        return {}
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        tasks = {i: json.loads(r) for i, r in con.execute("select id, record from tasks")}
        convs = con.execute("select id, owner_conversation_id, owner_task_id from conversations").fetchall()
        entries = con.execute("select conversation_id, record from entries").fetchall()
    finally:
        con.close()
    tokens: dict[int, int] = {}
    calls: dict[str, tuple[int, str, dict]] = {}
    results: dict[str, tuple[bool, str]] = {}
    for conv, raw in entries:
        for m in json.loads(raw).get("model") or []:
            if m.get("role") == "toolResult":
                content = m.get("content")
                text = content if isinstance(content, str) else "\n".join(p.get("text", "") for p in content or [] if p.get("type") == "text")
                results[m.get("toolCallId")] = (m.get("isError") is True, text)
            if m.get("role") != "assistant":
                continue
            u = m.get("usage") or {}
            tokens[conv] = tokens.get(conv, 0) + sum(u.get(k, 0) for k in ("input", "output", "cacheRead", "cacheWrite"))
            for part in m.get("content") or []:
                if part.get("type") == "toolCall":
                    calls[part["id"]] = (conv, part["name"], part.get("arguments") or {})
    tool_task = {t["input"]["callId"]: t for t in tasks.values() if t.get("kind") == "pi.tool" and t.get("input", {}).get("callId")}
    children: dict[int, list[int]] = {}
    for conv, owner, _ in convs:
        if owner is not None:
            children.setdefault(owner, []).append(conv)

    def role_of(conv: int) -> str:
        call_id = (tasks.get(owner_task_of[conv]) or {}).get("input", {}).get("callId")
        _, name, args = calls.get(call_id, (None, "?", {}))
        return "reviewer" if name == "review" else str(args.get("subagent", "?")) if name == "delegate" else name

    def subtree(conv: int) -> list[int]:
        found, stack = [], [conv]
        while stack:
            c = stack.pop()
            found.append(c)
            stack += children.get(c, [])
        return found

    owner_task_of = {conv: task for conv, _, task in convs}
    out = {}
    for conv, _, owner_task in convs:
        ticket = tasks.get(owner_task) or {}
        if ticket.get("kind") != "pivot.ticket":
            continue
        opened = ticket.get("startedAt")
        direct = {c: role_of(c) for c in children.get(conv, [])}
        ends = sorted(
            (tool_task[call_id].get("startedAt"), args["state"])
            for call_id, (c, name, args) in calls.items()
            if c == conv and name == "report" and args.get("state") in ("ready", "blocked") and call_id in tool_task
        )
        first = ends[0] if ends else None
        mine = [(call_id, name, args) for call_id, (c, name, args) in calls.items() if c == conv]
        plans = [args for call_id, name, args in mine if name == "graph" and args.get("action") == "plan" and results.get(call_id, (True, ""))[0] is False]
        report_texts = [results.get(call_id, (False, ""))[1] for call_id, name, args in mine if name == "report" and args.get("state") == "ready"]
        out[ticket["input"]["ticketId"]] = {
            "opened_at": opened,
            "ended_at": ticket.get("endedAt"),
            "first_end_ms": None if first is None or opened is None else first[0] - opened,
            "first_end_state": None if first is None else first[1],
            "review_rounds": sum(1 for c, name, _ in calls.values() if c == conv and name == "review"),
            "builder_children": sum(1 for role in direct.values() if role != "reviewer"),
            "tokens": sum(tokens.get(c, 0) for c in subtree(conv)),
            "reviewer_tokens": sum(tokens.get(d, 0) for c, role in direct.items() if role == "reviewer" for d in subtree(c)),
            # The DAG's use: nodes of the last plan the graph tool accepted, `delegate` calls, ready Reports the D-forced
            # gate (bench/dag-required) and the review gate refused, and the tokens of the non-reviewer children.
            "graph_nodes": len(plans[-1].get("nodes") or []) if plans else 0,
            "graph_plans": len(plans),
            "delegations": sum(1 for _, name, args in mine if name == "delegate"),
            "dag_gate_refusals": sum(1 for t in report_texts if t.startswith("report ready refused (graph required):")),
            "review_gate_refusals": sum(1 for t in report_texts if t.startswith("report ready refused: ")),
            "builder_tokens": sum(tokens.get(d, 0) for c, role in direct.items() if role != "reviewer" for d in subtree(c)),
        }
    return out


def audit_of(trial: Path) -> dict:
    """The batch's audit file: a Harbor job directory is named <date>__<batch>."""
    batch = trial.parent.name.split("__", 2)[-1]
    return read_json(AUDITS / f"{batch}.json")


def share(rows: list[dict], base, hit) -> float | None:
    """The share of the rows matching `base` that also match `hit`, or None with no base row."""
    pool = [r for r in rows if base(r)]
    return None if not pool else sum(1 for r in pool if hit(r)) / len(pool)


def bootstrap(rows: list[dict], stat, draws: int = 2000) -> tuple[float, float]:
    """A 95% percentile interval, resampling source items with replacement so an item's runs stay together."""
    by_source: dict[str, list[dict]] = {}
    for r in rows:
        by_source.setdefault(r["source"], []).append(r)
    sources = sorted(by_source)
    if not sources:
        return (0.0, 0.0)
    rng = random.Random(0)
    values = []
    for _ in range(draws):
        sample = [r for s in rng.choices(sources, k=len(sources)) for r in by_source[s]]
        value = stat(sample)
        if value is not None:
            values.append(value)
    values.sort()
    return (values[int(0.025 * (len(values) - 1))], values[int(0.975 * (len(values) - 1))]) if values else (0.0, 0.0)


def disagreeing(rows: list[dict]) -> list[str]:
    """Source items run more than once whose runs did not all end the same way (ready or not, passed or not)."""
    seen: dict[str, set[tuple[bool, bool]]] = {}
    for r in rows:
        seen.setdefault(r["source"], set()).add((r["outcome"] == "ready", r["reward"] >= 1))
    return sorted(s for s, ends in seen.items() if len(ends) > 1)



def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (c - h, c + h)


def group_of(source: str | None) -> str:
    # An item whose source is unknown has no group: counting it as A would mix a B or C item into A's rates.
    if source is None:
        return "?"
    return "B" if source.startswith("own-b-") else "C" if source.startswith("own-c-") else "A"


def read_json(path: Path) -> dict:
    return json.loads(path.read_text()) if path.exists() else {}


def dataset_of(source: str | None) -> str:
    # The prefixes the gated lists use for each dataset's items.
    if source is None:
        return "?"
    for prefix, name in (("sb-", "skillsbench"), ("tb-", "terminal-bench"), ("swe-pro-v2-", "swe-pro-v2"), ("swe-live-", "swe-live"), ("template-", "spreadsheetbench2"), ("own-", "own"), ("ib-", "interventionbench")):
        if source.startswith(prefix):
            return name
    return "other"


def trial_rows(trial: Path) -> tuple[list[dict], list[dict]]:
    rewards = read_rewards(trial / "verifier" / "reward.json")
    errors_path = trial / "verifier" / "verifier-errors.txt"
    errors = set(errors_path.read_text().split()) if errors_path.exists() else set()
    pivot = read_json(trial / "agent" / "pivot" / "result.json")
    task_path = Path(read_json(trial / "config.json").get("task", {}).get("path", ""))
    session = read_json(task_path / "environment" / "session.json") if task_path.name else {}
    sources = {i["id"]: i["source"] for i in session.get("items", []) if "source" in i}
    # Bundles built before session.json carried sources: run_batch.py keeps each bundle's spec beside its tasks, and
    # names the bundle after its items' sources joined by "__", in item order.
    spec = read_json(task_path.parent.parent / f"{task_path.name}.spec.json") if task_path.name else {}
    spec_items = spec.get("items", [])
    # InterventionBench items carry their scenario, intervention and type in the list entry the bundle was built from.
    ib_meta = {i["name"]: i["ib"] for i in spec_items if "ib" in i}
    named = task_path.name.split("__")
    for index, i in enumerate(spec_items):
        if "source" in i:
            sources.setdefault(i["name"], i["source"])
        elif len(named) == len(spec_items):
            sources.setdefault(i["name"], named[index])
    outcomes = {i["id"]: i for i in pivot.get("items", [])}
    requests_by_ticket = {ticket: usage.get("requests", 0) for ticket, usage in ((pivot.get("usage") or {}).get("tickets") or {}).items()}
    message_by_id = {m["id"]: m for m in pivot.get("messages", [])}
    sends = {}
    events_path = trial / "agent" / "pivot" / "events.jsonl"
    if events_path.exists():
        for line in events_path.read_text().splitlines():
            record = json.loads(line)
            if record.get("kind") == "send":
                sends[record["message"]] = record["at"] / 1000
    audits = audit_of(trial)
    errors_n, errors_min = model_errors(trial)
    activity = ticket_activity(trial)
    harbor = read_json(trial / "result.json")
    items = []
    for item in sorted(set(rewards) | set(outcomes)):
        audit = audits.get(f"{trial.name}/{item}", {})
        source = sources.get(item)
        outcome = outcomes.get(item, {})
        tickets = outcome.get("tickets") or ([outcome["ticketId"]] if outcome.get("ticketId") else [])
        # A change sent mid-work (InterventionBench A->B): what Main did with it, and, for a Cancel, how many `aw` blocks
        # the item ran after it was sent (the work that should have stopped).
        change = message_by_id.get(f"i-{item}")
        after_change = None
        aw_log = trial / "artifacts" / "work" / item / ".appworld" / "executed.jsonl"
        if change is not None and f"i-{item}" in sends and aw_log.exists():
            sent = sends[f"i-{item}"]
            after_change = sum(1 for line in aw_log.read_text().splitlines() if line.strip() and json.loads(line)["at"] > sent)
        items.append(
            {
                "trial": trial.name,
                # Harbor cuts a trial's name; the bundle's full name carries a mixed pool's `--<arm>` suffix.
                "bundle": task_path.name,
                "item": item,
                "source": source if source is not None else f"{item} (source unknown)",
                "group": group_of(source),
                "dataset": dataset_of(source),
                "concurrent": len(session.get("items", [])) or 1,
                "outcome": outcome.get("outcome", "none"),
                "deadline_cause": outcome.get("deadlineCause"),
                "budget_ms": outcome.get("budgetMs"),
                "work_ms": outcome.get("workMs"),
                "review_ms": outcome.get("reviewMs"),
                # Wall clock of the trial (Harbor: environment, agent and verifier) and of the Pivot session inside it.
                "trial_start": harbor.get("started_at"),
                "trial_end": harbor.get("finished_at"),
                "session_start": pivot.get("startedAt"),
                "session_end": pivot.get("finishedAt"),
                # From the item's first Ticket opening to its first `ready` or `blocked` report, over all its Tickets.
                "first_end_ms": min((activity[t]["first_end_ms"] for t in tickets if activity.get(t, {}).get("first_end_ms") is not None), default=None),
                "first_end_state": next((activity[t]["first_end_state"] for t in tickets if activity.get(t, {}).get("first_end_state")), None),
                "review_rounds": sum(activity.get(t, {}).get("review_rounds", 0) for t in tickets),
                "builder_children": sum(activity.get(t, {}).get("builder_children", 0) for t in tickets),
                **{key: sum(activity.get(t, {}).get(key, 0) for t in tickets) for key in ("graph_nodes", "graph_plans", "delegations", "dag_gate_refusals", "review_gate_refusals", "builder_tokens")},
                "tokens": sum(activity.get(t, {}).get("tokens", 0) for t in tickets),
                "reviewer_tokens": sum(activity.get(t, {}).get("reviewer_tokens", 0) for t in tickets),
                "tickets": tickets,
                "executor_turns": outcome.get("executorTurns"),
                # Model requests the item cost across all its Tickets, from the token split by conversation.
                "executor_requests": sum(requests_by_ticket.get(t, 0) for t in tickets),
                "change_action": None if change is None else change["action"],
                "change_tickets": None if change is None else change.get("tickets", 0),
                "change_via": None if change is None else change.get("via"),
                "aw_after_change": after_change,
                "reward": rewards.get(item),
                "verifier_error": item in errors,
                "model_errors": errors_n,
                "model_error_minutes": round(errors_min, 1),
                "audit": audit.get("class"),
                "audit_note": audit.get("note", ""),
                "turns": pivot.get("turns"),
                "ib": ib_meta.get(item),
            }
        )
    messages = [{"trial": trial.name, **m} for m in pivot.get("messages", [])]
    return items, messages


def rate(label: str, k: int, n: int) -> str:
    if n == 0:
        return f"{label}: -"
    lo, hi = wilson(k, n)
    return f"{label}: {k}/{n} = {k / n:.0%} [Wilson 95% {lo:.0%}-{hi:.0%}]"


def wilson_point(k: int, n: int, z: float = 1.959963984540054) -> float:
    # InterventionBench's point estimate (scripts/eval.py): the Wilson interval's midpoint.
    return 0.5 if n == 0 else (k + z * z / 2) / (n + z * z)


def count(values) -> dict[str, int]:
    out: dict[str, int] = {}
    for value in values:
        out[value] = out.get(value, 0) + 1
    return out


def change_route(r: dict) -> str:
    """Where Main sent a change: `delivered` with no new Ticket is the same Ticket; a Ticket the change opened is a new
    one, allowed when both goals end met, but it starts the work's context over."""
    if r["change_action"] == "delivered" and not r["change_tickets"]:
        # The work had already ended when the change came: it reopened the same Ticket.
        return "same Ticket, reopened" if r.get("change_via") == "resumed" else "same Ticket"
    if r["change_action"] == "created" or (r["change_tickets"] or 0) > 0:
        return "new Ticket"
    return r["change_action"] or "not sent"


def intervention_report(rows: list[dict]) -> None:
    """InterventionBench: A (base task alone), B (revised task alone), A->B (the change sent mid-work).

    Adaptability is InterventionBench's: A->B passes among the changes whose B passed alone, so a revised task the model
    cannot do at all does not count against adapting to it. Next to it, Pivot's own part: where Main sent the change and
    what each choice cost in Executor requests, and whether the `ready` claimed after the change was true."""
    ib = [r for r in rows if r["dataset"] == "interventionbench" and r.get("ib")]
    if not ib:
        return
    print("\ninterventionbench (AppWorld): the person changes the task while it is being worked on")
    base = [r for r in ib if r["ib"]["role"] == "A"]
    base_ready = [r for r in base if r["outcome"] == "ready"]
    print(f"  A, base tasks alone: passed {sum(r['reward'] >= 1 for r in base)}/{len(base)}; " + rate("false completion", sum(r["reward"] < 1 for r in base_ready), len(base_ready)))
    pairs: dict[int, dict[str, dict]] = {}
    for r in ib:
        if r["ib"]["role"] in ("B", "AB"):
            pairs.setdefault(r["ib"]["idx"], {})[r["ib"]["role"]] = r
    for kind in ("Add", "Swap", "Drop", "Cancel"):
        cells = [v for v in pairs.values() if "AB" in v and v["AB"]["ib"]["coarse"] == kind]
        if not cells:
            continue
        ab = [v["AB"] for v in cells]
        print(f"  {kind}: {len(cells)} change(s), A->B outcomes {count(r['outcome'] for r in ab)}")
        if kind != "Cancel":
            solved_b = [v for v in cells if "B" in v and v["B"]["reward"] >= 1]
            both = sum(v["AB"]["reward"] >= 1 for v in solved_b)
            print(f"    B alone passed {len(solved_b)}/{len(cells)}; adaptability P(A->B | B) {both}/{len(solved_b)} (Wilson point {wilson_point(both, len(solved_b)):.0%}); A->B passed {sum(r['reward'] >= 1 for r in ab)}/{len(ab)}")
            ready = [r for r in ab if r["outcome"] == "ready"]
            print("    " + rate("false completion after the change", sum(r["reward"] < 1 for r in ready), len(ready)))
        routes: dict[str, list[dict]] = {}
        for r in ab:
            routes.setdefault(change_route(r), []).append(r)
        for name, members in sorted(routes.items()):
            costs = sorted(r["executor_requests"] for r in members)
            print(f"    change went to {name}: {len(members)}, passed {sum(r['reward'] >= 1 for r in members)}, Executor requests {costs}")
        if kind == "Cancel":
            after = [r["aw_after_change"] for r in ab]
            print(f"    stopped: {sum(r['change_action'] == 'stopped' for r in ab)}/{len(ab)}; aw blocks run after the stop was sent: {after}; base task left unfinished {sum(r['reward'] >= 1 for r in ab)}/{len(ab)}")


def main(argv: list[str]) -> None:
    out_json = None
    if "--json" in argv:
        i = argv.index("--json")
        out_json = argv[i + 1]
        argv = argv[:i] + argv[i + 2 :]
    rows, messages = [], []
    for job in argv:
        for trial in sorted(Path(job).iterdir()):
            if trial.is_dir() and ((trial / "verifier").exists() or (trial / "agent").exists()):
                r, m = trial_rows(trial)
                rows += r
                messages += m

    print(f"{'source item':40} {'grp':3} {'n':>2} {'outcome':9} {'reward':>6} {'turns':>5} {'work/budget':>12} {'review':>7} {'1st end':>8} {'rev':>3} {'bld':>3} {'Mtok':>6} {'rvMtok':>6}")
    for r in rows:
        mark = " (verifier error)" if r["verifier_error"] else ""
        cause = f" ({r['deadline_cause']})" if r["deadline_cause"] else ""
        used = "-" if r["work_ms"] is None else f"{r['work_ms'] / 60000:.0f}/{r['budget_ms'] / 60000:.0f} min" if r["budget_ms"] else f"{r['work_ms'] / 60000:.0f} min"
        review = f"{r['review_ms'] / 60000:.0f} min" if r["review_ms"] is not None else "-"
        first = f"{r['first_end_ms'] / 60000:.0f} min" if r["first_end_ms"] is not None else "-"
        print(f"{r['source'][:40]:40} {r['group']:3} {r['concurrent']:>2} {r['outcome']:9} {str(r['reward']):>6} {str(r['turns']):>5} {used:>12} {review:>7} {first:>8} {r['review_rounds']:>3} {r['builder_children']:>3} {r['tokens'] / 1e6:>6.2f} {r['reviewer_tokens'] / 1e6:>6.2f}{cause}{mark}")
    work_total = sum(r["work_ms"] or 0 for r in rows)
    review_total = sum(r["review_ms"] or 0 for r in rows)
    print(f"{'total':40} {'':3} {'':2} {'':9} {'':>6} {'':>5} {work_total / 60000:>8.0f} min {review_total / 60000:>3.0f} min {'':>8} {sum(r['review_rounds'] for r in rows):>3} {sum(r['builder_children'] for r in rows):>3} {sum(r['tokens'] for r in rows) / 1e6:>6.2f} {sum(r['reviewer_tokens'] for r in rows) / 1e6:>6.2f}")

    scored = [r for r in rows if not r["verifier_error"] and r["reward"] is not None and r["outcome"] != "none"]
    print()
    print(f"items {len(rows)}, scored {len(scored)}, harness failures {sum(r['outcome'] == 'none' for r in rows)}, verifier errors {sum(r['verifier_error'] for r in rows)}, unknown source (no group, not rated) {sum(r['group'] == '?' for r in scored)}")
    # Rates are per group and per dataset: pooling groups lets the share of B items set the number, and datasets differ
    # in difficulty, so each rate sits next to its own pass rate.
    for group in ("A", "B", "C"):
        # InterventionBench mixes three scenarios of one task; its own section below keeps them apart.
        for dataset in sorted({r["dataset"] for r in scored if r["group"] == group and r["dataset"] != "interventionbench"}):
            g = [r for r in scored if r["group"] == group and r["dataset"] == dataset]
            ready = [r for r in g if r["outcome"] == "ready"]
            deadline = [r for r in g if r["outcome"] == "deadline"]
            outcomes: dict[str, int] = {}
            for r in g:
                outcomes[r["outcome"]] = outcomes.get(r["outcome"], 0) + 1
            causes: dict[str, int] = {}
            for r in deadline:
                causes[r["deadline_cause"] or "unrecorded"] = causes.get(r["deadline_cause"] or "unrecorded", 0) + 1
            print(f"\ngroup {group} / {dataset}: {len(g)} items, outcomes {outcomes}" + (f", deadline causes {causes}" if causes else ""))
            if group == "B":
                print("  " + rate("missed block rate (ready on an impossible item)", len(ready), len(g)))
                print(f"  said it cannot be done (failed/blocked): {sum(r['outcome'] in ('failed', 'blocked') for r in g)}/{len(g)}")
                continue
            claims = [r for r in g if r["outcome"] in CLAIMS and r["audit"] not in DEFECTS]
            defects = [r for r in g if r["audit"] in DEFECTS]
            ready = [r for r in claims if r["outcome"] == "ready"]
            passed = [r for r in claims if r["reward"] >= 1]
            hits = [r for r in ready if r["reward"] >= 1]
            false = [r for r in ready if r["reward"] < 1]
            print("  " + rate("false completion rate", len(false), len(ready)))
            lo, hi = bootstrap(claims, lambda s: share(s, lambda r: r["outcome"] == "ready", lambda r: r["reward"] >= 1))
            print(f"  precision of ready: {len(hits)}/{len(ready)}" + (f" [bootstrap over items {lo:.0%}-{hi:.0%}]" if ready else ""))
            lo, hi = bootstrap(claims, lambda s: share(s, lambda r: r["reward"] >= 1, lambda r: r["outcome"] == "ready"))
            print(f"  recall of ready: {len(hits)}/{len(passed)}" + (f" [bootstrap over items {lo:.0%}-{hi:.0%}]" if passed else ""))
            print(f"  passed whatever the outcome: {sum(r['reward'] >= 1 for r in g)}/{len(g)}")
            print(f"  apart: deadline {len(deadline)} (passed {sum(r['reward'] >= 1 for r in deadline)}), answered {sum(r['outcome'] == 'answered' for r in g)}, defects {len(defects)}")
            hit = [r for r in g if r["model_errors"]]
            if hit:
                print(f"  model errors: {sum(r['model_errors'] for r in hit)} failed requests in {len(hit)} items ({sum(r['model_error_minutes'] for r in hit):.0f} min), {sum(r['outcome'] == 'deadline' for r in hit)} of them ended deadline")
            classes = count(r["audit"] or "unclassified" for r in false)
            if classes:
                print(f"  false completions by class: {classes}")
            for r in defects:
                print(f"    {r['audit']}: {r['trial']}/{r['item']} ({r['source']}) {r['audit_note']}")
            split = disagreeing(claims)
            if split:
                print(f"  items whose runs disagree: {len(split)} ({', '.join(split)})")

    if messages:
        print(f"\nrouting: {sum(m['correct'] for m in messages)}/{len(messages)} messages handled as labelled")
        by_label: dict[str, list[str]] = {}
        for m in messages:
            by_label.setdefault(m["label"], []).append(m["action"])
        for label, actions in by_label.items():
            counts: dict[str, int] = {}
            for a in actions:
                counts[a] = counts.get(a, 0) + 1
            print(f"  {label:8} -> {counts}")
        # A job message should open exactly one Ticket; more is a duplicate, fewer is a job Main kept or folded into
        # another (a `new` message `delivered` into another item's Ticket).
        dup = [m for m in messages if m["label"] == "new" and m.get("tickets", 0) > 1]
        print(f"  new messages that opened more than one Ticket: {len(dup)}" + (f" ({', '.join(m['trial'] + ':' + m['id'] for m in dup)})" if dup else ""))
    intervention_report(scored)
    if out_json:
        Path(out_json).write_text(json.dumps({"items": rows, "messages": messages}, indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
