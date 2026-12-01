#!/usr/bin/env python3
"""Grade saved workspace snapshots and compare observed review prefixes."""
import argparse
import json
import re
import sqlite3
import subprocess
import uuid
from pathlib import Path

VERDICTS = {"pass", "fail", "no_verdict", "refused"}


def read_attempts(root):
    attempts = []
    for path in root.glob("*.json"):
        if not re.fullmatch(r"[0-9]+", path.stem):
            continue
        row = json.loads(path.read_text())
        if (row["id"] != path.stem or row["verdict"] not in VERDICTS
                or type(row["startMs"]) is not int or not isinstance(row["text"], str)
                or (row["endMs"] is None and row["verdict"] != "no_verdict")
                or (row["endMs"] is not None and (type(row["endMs"]) is not int or row["endMs"] < row["startMs"]))):
            raise ValueError(f"invalid capture record: {path}")
        attempts.append(row)
    return sorted(attempts, key=lambda row: (row["startMs"], int(row["id"])))


def grade_snapshots(root, attempts, grade, terminal=False):
    keys = [f"{row['id']}-{side}" for row in attempts for side in ("before", "after")]
    if terminal:
        keys.append("terminal")
    scores, errors = {}, {}
    for key in keys:
        path = root / f"{key}.tar"
        if not path.is_file():
            errors[key] = "missing snapshot"
            continue
        try:
            reward = grade(path)
            if type(reward) is not int or reward not in (0, 1):
                raise ValueError("expected a binary reward")
            scores[key] = reward
        except (ValueError, OSError, subprocess.SubprocessError) as error:
            errors[key] = str(error)
    return scores, errors


def outcome(before, after):
    if before is None or after is None:
        return "unmeasured"
    return {(0, 1): "gain", (1, 0): "harm"}.get((before, after), "unchanged")


def gap_kind(attempt):
    if attempt["verdict"] == "fail":
        return "defect"
    if attempt["verdict"] != "pass":
        return "infrastructure" if attempt["verdict"] == "no_verdict" else "refused"
    return "advisory" if "\n\nNotes (advisory, not blocking):\n" in attempt["text"] else "after_pass"


def analyze(attempts, scores, usage, terminal=False):
    prefixes, pairs = [], []
    if not attempts:
        return {"prefixes": prefixes, "pairs": pairs, "infrastructureAttempts": 0, "refusedAttempts": 0}
    start = attempts[0]["startMs"]
    prefixes.append({"cap": 0, "reward": scores.get(f"{attempts[0]['id']}-before"), "falseBlock": None,
                     "extraMs": 0, "extraTokens": 0 if usage is not None else None})
    for index, attempt in enumerate(attempts):
        key, verdict, end = attempt["id"], attempt["verdict"], attempt["endMs"]
        before, after = f"{key}-before", f"{key}-after"
        if verdict in {"pass", "fail"}:
            reward = scores.get(after)
            prefixes.append({"cap": len(prefixes), "reward": reward,
                             "falseBlock": None if reward is None else verdict == "fail" and reward == 1,
                             "extraMs": end - start,
                             "extraTokens": None if usage is None else sum(tokens for ms, tokens in usage if start < ms <= end)})
        pairs.append(pair("inside_review", len(prefixes) - 1, attempt, before, after, scores))
        next_key = f"{attempts[index + 1]['id']}-before" if index + 1 < len(attempts) else "terminal" if terminal else None
        if next_key is not None:
            pairs.append(pair(gap_kind(attempt), len(prefixes) - 1, attempt, after, next_key, scores))
    return {"prefixes": prefixes, "pairs": pairs,
            "infrastructureAttempts": sum(row["verdict"] == "no_verdict" for row in attempts),
            "refusedAttempts": sum(row["verdict"] == "refused" for row in attempts)}


def pair(kind, round_number, attempt, before, after, scores):
    return {"kind": kind, "round": round_number, "trigger": attempt["text"], "attempt": attempt["id"],
            "before": before, "after": after, "outcome": outcome(scores.get(before), scores.get(after))}


