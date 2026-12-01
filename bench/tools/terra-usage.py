#!/usr/bin/env python3
"""Sum the proxy's own token accounting for one model since a start time (epoch ms or ISO date).

usage: terra-usage.py --since START [--model MODEL] [--usage FILE]
BENCH_PROXY_USAGE overrides the default usage file (~/.opencodex/usage.jsonl).

Reads opencodex usage.jsonl (one row per request) and prints requests, errors (non-200), and token totals, plus any
quota/billing-looking error rows so a run can be stopped on them.
"""
import argparse
import json
import os
from datetime import datetime
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", required=True)
    ap.add_argument("--model", default="openai-apikey/gpt-6.1-terra")
    ap.add_argument("--usage", default=os.environ.get("BENCH_PROXY_USAGE", str(Path.home() / ".opencodex" / "usage.jsonl")))
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    since = int(a.since) if a.since.isdigit() else int(datetime.fromisoformat(a.since).timestamp() * 1000)
    totals = {"requests": 0, "errors": 0, "input": 0, "cached_input": 0, "output": 0, "total": 0}
    billing = []
    with open(a.usage, encoding="utf-8") as f:
        for line in f:
            if a.model not in line:
                continue
            row = json.loads(line)
            if row.get("timestamp", 0) < since or a.model not in (row.get("model"), row.get("requestedModel")):
                continue
            totals["requests"] += 1
            if row.get("status") != 200:
                totals["errors"] += 1
                text = json.dumps({k: row.get(k) for k in ("status", "error", "errorCode", "errorMessage", "attempts")}).lower()
                if any(word in text for word in ("quota", "billing", "insufficient", "credit", "payment", "429")):
                    billing.append({"timestamp": row.get("timestamp"), "status": row.get("status"), "requestId": row.get("requestId")})
            usage = row.get("usage") or {}
            totals["input"] += usage.get("inputTokens") or 0
            totals["cached_input"] += usage.get("cachedInputTokens") or 0
            totals["output"] += usage.get("outputTokens") or 0
            totals["total"] += row.get("totalTokens") or usage.get("totalTokens") or 0
    totals["billing_like_errors"] = billing
    if a.json:
        print(json.dumps(totals))
    else:
        print(f"{a.model} since {a.since}: {totals['requests']} requests, {totals['errors']} errors, "
              f"total {totals['total'] / 1e6:.2f} M (input {totals['input'] / 1e6:.2f} M, cached {totals['cached_input'] / 1e6:.2f} M, "
              f"output {totals['output'] / 1e6:.2f} M); billing-like errors: {len(billing)}")


if __name__ == "__main__":
    main()
