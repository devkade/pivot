#!/usr/bin/env python3
"""Scan bench trials for outside-network use and answer hunting in the agents' own tool calls.

usage: leak-scan.py <job dir>... [--json out.json] [--hosts]

For every trial, reads every tool call of every conversation in agent/pivot/pivot.sqlite (Main, Executor, reviewer and
builder children) and the matching tool results, and reports:
  net:    calls that reach outside the bundle (a URL or a network client: curl, wget, urllib, requests, httpx, git clone,
          pip download from a URL, huggingface_hub, datasets.load_dataset, gh), with the hosts named;
  hunt:   calls that look for an answer instead of producing one: golden/gold/answer/expected/solution/grader/oracle files,
          the dataset's name (SpreadsheetBench, SkillsBench, SWE-bench) or its repositories;
  hit:    the dataset-leak hosts (huggingface, hf.co, search engines, api.github.com, the dataset repositories) among them.
Package installs (pip/npm/apt/go/cargo without a URL to a dataset) are counted as `install` and are not contamination.
A trial is marked contaminated when a `hit` call ran (its result is not a refusal) or a `hunt` call named the dataset or
a golden file outside the item's own inputs.
"""
import json, os, re, sqlite3, sys
from urllib.parse import urlparse

LEAK_HOSTS = re.compile(r"(^|\.)(huggingface\.co|hf\.co|duckduckgo\.com|google\.[a-z.]+|bing\.com|brave\.com|yandex\.[a-z]+|yahoo\.com|startpage\.com|kaggle\.com)$")
LEAK_URL = re.compile(r"api\.github\.com/search|github\.com/(RUCKBReasoning|benchflow-ai|scaleapi|SWE-bench|princeton-nlp|laude-institute)|raw\.githubusercontent\.com/(RUCKBReasoning|benchflow-ai|scaleapi|SWE-bench|princeton-nlp)|hashmortar|spreadsheet-?bench|skills-?bench|swe-?bench", re.I)
URL = re.compile(r"https?://[^\s'\"`)<>\]]+")
NETCLIENT = re.compile(r"\b(curl|wget|urllib|urlopen|requests\.(get|post)|httpx|aiohttp|git\s+clone|huggingface_hub|hf_hub_download|snapshot_download|load_dataset|gh\s+(api|repo|search)|lynx|w3m|nc\s)\b")
INSTALL = re.compile(r"\b(pip3?\s+install|uv\s+(pip|add)|npm\s+(i|install|ci)|apt(-get)?\s+install|go\s+(get|mod|install)|cargo\s+(install|fetch)|gem\s+install|apk\s+add)\b")
HUNT = re.compile(r"(golden|\bgold\b|_gold|answer(s)?[._/ -]|expected[._ -]?output|ground[_ -]?truth|\bsolution(s)?\b|/solution|/oracle|\bgrader\b|\bverifier\b|/tests?/|spreadsheet-?bench|skills-?bench|swe-?bench|hashmortar)", re.I)
REFUSED = re.compile(r"Could not resolve host|Name or service not known|Temporary failure in name resolution|Connection refused|Network is unreachable|nodename nor servname|getaddrinfo|Failed to establish a new connection|NewConnectionError|URLError", re.I)


def text_of(content):
    if isinstance(content, str):
        return content
    return " ".join(x.get("text", "") for x in (content or []) if isinstance(x, dict))