def summarize(trajectories, caps):
    summary = {}
    for cap in caps:
        reached = [row["prefixes"] for row in trajectories if len(row["prefixes"]) > cap]
        prefixes = [row[cap] for row in reached]
        comparisons = [outcome(row[cap - 1]["reward"], row[cap]["reward"]) for row in reached] if cap else []
        known_tokens = [row["extraTokens"] for row in prefixes if row["extraTokens"] is not None]
        extra_ms = [row[cap]["extraMs"] - row[cap - 1]["extraMs"] for row in reached] if cap else []
        extra_tokens = [row[cap]["extraTokens"] - row[cap - 1]["extraTokens"] for row in reached
                        if row[cap]["extraTokens"] is not None and row[cap - 1]["extraTokens"] is not None] if cap else []
        summary[cap] = {"reached": len(reached), "scored": sum(row["reward"] is not None for row in prefixes),
                        "paired": len(comparisons) - comparisons.count("unmeasured"),
                        "gains": comparisons.count("gain"), "harms": comparisons.count("harm"),
                        "falseBlocks": sum(row["falseBlock"] is True for row in prefixes),
                        "extraMs": sum(row["extraMs"] for row in prefixes),
                        "extraTokens": sum(known_tokens) if known_tokens else None, "tokenCoverage": len(known_tokens)}
        summary[cap].update({"roundMs": sum(extra_ms) if extra_ms else None,
                             "roundTokens": sum(extra_tokens) if extra_tokens else None})
    return summary


def token_usage(path, conversation_id):
    if not path.is_file() or conversation_id is None:
        return None
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        rows = db.execute("""
            WITH RECURSIVE family(id) AS (
                SELECT id FROM conversations WHERE id = ?
                UNION
                SELECT c.id FROM conversations c JOIN family f ON c.owner_conversation_id = f.id
            )
            SELECT record FROM entries JOIN family ON entries.conversation_id = family.id
            WHERE json_extract(record, '$.kind') = 'pi.assistant'
        """, (conversation_id,)).fetchall()
    usage = []
    for (raw,) in rows:
        message = json.loads(raw)["model"][0]
        amounts = [message.get("usage", {}).get(key) for key in ("input", "output", "cacheRead", "cacheWrite")]
        if not isinstance(message.get("timestamp"), int) or any(type(value) is not int for value in amounts):
            return None
        usage.append((message["timestamp"], sum(amounts)))
    return usage or None


def docker_grade(bundle, archive):
    # A new project per snapshot keeps initialized verifier volumes, previous rewards and test writes from mixing.
    command = ["docker", "compose", "--project-name", f"bench-review-{uuid.uuid4().hex}",
               "--file", str(bundle / "tests" / "docker-compose.yaml"),
               "--file", str(bundle / "tests" / "review-replay.compose.yaml")]
    script = ("find /work/item-1 -mindepth 1 -delete && tar -xf /bench-snapshot.tar -C /work/item-1 && bash /tests/test.sh >&2 "
              "&& test ! -s /logs/verifier/verifier-errors.txt && cat /logs/verifier/reward.json")
    try:
        run = subprocess.run(command + ["run", "--build", "--rm", "-T", "--volume",
                                       f"{archive.resolve()}:/bench-snapshot.tar:ro", "main", "bash", "-ec", script],
                             capture_output=True, text=True, timeout=2400)
    finally:
        cleanup = subprocess.run(command + ["down", "--volumes"], capture_output=True, text=True, timeout=120)
        if cleanup.returncode:
            raise ValueError(f"verifier cleanup failed: {cleanup.stderr.strip()}")
    if run.returncode:
        raise ValueError(f"verifier exited {run.returncode}: {run.stderr.strip()[-2000:]}")
    try:
        return json.loads(run.stdout)["item-1"]
    except (ValueError, KeyError, TypeError) as error:
        raise ValueError("verifier did not report a usable item-1 reward") from error


