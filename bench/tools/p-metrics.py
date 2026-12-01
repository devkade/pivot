#!/usr/bin/env python3
"""Mechanism counts for the P arm ([How P is measured], improve-125 READY), per trial and in total, from each trial's
pivot.sqlite (tool-call arguments and the harness's own tool results; no item output is printed).

usage: p-metrics.py <job dir> [<job dir> ...] [--briefs out.md]

Per trial:
- skill_read: the Executor (a pivot.ticket's conversation) or Main read a SKILL.md (a tool call whose arguments name it);
- model_error_failed: a Ticket report `failed` whose text names model_error (runSelfCheck's continue limit);
- main_stall: Main's last assistant message ended in a provider error and nothing followed it;
- bash_timeouts: bash results that start with "Timed out after" (the Executor's 10-minute default / 60-minute cap);
- answered: Main ended without a Ticket; readonly_refusals: Main's bash/write/edit refused by the read-only guard.
--briefs writes, for the items mechanism (1) names (pptx, llm-cache, manufacturing), the person's message and Main's
create_ticket brief side by side, for reading whether the original text offset a distorted brief.
"""
import json
import sqlite3
import sys
from pathlib import Path

REFUSAL = "Refused: Main only inspects."
TIMEOUT = "Timed out after "
BRIEF_ITEMS = ("pptx-reference", "llm-prefix-cache", "manufacturing-fjsp")
SKILL_ITEMS = ("sec-financial", "manufacturing-fjsp", "azure-bgp", "jax-computing")


def text_of(content) -> str:
    if isinstance(content, str):
        return content
    return "\n".join(p.get("text", "") for p in content or [] if isinstance(p, dict) and p.get("type") == "text")


def trial_metrics(trial: Path) -> dict | None:
    db = trial / "agent" / "pivot" / "pivot.sqlite"
    if not db.exists():
        return None
    con = sqlite3.connect(f"file:{db}?immutable=1", uri=True)
    tasks = {i: json.loads(r) for i, r in con.execute("select id, record from tasks")}
    owner = {c: t for c, _, t in con.execute("select id, owner_conversation_id, owner_task_id from conversations")}
    executors = {c for c, t in owner.items() if (tasks.get(t) or {}).get("kind") == "pivot.ticket"}
    m = {"trial": trial.name, "skill_read": False, "model_error_failed": 0, "main_stall": False, "bash_timeouts": 0,
         "answered": True, "readonly_refusals": 0, "tickets": 0, "person": "", "brief": ""}
    main_last_error = False
    for conv, raw in con.execute("select conversation_id, record from entries order by rowid"):
        entry = json.loads(raw)
        if conv == 1 and entry.get("kind") == "pivot.trigger" and not m["person"]:
            m["person"] = text_of((entry.get("model") or [{}])[0].get("content"))[:4000]
        data = entry.get("data") or {}
        if entry.get("kind") == "pivot.report" and data.get("state") == "failed" and "model_error" in str(data.get("text")):
            m["model_error_failed"] += 1
        for msg in entry.get("model") or []:
            if not isinstance(msg, dict):
                continue
            if msg.get("role") == "assistant":
                if conv == 1:
                    main_last_error = msg.get("stopReason") == "error"
                for part in msg.get("content") or []:
                    if not (isinstance(part, dict) and part.get("type") == "toolCall"):
                        continue
                    args = json.dumps(part.get("arguments") or {})
                    if "SKILL.md" in args and (conv in executors or conv == 1):
                        m["skill_read"] = True
                    if part.get("name") == "create_ticket":
                        m["answered"] = False
                        m["tickets"] += 1
                        m["brief"] = m["brief"] or str((part.get("arguments") or {}).get("brief", ""))[:4000]
                    if part.get("name") == "report" and (part.get("arguments") or {}).get("state") == "failed" and "model_error" in args:
                        m["model_error_failed"] += 1
            elif msg.get("role") == "toolResult":
                t = text_of(msg.get("content"))
                if msg.get("toolName") == "bash" and TIMEOUT in t:
                    m["bash_timeouts"] += 1
                if t.startswith(REFUSAL):
                    m["readonly_refusals"] += 1
    m["main_stall"] = main_last_error
    con.close()
    return m


def main(argv: list[str]) -> None:
    briefs = None
    if "--briefs" in argv:
        i = argv.index("--briefs")
        briefs = argv[i + 1]
        argv = argv[:i] + argv[i + 2:]
    rows = []
    for job in map(Path, argv):
        for trial in sorted(p for p in job.iterdir() if p.is_dir() and "__" in p.name):
            m = trial_metrics(trial)
            if m is not None:
                rows.append(m)
    print("| trial | tickets | answered | SKILL.md read | model_error failed | Main stall | bash timeouts | read-only refusals |")
    print("|---|---|---|---|---|---|---|---|")
    for m in rows:
        print(f"| {m['trial']} | {m['tickets']} | {'yes' if m['answered'] else ''} | {'yes' if m['skill_read'] else ''} | {m['model_error_failed']} | {'yes' if m['main_stall'] else ''} | {m['bash_timeouts']} | {m['readonly_refusals']} |")
    skill = [m for m in rows if any(s in m["trial"] for s in SKILL_ITEMS)]
    print(f"\nSkillsBench items with a SKILL.md read (sec, fjsp, azure, jax): {sum(m['skill_read'] for m in skill)} of {len(skill)}")
    print(f"Tickets failed on model_error: {sum(m['model_error_failed'] > 0 for m in rows)}; Main stalls: {sum(m['main_stall'] for m in rows)}; "
          f"bash timeouts: {sum(m['bash_timeouts'] for m in rows)} in {sum(m['bash_timeouts'] > 0 for m in rows)} trials; "
          f"answered without a Ticket: {sum(m['answered'] for m in rows)}; read-only refusals: {sum(m['readonly_refusals'] for m in rows)}")
    if briefs:
        with open(briefs, "w") as f:
            for m in rows:
                if any(s in m["trial"] for s in BRIEF_ITEMS):
                    f.write(f"## {m['trial']}\n\n### person\n\n```\n{m['person']}\n```\n\n### Main's brief\n\n```\n{m['brief']}\n```\n\n")


if __name__ == "__main__":
    main(sys.argv[1:])