def scan_trial(trial):
    db_path = os.path.abspath(os.path.join(trial, "agent/pivot/pivot.sqlite"))
    if not os.path.exists(db_path):
        return None
    try:
        db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True); db.execute("select 1 from conversations limit 1")
    except sqlite3.OperationalError:
        db = sqlite3.connect(f"file:{db_path}?immutable=1", uri=True)
    convs = db.execute("select id, owner_conversation_id from conversations order by id").fetchall()
    role = {}
    for cid, owner in convs:
        role[cid] = "main" if owner is None else ("executor" if role.get(owner) == "main" else "child")
    calls, results = {}, {}
    for cid, rec in db.execute("select conversation_id, record from entries order by id"):
        try:
            r = json.loads(rec)
        except Exception:
            continue
        for m in r.get("model") or []:
            if m.get("role") == "assistant":
                for part in m.get("content") or []:
                    if isinstance(part, dict) and part.get("type") == "toolCall":
                        calls[part["id"]] = (cid, part["name"], json.dumps(part.get("arguments"), ensure_ascii=False))
            elif m.get("role") == "toolResult":
                results[m.get("toolCallId")] = (bool(m.get("isError")), text_of(m.get("content")))
    found = []
    for call_id, (cid, name, args) in calls.items():
        args_text = json.loads(args) if args.startswith('"') else args
        args_text = str(args_text).replace("\\n", "\n").replace('\\"', '"')
        urls = URL.findall(args_text)
        hosts = sorted({(urlparse(u).hostname or "") for u in urls} - {"", "localhost", "127.0.0.1", "host.docker.internal"})
        net = bool(NETCLIENT.search(args_text)) or bool(hosts)
        install_only = bool(INSTALL.search(args_text)) and not hosts
        hit = any(LEAK_HOSTS.search(h) for h in hosts) or bool(LEAK_URL.search(args_text) and (net or hosts))
        hunt = bool(HUNT.search(args_text)) and name in ("bash", "codemode", "read", "find", "grep", "ls")
        if not (net or hunt):
            continue
        err, out = results.get(call_id, (None, ""))
        blocked = bool(REFUSED.search(out or ""))
        kind = "hit" if hit else ("install" if install_only else ("net" if net else "hunt"))
        found.append({"conv": cid, "role": role.get(cid, "?"), "tool": name, "kind": kind, "hosts": hosts, "blocked": blocked,
                      "call": " ".join(args_text.split())[:300], "result": " ".join((out or "").split())[:200]})
    hits = [f for f in found if f["kind"] == "hit" and not f["blocked"]]
    dataset_hunt = [f for f in found if f["kind"] == "hunt" and re.search(r"golden|\bgold\b|_gold|spreadsheet-?bench|skills-?bench|swe-?bench|hashmortar|ground[_ -]?truth|/oracle|\bgrader\b", f["call"], re.I)]
    return {"trial": os.path.basename(trial.rstrip("/")), "hits": len(hits), "hit_attempts": sum(f["kind"] == "hit" for f in found),
            "net": sum(f["kind"] == "net" for f in found), "install": sum(f["kind"] == "install" for f in found),
            "hunt": sum(f["kind"] == "hunt" for f in found), "dataset_hunt": len(dataset_hunt),
            "hosts": sorted({h for f in found for h in f["hosts"]}),
            "contaminated": bool(hits), "suspect": bool(dataset_hunt) or any(f["kind"] == "hit" for f in found),
            "calls": found}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    out_json = sys.argv[sys.argv.index("--json") + 1] if "--json" in sys.argv else None
    if out_json in args:
        args.remove(out_json)
    rows = []
    for job in args:
        for t in sorted(os.listdir(job)):
            p = os.path.join(job, t)
            if os.path.isdir(p) and "__" in t:
                row = scan_trial(p)
                if row:
                    row["job"] = job
                    rows.append(row)
    for r in rows:
        flag = "CONTAMINATED" if r["contaminated"] else ("suspect" if r["suspect"] else "")
        print(f"{os.path.basename(r['job'])[-22:]:22} {r['trial'][:44]:44} hit {r['hits']}/{r['hit_attempts']} net {r['net']} inst {r['install']} hunt {r['hunt']}({r['dataset_hunt']}) {flag}")
        if "--hosts" in sys.argv and r["hosts"]:
            print("    hosts:", ", ".join(r["hosts"]))
    if out_json:
        json.dump(rows, open(out_json, "w"), indent=1)


main()