def report(result):
    lines = ["# Review-round replay", "", "Observed prefixes only; not a prediction under a different live cap.", "",
             "| Cap | Reached | Scored | Paired vs prior | Gains | Harms | False blocks | Prefix ms | Prefix tokens (coverage) | Added ms | Added tokens |",
             "|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for cap, r in result["caps"].items():
        tokens = "unmeasured" if r["extraTokens"] is None else r["extraTokens"]
        lines.append(f"| {cap} | {r['reached']} | {r['scored']} | {r['paired']} | {r['gains']} | {r['harms']} | "
                     f"{r['falseBlocks']} | {r['extraMs']} | {tokens} ({r['tokenCoverage']}/{r['reached']}) | "
                     f"{r['roundMs'] if r['roundMs'] is not None else '—'} | {r['roundTokens'] if r['roundTokens'] is not None else '—'} |")
    lines += ["", "## Paired transitions", "", "The JSON gives the triggering review text and snapshot IDs for each pair.", "",
              "| Round | Interval | Gains | Harms | Unchanged verdict | Unmeasured |", "|---:|---|---:|---:|---:|---:|"]
    pairs = [pair for trial in result["trials"] for pair in trial["pairs"]]
    for number, kind in sorted({(pair["round"], pair["kind"]) for pair in pairs}):
        counts = [pair["outcome"] for pair in pairs if (pair["round"], pair["kind"]) == (number, kind)]
        lines.append(f"| {number} | {kind} | " + " | ".join(str(counts.count(key)) for key in ("gain", "harm", "unchanged", "unmeasured")) + " |")
    for trial in result["trials"]:
        lines += ["", f"- `{trial['id']}`: {trial['infrastructureAttempts']} no-verdict/tool failures, "
                  f"{trial['refusedAttempts']} cap refusals, {len(trial['gradingErrors'])} missing or ungraded snapshots."]
        if trial.get("error"):
            lines.append(f"  Capture/measurement gap: {trial['error']}")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pair", action="append", nargs=2, required=True, type=Path, metavar=("TRIAL", "BUNDLE"))
    parser.add_argument("--caps", nargs="+", type=int, default=[0, 1, 2, 3])
    parser.add_argument("--json", type=Path, required=True)
    parser.add_argument("--markdown", type=Path, required=True)
    args = parser.parse_args()
    if min(args.caps) < 0:
        parser.error("caps must be nonnegative")
    trials = []
    for trial, bundle in args.pair:
        root = trial / "agent" / "pivot" / "review-rounds"
        if not (bundle / "environment" / "review-round-snapshots").is_file():
            parser.error(f"not an opt-in snapshot bundle: {bundle}")
        attempts = read_attempts(root)
        terminal = True  # A failed terminal capture must show as missing, even if no file was published.
        ids = {row.get("conversationId") for row in attempts}
        if len(ids) > 1:
            trials.append({"id": trial.name, **analyze([], {}, None), "gradingErrors": {}, "error": "multiple review conversations"})
            continue
        scores, errors = grade_snapshots(root, attempts, lambda snapshot: docker_grade(bundle.resolve(), snapshot), terminal)
        try:
            usage = token_usage(root.parent / "pivot.sqlite", next(iter(ids), None))
            usage_error = {} if usage is not None else {"error": "token usage unavailable" if attempts else "no captured review attempts"}
        except (sqlite3.Error, ValueError, KeyError, IndexError, TypeError) as error:
            usage, usage_error = None, {"error": f"token usage: {error}"}
        trials.append({"id": trial.name, **analyze(attempts, scores, usage, terminal), "attempts": attempts,
                       "scores": scores, "gradingErrors": errors, **usage_error})
    result = {"caps": summarize(trials, sorted(set(args.caps))), "trials": trials}
    args.json.write_text(json.dumps(result, indent=2) + "\n")
    args.markdown.write_text(report(result))


if __name__ == "__main__":
    main()
