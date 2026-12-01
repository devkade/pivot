"""Deterministic CLI test adapter; these outputs are not reviewer evidence."""

import json
import sys

request = json.load(sys.stdin)
wording = request["messages"][1]["content"]
evidence = request["messages"][2]["content"]
if "usual format" in wording:
    verdict = "abstain"
elif "<count> element" in wording and "<count>1</count>" not in evidence:
    verdict = "fail"
else:
    verdict = "pass"
print(json.dumps({"content": verdict, "input_tokens": 100, "output_tokens": 1}))
