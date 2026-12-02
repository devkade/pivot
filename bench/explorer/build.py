#!/usr/bin/env python3
"""Pivot 벤치 트라이얼 탐색기: 정적 사이트 생성기.

usage: python3 bench/explorer/build.py <bench dir> [--out DIR] [--repo DIR] [--defects-url URL]
       python3 -m http.server 8768 --directory <out>

<bench dir> holds jobs/, bundles/, results/, lists/ and runs.jsonl (~/.pivot-dev/bench on the bench host). The site
goes to --out (default <bench dir>/results/explorer); --repo is the Pivot checkout read with git show (default: the
checkout this file is in); --defects-url links the page that explains the defective items, when one is served.

읽기만 한다: jobs/, bundles/, results/, lists/, runs.jsonl, 그리고 Pivot 저장소(git show).
SQLite는 immutable=1로 연다(-shm/-wal을 건드리지 않음). git은 --no-optional-locks로만 읽는다.
쓰는 곳은 --out 폴더의 index.html, method.html, reviewer.html, reviewer-task.html, why-fail.html, items/, t/, src/, assets/, data/, full/ 뿐이다.
"""
import argparse
import collections
import difflib
import hashlib
import html
import json
import re
import shutil
import sqlite3
import statistics
import subprocess
import sys
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timezone, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from replay import evaluation
from replay.review_evidence import is_note

EVALUATION = None  # Loaded by configure() before reading trials.
# Set from the command line in main().
BENCH = JOBS = RES = OUT = REPO = Path()
DEFECTS_URL = None
RUBRIC_COVERAGE = None
KST = timezone(timedelta(hours=9))

# ---------------------------------------------------------------- arms and trial selection
# Each arm: the jobs in order; a later job's trial replaces an earlier one of the same item (infra reruns), except a
# trial with no outcome never replaces one that has. Sources: results/fixed-env-baseline-and-terra.md "What ran",
# results/fixenv-p.md, results/fixenv-t.md, results/dev-v1-dag-forced.md "Results" (R/D/U sources), dev-v1-ultimate.md.
FIX_R = ["2026-11-26__03-57-28__fixenv-r", "2026-11-26__07-44-40__fixenv-r-rerun", "2026-11-26__12-37-15__fixenv-r-rerun2"]
FIX_RT = ["2026-11-26__09-13-07__fixenv-rterra", "2026-11-26__12-35-23__fixenv-rterra-cont", "2026-11-26__mb__fixenv-rterra-cont"]
NB = ["2026-11-25__02-09-12__dev-v1-nb", "2026-11-25__20-45-07__dev-v1-swecut", "2026-11-25__22-02-23__dev-v1-swecut-held",
      "2026-11-26__00-53-30__dev-v1-swecut-tutanota", "2026-11-26__00-56-13__dev-v1-swecut-navidrome-r"]
U_JOBS = ["2026-11-25__19-58-07__dev-v1-ultimate", "2026-11-25__20-45-07__dev-v1-swecut", "2026-11-25__22-02-23__dev-v1-swecut-held",
          "2026-11-26__00-53-30__dev-v1-swecut-tutanota"]
ENVS = {
    "fix": ("고정 환경 (2026-11-26, dev-v1-small-v2/v3)", "환경 수정(env-fix) 후. 스킬 전달, jax 정답 제거(T/P는 v3라 jax 정답이 이미지에 있음), SB2 문장 제거, 하네스 파일 제거."),
    "old": ("이전 환경 (2026-11-25, dev-v1)", "환경 수정 전. SWE는 히스토리 컷 이미지로 재측정. 스킬이 제대로 전달되지 않았고 jax 정답 폴더가 에이전트 이미지에 있었음."),
}
ARMS = [
    # key, env, label, suffix, jobs, doc
    ("T", "fix", "T", "t", ["2026-11-26__18-06-20__fixenv-t"], "fixenv-t"),
    ("P", "fix", "P", "p", ["2026-11-26__15-06-27__fixenv-p"], "fixenv-p"),
    ("R", "fix", "R", "r", FIX_R, "fixed-env-baseline-and-terra"),
    ("RT", "fix", "R-terra", "rterra", FIX_RT, "fixed-env-baseline-and-terra"),
    ("R0", "old", "R", "r", NB, "dev-v1-nobudget"),
    ("D", "old", "D", "d", NB, "dev-v1-nobudget"),
    ("DF", "old", "DF (D-forced)", "df", ["2026-11-25__23-07-38__dev-v1-dforced"], "dev-v1-dag-forced"),
    ("U", "old", "U", "u", U_JOBS, "dev-v1-ultimate"),
]
ARM_DESC = {
    "T": "P + 결정적 체크 게이트(@pivot/agent-checks, devkade/pivot#12) + pstack-tdd 먼저 읽기 + principle-* 스킬 21개. 리뷰어 없음. 커밋 8b12c6b, 목록 v3.",
    "P": "improve-125: 리뷰어 없음, Executor가 사람 원문을 브리프 옆에 봄, 스킬 전달, 명령 시간제한 10/60분, Main bash 읽기 전용. 커밋 f9be938, 목록 v3.",
    "R": "옛 리뷰 게이트(리뷰어 deepseek). Pivot rerun-0bb6daf, 이미지 …bench-5ff3837. 목록 v2.",
    "RT": "R과 같고 리뷰어만 gpt-6.1-terra. 목록 v2.",
    "R0": "리뷰어 게이트(feat/agent-roles), 예산 없음. Pivot rerun-0bb6daf. 환경 수정 전.",
    "D": "R0 + DAG 도구(graph, delegate, builder) 제공. 쓰라는 강제는 없음.",
    "DF": "D + DAG 필수 게이트(@pivot-bench/dag-required): 2개 이상 노드 계획과 끝까지 답한 위임 1회 없이는 ready 거절.",
    "U": "Ultimate: 단일 에이전트 하네스, 같은 모델(combo/deepseek-v4.1-flash, medium). Main/Ticket/리뷰어 없음. ready 대신 마지막 답의 '완료 주장'을 블라인드 규칙으로 분류.",
}
INFRA = {  # trial dir name -> why it is left out (shown, not counted)
    "16-swe-pro-v2-vuls-514eb714--df__UU883NH": "인프라 실패(provider 504), 재실행으로 대체 (dev-v1-dag-forced.md)",
    "18-swe-pro-v2-navidrome-8a56584a__ZTUTj9r": "인프라 실패(provider 504), 재실행으로 대체 (dev-v1-dag-forced.md)",
}
INVALID = {
    "10-swe-pro-v2-tutanota-dac77208__So3HNcv": "무효: 하네스 노출(Main이 벤치 소스와 실행 기록을 읽음). harness-exposure-audit.md 74행, dev-v1-ultimate.md에서 제외. "
                                                "dev-v1-dag-forced.md (a) 표는 이 트라이얼을 포함함(measurement-audit 1번).",
}
INTERVENED = {
    "20-sb-jax-computing-basics--rter__dwNzJiK": "리뷰 루프(terra 리뷰어 48회 실패)로 14:29에 중단, 소유자 판단으로 실패 처리. 데이터베이스가 저장되지 않음 (fixenv-rterra-jax-stopped.md).",
}
DEFECT_ANCHOR = {"sb-sec-financial-report": "sec", "sb-manufacturing-fjsp-optimization": "man"}
SRC_DOCS = ["fixenv-t", "fixenv-p", "fixed-env-baseline-and-terra", "dev-v1-dag-forced", "dev-v1-ultimate", "dev-v1-nobudget",
            "item-validity-20261126", "measurement-audit-20261126", "answer-search-audit", "harness-exposure-audit", "env-fix-20261126",
            "env-audit-20261126", "fixenv-r.exposure", "fixenv-rterra.exposure", "fixenv-rterra-jax-stopped", "fixenv-r.infra",
            "why-fail-fixenv-20261126", "why-fail-fixenv-all-arms-20261128", "defect-recheck-20261126"]
SRC_GIT = [  # (page name, ref, path, show as code even when .md)
    ("bench-README", "origin/experiment/bench-t", "bench/README.md", False),
    ("agent-checks-index", "origin/experiment/bench-t", "extensions/agent-checks/src/index.ts", False),
    ("agent-checks-checks", "origin/experiment/bench-t", "extensions/agent-checks/src/checks.ts", False),
    ("dag-required-index", "origin/experiment/bench-dag-forced", "bench/dag-required/index.ts", False),
    ("make_bundle", "origin/experiment/bench-t", "bench/bundle/make_bundle.py", False),
    # the reviewer as it ran in every reviewer arm (Pivot 0bb6daf, see REVIEWER_REF)
    ("reviewer-md", "0bb6daf", "extensions/agent-subagent/prompts/reviewer.md", True),
    ("review-ts", "0bb6daf", "extensions/agent-subagent/src/review.ts", False),
    ("requests-ts", "0bb6daf", "extensions/agent-subagent/src/requests.ts", False),
    ("change-ts", "0bb6daf", "extensions/agent-subagent/src/change.ts", False),
    ("finding-ts", "0bb6daf", "extensions/agent-subagent/src/finding.ts", False),
    ("ledger-ts", "0bb6daf", "extensions/agent-subagent/src/ledger.ts", False),
    ("gate-ts", "0bb6daf", "extensions/agent-subagent/src/gate.ts", False),
    ("subagent-index-ts", "0bb6daf", "extensions/agent-subagent/src/index.ts", False),
    ("builder-md", "0bb6daf", "bench/harbor/agents/builder.md", True),
    ("builder-review-design", "origin/experiment/bench-rerun-nobudget", ".scratch/agent-manager-lessons/builder-review-design.md", False),
    ("dag-review-bench", "origin/experiment/bench-rerun-nobudget", ".scratch/agent-manager-lessons/dag-review-bench.md", False),
]

# ---------------------------------------------------------------- small helpers
REDACTED = [0]
SECRET_RES = [
    re.compile(r"sk-[A-Za-z0-9_\-]{16,}"),
    re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}"),
    re.compile(r"github_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"xox[abposr]-[A-Za-z0-9-]{10,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),
    re.compile(r"[MN][A-Za-z\d]{23,25}\.[\w-]{6}\.[\w-]{27,}"),
    re.compile(r"(?i)(?P<keep>bearer\s+)[A-Za-z0-9._\-]{20,}"),
    re.compile(r"(?i)(?P<keep>(?:api[_-]?key|apikey|secret|password|authorization|access[_-]?token|auth[_-]?token)\"?\s*[:=]\s*\"?)(?=[A-Za-z._\-+/]*\d)(?=[0-9._\-+/]*[A-Za-z])[A-Za-z0-9._\-+/]{16,}"),
]


def _redact_sub(m):
    REDACTED[0] += 1
    return (m.groupdict().get("keep") or "") + "[REDACTED]"


def redact(s: str) -> str:
    for rx in SECRET_RES:
        s = rx.sub(_redact_sub, s)
    return s


def e(s) -> str:
    return html.escape(redact(str(s)), quote=True)


def jload(p: Path, default=None):
    try:
        return json.loads(p.read_text())
    except Exception:
        return default


def rel_rewards(p: Path) -> dict:
    if not p.exists():
        return {}
    t = p.read_text()
    try:
        return json.loads(t)
    except json.JSONDecodeError:
        return {k: float(v) for k, v in re.findall(r'"([^"]+)":\s*(-?[0-9]*\.?[0-9]+)', t)}


def text_of(content) -> str:
    if isinstance(content, str):
        return content
    return "\n".join(p.get("text", "") for p in content or [] if isinstance(p, dict) and p.get("type") == "text")


def ts_kst(ms) -> str:
    if not ms:
        return "-"
    return datetime.fromtimestamp(ms / 1000, KST).strftime("%m-%d %H:%M:%S")


def rel(ms, t0) -> str:
    if ms is None or t0 is None:
        return "-"
    s = int((ms - t0) / 1000)
    sign = "-" if s < 0 else "+"
    s = abs(s)
    return f"{sign}{s // 3600}:{s // 60 % 60:02d}:{s % 60:02d}" if s >= 3600 else f"{sign}{s // 60}:{s % 60:02d}"


def mins(ms) -> str:
    return "-" if ms is None else f"{ms / 60000:.0f}"


def mtok(n) -> str:
    return "-" if n is None else f"{n / 1e6:.2f}"


def iso_ms(s):
    if not s:
        return None
    try:
        return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)
    except ValueError:
        return None


def git(*args, cwd=None) -> str:
    r = subprocess.run(["git", "--no-optional-locks", *args], cwd=cwd, capture_output=True, text=True, errors="replace")
    return r.stdout


def db_open(p: Path):
    if not p.exists():
        return None
    return sqlite3.connect(f"file:{p}?immutable=1", uri=True)


CUT = 6000


class Page:
    """Collects long texts into side files so pages stay light."""

    def __init__(self, folder: Path, prefix: str):
        self.folder, self.prefix, self.n = folder, prefix, 0

    def block(self, text, limit=CUT, cls="") -> str:
        text = redact(str(text))
        c = f' class="{cls}"' if cls else ""
        if len(text) <= limit:
            return f"<pre{c}>{html.escape(text)}</pre>"
        self.n += 1
        name = f"{self.prefix}{self.n}.txt"
        (self.folder / "full").mkdir(parents=True, exist_ok=True)
        (self.folder / "full" / name).write_text(text)
        head = text[: limit * 2 // 3]
        tail = text[-limit // 3:]
        return (f"<pre{c}>{html.escape(head)}\n… ({len(text) - len(head) - len(tail):,}자 생략) …\n{html.escape(tail)}</pre>"
                f'<div class="dim"><a href="full/{name}">전체 보기 ({len(text):,}자)</a></div>')


CSS = """
:root{--b:#ddd;--bg2:#f6f6f4;--ok:#1b7f3b;--bad:#b3261e;--warn:#9a6700;--dim:#6b6b6b;--acc:#2f5fb3}
*{box-sizing:border-box}
body{font:14px/1.55 -apple-system,system-ui,"Apple SD Gothic Neo",sans-serif;margin:0;color:#222;background:#fff}
main{max-width:1280px;margin:auto;padding:14px}
header.top{background:#1f2a37;color:#fff;padding:8px 14px;position:sticky;top:0;z-index:5}
header.top a{color:#dfe8ff;margin-right:14px;text-decoration:none}
h1{font-size:21px;margin:10px 0}h2{font-size:17px;border-top:2px solid var(--b);padding-top:14px;margin-top:28px}
h3{font-size:15px;margin:16px 0 6px}h4{font-size:14px;margin:12px 0 4px}
pre{background:var(--bg2);border:1px solid #e3e3e0;padding:8px 10px;overflow-x:auto;font-size:12.5px;white-space:pre-wrap;word-break:break-word;margin:4px 0;max-height:70vh;overflow-y:auto}
pre.diff{white-space:pre;word-break:normal}
code{font-size:12.5px;background:var(--bg2);padding:0 3px;border-radius:3px}
table{border-collapse:collapse;font-size:13px;margin:6px 0}
.tw{overflow-x:auto;max-width:100%}
td,th{border:1px solid var(--b);padding:4px 6px;text-align:left;vertical-align:top}
th{background:#f0f0ee;position:sticky;top:0}
.dim{color:var(--dim);font-size:12.5px}
.ok{color:var(--ok);font-weight:600}.bad{color:var(--bad);font-weight:600}.warn{color:var(--warn);font-weight:600}
.miss{color:var(--dim);font-style:italic}
.cell a{text-decoration:none;display:block;padding:2px 4px;border-radius:4px}
.c-ok{background:#e3f4e8}.c-bad{background:#fbe5e3}.c-blk{background:#fff1cc}.c-ans{background:#e6eefc}.c-none{background:#eee}
.badge{display:inline-block;font-size:11.5px;padding:1px 7px;border-radius:9px;background:#eee;margin:0 3px 0 0}
.b-ok{background:#d6f0dd;color:#145c2b}.b-bad{background:#f8d7d3;color:#8a1c14}.b-warn{background:#ffe9b3;color:#6b4a00}.b-info{background:#dde7fb;color:#1f3f80}
details{margin:3px 0}summary{cursor:pointer}
.item{border-left:4px solid #bbb;padding:2px 0 2px 8px;margin:6px 0}
.sys{border-color:#7a5cff}.user{border-color:#1e88e5}.asst{border-color:#43a047}.think{border-color:#a5d6a7}.call{border-color:#fb8c00}
.err{border-color:#e53935}.ev{border-color:#00897b}.rev{border-color:#c2185b}.gate{border-color:#6d4c41}
.key{background:#fffaf0}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.box{border:1px solid var(--b);border-radius:6px;padding:8px 10px;margin:8px 0;min-width:0}
.kv td:first-child{white-space:nowrap;color:#444;background:#fafafa}
svg text{font-family:-apple-system,system-ui,sans-serif}
.svgw{overflow-x:auto;border:1px solid var(--b);border-radius:6px;padding:4px;background:#fcfcfc}
nav.toc a{margin-right:12px}
select{font-size:14px;padding:3px;max-width:100%}
.box pre{max-height:45vh}
.lead{font-size:15px;color:#333;max-width:920px}
.flow{display:flex;align-items:stretch;margin:8px 0;overflow-x:auto}
.fb{border:1.5px solid #bbb;border-radius:9px;padding:7px 9px;min-width:112px;flex:1 1 0;background:#fafafa}
.fb b{display:block;font-size:13.5px}.fb span{display:block;font-size:12px;color:#444;line-height:1.4;margin-top:2px}
.fa{align-self:center;padding:0 5px;color:#888;font-size:18px}
.bars{margin:6px 0 12px;max-width:860px}
.br{display:grid;grid-template-columns:150px 1fr 150px;gap:8px;align-items:center;margin:4px 0}
.bl{font-size:13px;text-align:right}.bv{font-size:12.5px;color:#333}
.bt{display:flex;height:18px;background:#f0f0ee;border-radius:4px;overflow:hidden}.bt i{display:block;height:100%}
.lg{font-size:12px;color:#444;margin:4px 0 0 158px}.lg span{margin-right:12px;white-space:nowrap;display:inline-block}
.lg i{display:inline-block;width:11px;height:11px;border-radius:2px;margin-right:4px;vertical-align:-1px}
.chip{display:inline-block;font-size:12px;padding:1px 8px;border-radius:10px;border:1px solid #ccc;margin:1px 2px;white-space:nowrap}
a.chipa{text-decoration:none;color:inherit}
.strip{display:flex;flex-wrap:wrap;align-items:center;gap:2px;margin:6px 0 10px;padding:6px 8px;background:#fafafa;border:1px solid var(--b);border-radius:8px}
.strip .sa{color:#999;margin:0 2px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin:8px 0}
.card{border:1px solid var(--b);border-radius:8px;padding:6px 10px;background:#fcfcfc}.card b{display:block;font-size:18px}.card span{font-size:12px;color:#555}
.diag3{display:flex;flex-wrap:wrap;gap:10px}.diag3>div{flex:0 0 auto;max-width:100%}.grid2>div{min-width:0}
ol.answers li{margin:7px 0}
.callout{border-left:4px solid var(--acc);background:#f3f6fc;padding:8px 12px;margin:10px 0;border-radius:4px}
pre.code{max-height:none}pre.code span:target{background:#fff3b0}
@media (max-width:760px){main{padding:8px}.grid2{grid-template-columns:1fr}body{font-size:13.5px}h1{font-size:18px}td,th{padding:3px 4px}
 .wfg .dim,.wfg td:last-child,.wfg th:last-child{display:none}.wfg .chip{font-size:11px;padding:1px 4px;white-space:normal}
 header.top a{margin-right:8px}.tw table:not(.main){min-width:700px}nav.toc a{display:inline-block}
 .flow{flex-direction:column}.fa{transform:rotate(90deg);padding:0}.fb{min-width:0}
 .br{grid-template-columns:74px 1fr 92px;gap:5px}.bl,.bv{font-size:11.5px}.lg{margin-left:0}}
"""

JS = r"""
function cmpInit(){
  const data = JSON.parse(document.getElementById('cmpdata').textContent);
  const a = document.getElementById('armA'), b = document.getElementById('armB');
  for (const s of [a,b]) for (const k of Object.keys(data)) { const o=document.createElement('option'); o.value=k; o.textContent=data[k].label; s.appendChild(o); }
  const keys = Object.keys(data);
  a.value = keys.includes(a.dataset.def) ? a.dataset.def : keys[0];
  b.value = keys.includes(b.dataset.def) ? b.dataset.def : keys[Math.min(1, keys.length-1)];
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  function col(d){
    if(!d) return '<p class="miss">없음</p>';
    let h = `<h3><a href="${d.href}">${esc(d.label)}</a> <span class="badge ${d.cls}">${esc(d.mark)}</span></h3>`;
    h += `<table class="kv"><tr><td>결과</td><td>${esc(d.outcome)} · 보상 ${esc(d.reward)}</td></tr><tr><td>작업 시간</td><td>${esc(d.work)} 분 (리뷰 ${esc(d.review)} 분)</td></tr><tr><td>토큰</td><td>${esc(d.tokens)} M</td></tr><tr><td>도구 호출</td><td>${esc(d.tools)}</td></tr></table>`;
    for (const [t,k,c] of [['Main이 준 브리프','brief',''],['최종 보고','report',''],['최종 diff / 산출물','diff','diff'],['채점 출력','verifier','']]) {
      h += `<h4>${t}</h4>` + (d[k] ? `<pre class="${c}">${esc(d[k])}</pre>` : '<p class="miss">기록 없음</p>');
    }
    return h;
  }
  function render(){ document.getElementById('colA').innerHTML = col(data[a.value]); document.getElementById('colB').innerHTML = col(data[b.value]); }
  a.onchange = b.onchange = render; render();
}
if (document.getElementById('cmpdata')) cmpInit();
"""


def page(title: str, body: str, depth: int = 0) -> str:
    up = "../" * depth
    return (f'<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{e(title)}</title><link rel="stylesheet" href="{up}assets/style.css">'
            f'<header class="top"><a href="{up}index.html">전체 표</a><a href="{up}method.html">벤치 방법</a><a href="{up}reviewer.html">리뷰어</a><a href="{up}items/index.html">과제별 비교</a><a href="{up}why-fail.html">실패 원인</a></header>'
            f'<main>{body}</main><script src="{up}assets/app.js"></script></html>')


# ---------------------------------------------------------------- trial discovery
class Trial:
    pass


def bundle_of(trial_dir: Path) -> Path | None:
    """The trial's bundle inside this bench directory. Harbor records the path it was given, relative to the bench
    directory or absolute on the host that ran it; a tree copied elsewhere is read at its own `bundles/`, not there."""
    cfg = jload(trial_dir / "config.json", {})
    p = (cfg.get("task") or {}).get("path")
    if not p:
        return None
    p = Path(p)
    if not p.is_absolute():
        return BENCH / p
    if "bundles" in p.parts:
        i = len(p.parts) - 1 - p.parts[::-1].index("bundles")
        return BENCH.joinpath(*p.parts[i:])
    return p


def job_roots() -> list[Path]:
    """jobs/ and each folder in it that holds a second host's jobs (a job folder's name has `__`, a host folder's not)."""
    return [JOBS, *sorted(p for p in JOBS.iterdir() if p.is_dir() and "__" not in p.name)]


def job_dir(name: str) -> Path:
    return next((root / name for root in job_roots() if (root / name).is_dir()), JOBS / name)


def discover():
    """-> {armkey: {source: Trial (primary)}}, list of all trials (primary + others)"""
    every = []
    primary = {k: {} for k, *_ in ARMS}
    seen_dirs = {}
    for key, env, label, suffix, jobs, doc in ARMS:
        for job in jobs:
            jd = job_dir(job)
            if not jd.is_dir():
                print("missing job", jd, file=sys.stderr)
                continue
            for td in sorted(p for p in jd.iterdir() if p.is_dir() and (p / "config.json").exists()):
                b = bundle_of(td)
                if b is None or b.name.rsplit("--", 1)[-1] != suffix:
                    continue
                if td in seen_dirs:  # same dir in two arms' job lists (R0/D share jobs): arm is decided by suffix, so no clash
                    continue
                t = load_trial(td, b, key)
                seen_dirs[td] = t
                every.append(t)
                if td.name in INFRA:
                    t.note = INFRA[td.name]
                    continue
                prev = primary[key].get(t.source)
                if prev is not None and t.outcome == "none" and prev.outcome != "none":
                    t.note = "결과 없음(취소된 시도), 다른 시도가 대표"
                    continue
                if prev is not None:
                    prev.note = prev.note or f"이후 잡({t.job})의 시도로 대체됨"
                primary[key][t.source] = t
    for key in primary:
        for t in primary[key].values():
            t.primary = True
    return primary, every


def load_trial(td: Path, bundle: Path, arm: str) -> Trial:
    t = Trial()
    t.dir, t.bundle, t.arm, t.name = td, bundle, arm, td.name
    t.job = td.parent.name
    t.jobrel = str(td.parent.relative_to(JOBS))
    t.primary, t.note = False, ""
    t.num = int(bundle.name[:2]) if bundle.name[:2].isdigit() else 0
    sess = jload(bundle / "environment/session.json", None)
    if sess is None:
        print(f"WARNING {td.name}: no session at {bundle / 'environment/session.json'}; its task is named after the bundle", file=sys.stderr)
        t.note = f"번들 메타데이터 없음: {bundle.name}/environment/session.json을 찾지 못해 과제 이름을 번들 이름으로 대신함"
    sess = sess or {}
    items = sess.get("items") or []
    t.source = items[0]["source"] if items else bundle.name
    t.evaluation_key = EVALUATION.bundle_key(t.source, bundle, session=sess)
    msgs = sess.get("messages") or []
    t.message = msgs[0]["text"] if msgs else None
    t.harness = "ultimate" if (td / "agent/ultimate").is_dir() else "pivot"
    h = jload(td / "result.json", {}) or {}
    t.harbor = h
    t.started, t.finished = iso_ms(h.get("started_at")), iso_ms(h.get("finished_at"))
    t.exception = (h.get("exception_info") or {}) if isinstance(h.get("exception_info"), dict) else h.get("exception_info")
    rw = rel_rewards(td / "verifier/reward.json")
    t.reward = rw.get("item-1")
    # The bundle's test.sh names an item whose verifier wrote no reward in verifier-errors.txt and gives it 0: that 0 is
    # not a score.
    errors = td / "verifier/verifier-errors.txt"
    t.verr = errors.exists() and "item-1" in errors.read_text().split()
    if t.harness == "pivot":
        r = jload(td / "agent/pivot/result.json", {}) or {}
        t.result = r
        it = (r.get("items") or [{}])[0]
        t.outcome = it.get("outcome", "none") if r else "none"
        t.work_ms, t.review_ms = it.get("workMs"), it.get("reviewMs")
        t.db_path = td / "agent/pivot/pivot.sqlite"
        t.session_start = iso_ms(r.get("startedAt"))
    else:
        r = jload(td / "agent/ultimate/result.json", {}) or {}
        t.result = r
        claims = {}
        for f in ("dev-v1-ultimate.claims.json", "dev-v1-swecut.claims.json"):
            claims.update(jload(RES / f, {}) or {})
        t.claim = claims.get(t.source)
        t.outcome = {"claims-done": "ready", "says-blocked-or-unsure": "blocked", "no-claim": "none"}.get(t.claim, "none") if r else "none"
        t.work_ms, t.review_ms = r.get("workMs"), None
        t.db_path = td / "agent/ultimate/state.sqlite"
        t.session_start = iso_ms(r.get("startedAt"))
    if td.name in INTERVENED:
        t.outcome = "stopped"
        t.reward = 0
    t.invalid = INVALID.get(td.name)
    t.intervened = INTERVENED.get(td.name)
    return t


def trial_class(t) -> str:
    """The one classification every cell, detail line and count uses. A trial with no reward is not evidence that the
    work was wrong, and neither is the 0 the bundle writes for an item whose verifier recorded an error: the first is
    `unscored`, the second `verifier_error`, and both stay out of the correctness denominators (`SCORED`)."""
    if t.invalid:
        return "invalid"
    if t.verr:
        return "verifier_error"
    if t.reward is None:
        return "unscored"
    if t.reward >= 1:
        return "pass"
    return "wrong_ready" if t.outcome == "ready" else "fail"


SCORED = ("pass", "wrong_ready", "fail")


def mark(t) -> tuple[str, str]:
    if t is None:
        return "·", "c-none"
    c = trial_class(t)
    if c == "invalid":
        return "무효", "c-none"
    if c == "verifier_error":
        return "채점기 오류", "c-none"
    if c == "unscored":
        return ("채점 없음 r" if t.outcome == "ready" else "채점 없음"), "c-none"
    ok = c == "pass"
    o = t.outcome
    if o == "ready":
        return ("✓", "c-ok") if ok else ("✗r", "c-bad")
    if o == "blocked":
        return ("b✓", "c-blk") if ok else ("b✗", "c-blk")
    if o == "answered":
        return ("a✓", "c-ans") if ok else ("a✗", "c-ans")
    if o == "stopped":
        return "중단✗", "c-none"
    return (f"{o}✓", "c-ok") if ok else (f"{o}✗", "c-none")


OUTCOME_KO = {
    "ready": "ready 보고(완료 주장)", "blocked": "blocked 보고(막힘)", "answered": "Main이 Ticket 없이 직접 답함", "none": "결과 없음",
    "stopped": "중단됨", "deadline": "시간 예산 초과", "dropped": "드롭", "failed": "실패 보고",
}


def classify(t) -> str:
    c = trial_class(t)
    if c == "invalid":
        return "무효 트라이얼 (" + t.invalid + ")"
    if c == "verifier_error":
        return "채점기 오류: 보상이 없고 채점기 오류가 기록됨 (정답률 분모에서 제외)"
    if c == "unscored":
        return ("채점 없는 ready: 완료라고 했지만 보상이 없음 (틀린 ready가 아님, 정답률 분모에서 제외)" if t.outcome == "ready"
                else "채점 결과 없음 (정답률 분모에서 제외)")
    ok = c == "pass"
    if t.outcome == "ready":
        return "통과: 완료라고 했고 채점도 통과" if ok else "틀린 ready(거짓 완료): 완료라고 했지만 채점 실패"
    if t.outcome == "blocked":
        return "막힘 보고, 채점 " + ("통과" if ok else "실패")
    if t.outcome == "answered":
        return "Main이 직접 답함, 채점 " + ("통과" if ok else "실패")
    return f"{OUTCOME_KO.get(t.outcome, t.outcome)}, 채점 " + ("통과" if ok else "실패")


# ---------------------------------------------------------------- database reading
def read_db(t):
    """Fill t.convs, t.entries, t.calls, t.results, t.tasks from the trial database."""
    t.convs, t.entries, t.tasks = [], [], {}
    t.has_db = False
    con = db_open(t.db_path)
    if con is None:
        return
    t.has_db = True
    try:
        t.convs = con.execute("select id, owner_conversation_id, owner_task_id from conversations order by id").fetchall()
        for cid, seq, raw in con.execute("select conversation_id, commit_seq, record from entries order by commit_seq, id"):
            try:
                t.entries.append((cid, json.loads(raw)))
            except ValueError:
                pass
        for tid, raw in con.execute("select id, record from tasks"):
            try:
                t.tasks[tid] = json.loads(raw)
            except ValueError:
                pass
    finally:
        con.close()
    # tool results by call id; children by tool result details
    t.results, t.child = {}, {}
    for cid, r in t.entries:
        for m in r.get("model") or []:
            if m.get("role") == "toolResult":
                t.results[m.get("toolCallId")] = (cid, m)
                d = m.get("details")
                if isinstance(d, dict) and d.get("conversationId"):
                    t.child[d["conversationId"]] = {"tool": m.get("toolName"), "subagent": d.get("subagent"), "node": d.get("node"),
                                                    "callId": m.get("toolCallId"), "parent": cid, "ms": m.get("durationMs")}
    # roles
    t.role, t.rolekind = {}, {}
    ticket_tasks = {tid for tid, rec in t.tasks.items() if rec.get("kind") == "pivot.ticket"}
    n = {}
    for cid, owner, otask in t.convs:
        if cid in t.child:
            c = t.child[cid]
            kind = c["subagent"] or c["tool"]
            n[kind] = n.get(kind, 0) + 1
            label = {"reviewer": "리뷰어", "builder": "빌더"}.get(kind, kind)
            t.role[cid] = f"{label} #{n[kind]}" + (f" (노드 {c['node']})" if c.get("node") else "")
            t.rolekind[cid] = kind
        elif owner is None:
            root = (t.result or {}).get("rootConversation", 1) if t.harness == "ultimate" else None
            t.role[cid] = "Main" if t.harness == "pivot" else ("U 루트 에이전트" if cid == root else f"U 기록용 대화 {cid}")
            t.rolekind[cid] = "main" if t.harness == "pivot" else ("u" if cid == root else "child")
        elif otask in ticket_tasks or t.rolekind.get(owner) == "main":
            t.role[cid] = "Executor"
            t.rolekind[cid] = "executor"
        else:
            t.role[cid] = f"하위 대화 (부모 {owner})"
            t.rolekind[cid] = "child"
    # per conversation stats
    t.cstat = {cid: {"tokens": 0, "calls": 0, "turns": 0, "first": None, "last": None, "models": set(), "errors": 0} for cid, *_ in t.convs}
    for cid, r in t.entries:
        s = t.cstat.setdefault(cid, {"tokens": 0, "calls": 0, "turns": 0, "first": None, "last": None, "models": set(), "errors": 0})
        for m in r.get("model") or []:
            ts = m.get("timestamp")
            if ts:
                s["first"] = ts if s["first"] is None else min(s["first"], ts)
                s["last"] = ts if s["last"] is None else max(s["last"], ts)
            if m.get("role") == "assistant":
                s["turns"] += 1
                u = m.get("usage") or {}
                s["tokens"] += sum(u.get(k) or 0 for k in ("input", "output", "cacheRead", "cacheWrite"))
                if m.get("model"):
                    s["models"].add(f"{m.get('provider')}/{m.get('model')}" + (f" ({m.get('thinkingLevel')})" if m.get("thinkingLevel") else ""))
                s["calls"] += sum(1 for p in m.get("content") or [] if isinstance(p, dict) and p.get("type") == "toolCall")
                if m.get("stopReason") == "error":
                    s["errors"] += 1
    t.tokens = sum(s["tokens"] for s in t.cstat.values())
    t.tool_calls = sum(s["calls"] for s in t.cstat.values())
    owner_of = {cid: owner for cid, owner, _ in t.convs}

    def top_kind(cid):
        seen = set()
        while cid is not None and cid not in seen:
            seen.add(cid)
            if t.rolekind.get(cid) in ("reviewer", "builder"):
                return t.rolekind[cid]
            if t.rolekind.get(cid) in ("main", "executor", "u"):
                return t.rolekind[cid]
            cid = owner_of.get(cid)
        return "child"
    t.tok_by = {}
    for cid, s in t.cstat.items():
        k = top_kind(cid)
        t.tok_by[k] = t.tok_by.get(k, 0) + s["tokens"]
    firsts = [s["first"] for s in t.cstat.values() if s["first"]]
    lasts = [s["last"] for s in t.cstat.values() if s["last"]]
    t.t0 = min(firsts) if firsts else t.session_start
    t.t1 = max(lasts) if lasts else None
    # the tools offered per conversation (from system entries)
    t.tools_offered = {}
    for cid, r in t.entries:
        for m in r.get("model") or []:
            if m.get("role") == "system":
                for tool in m.get("toolsAdded") or []:
                    t.tools_offered.setdefault(cid, set()).add(tool.get("name"))
                for name in m.get("toolsRemoved") or []:
                    t.tools_offered.setdefault(cid, set()).discard(name if isinstance(name, str) else str(name))


def calls_of(t, names=None):
    """Yield (cid, timestamp, call part, result message or None) in order."""
    for cid, r in t.entries:
        for m in r.get("model") or []:
            if m.get("role") != "assistant":
                continue
            for p in m.get("content") or []:
                if isinstance(p, dict) and p.get("type") == "toolCall" and (names is None or p.get("name") in names):
                    res = t.results.get(p.get("id"))
                    yield cid, m.get("timestamp"), p, (res[1] if res else None)


# ---------------------------------------------------------------- outputs: diff, xlsx, verifier
def xlsx_cells(path: Path) -> dict:
    """{sheet!ref: (formula, value)} from the raw xlsx XML (cached values as stored)."""
    out = {}
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
          "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}
    try:
        z = zipfile.ZipFile(path)
    except Exception:
        return out
    try:
        shared = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("m:si", ns):
                shared.append("".join(x.text or "" for x in si.iter("{%s}t" % ns["m"])))
        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        target = {r.get("Id"): r.get("Target") for r in rels}
        for sh in wb.find("m:sheets", ns):
            name = sh.get("name")
            tgt = target.get(sh.get("{%s}id" % ns["r"]), "")
            tgt = tgt.lstrip("/")
            p = tgt if tgt.startswith("xl/") else "xl/" + tgt
            if p not in z.namelist():
                continue
            root = ET.fromstring(z.read(p))
            for c in root.iter("{%s}c" % ns["m"]):
                f = c.find("m:f", ns)
                v = c.find("m:v", ns)
                typ = c.get("t")
                val = v.text if v is not None else None
                if typ == "s" and val is not None:
                    try:
                        val = shared[int(val)]
                    except (ValueError, IndexError):
                        pass
                elif typ == "inlineStr":
                    val = "".join(x.text or "" for x in c.iter("{%s}t" % ns["m"]))
                ftxt = ("=" + (f.text or "")) if f is not None and (f.text or f.get("t") == "shared") else None
                if f is not None and f.get("t") == "shared" and not f.text:
                    ftxt = f"=(공유 수식 si={f.get('si')})"
                if ftxt is None and val is None:
                    continue
                out[f"{name}!{c.get('r')}"] = (ftxt, val)
    except Exception as ex:
        out["(읽기 오류)"] = (None, str(ex))
    return out


def xlsx_diff(before: Path, after: Path) -> str:
    a, b = xlsx_cells(before), xlsx_cells(after)

    def key(k):
        m = re.match(r"(.*)!([A-Z]+)(\d+)$", k)
        if not m:
            return (k, 0, 0)
        col = 0
        for ch in m.group(2):
            col = col * 26 + ord(ch) - 64
        return (m.group(1), int(m.group(3)), col)
    rows = []
    for k in sorted(set(a) | set(b), key=key):
        if a.get(k) != b.get(k):
            rows.append((k, a.get(k), b.get(k)))
    if not rows:
        return f"셀 차이 없음 ({before.name} → {after.name})"
    fmt = lambda x: "(없음)" if x is None else (f"{x[0]}  [저장된 값: {x[1] if x[1] is not None else '없음, 재계산 전'}]" if x[0] else f"{x[1]}")
    lines = [f"셀 단위 비교: {before.name} → {after.name} ({len(rows)}칸 다름)"]
    for k, x, y in rows[:600]:
        lines.append(f"{k:<24} {fmt(x)}\n{'':<24} → {fmt(y)}")
    if len(rows) > 600:
        lines.append(f"… {len(rows) - 600}칸 더")
    return "\n".join(lines)


TEXT_EXT = {".py", ".txt", ".md", ".json", ".csv", ".ts", ".js", ".go", ".sh", ".yaml", ".yml", ".toml", ".tex", ".html", ".xml", ".jsonl", ".cfg", ".ini", ".sql", ".java", ".rs", ".c", ".h", ".tsx", ".r", ".log"}
SKIP_DIRS = {".git", "__pycache__", "node_modules", ".pytest_cache", ".venv", "venv", ".cache", ".mypy_cache"}


def work_outputs(t) -> tuple[str, str]:
    """(kind, text): the final diff for SWE (git), else the files made or changed during the trial."""
    w = t.dir / "artifacts/work/item-1"
    if not w.is_dir():
        return "none", ""
    if (w / ".git").exists():
        base, how = git("rev-parse", "--verify", "-q", "refs/bench-base", cwd=w).strip(), "refs/bench-base"
        if not base:  # images before the history cut: the item's base commit is the last commit made before the trial
            start_s = ((t.session_start or t.started or 0) - 60000) / 1000
            for line in git("log", "--first-parent", "--format=%H %ct", "HEAD", cwd=w).splitlines():
                h_, ct = line.split()
                if int(ct) < start_s:
                    base, how = h_, "트라이얼 시작 전 마지막 커밋 (히스토리 컷 이전 이미지라 refs/bench-base 없음)"
                    break
        if not base:
            return "none", ""
        stat = git("-c", "core.quotepath=off", "diff", "--stat=160", base, cwd=w)
        diff = git("-c", "core.quotepath=off", "diff", base, cwd=w)
        if len(diff) > 3_000_000:
            diff = diff[:3_000_000] + f"\n… (diff가 {len(diff):,}자라 3,000,000자에서 자름)"
        untracked = [p for p in git("ls-files", "--others", "--exclude-standard", cwd=w).splitlines() if p]
        extra = []
        for p in untracked[:40]:
            f = w / p
            try:
                if f.stat().st_size < 60000:
                    body = f.read_text(errors="replace")
                    extra.append(f"--- /dev/null\n+++ b/{p}  (추적 안 된 새 파일)\n" + "".join("+" + ln + "\n" for ln in body.splitlines()))
                else:
                    extra.append(f"(추적 안 된 새 파일 {p}, {f.stat().st_size:,} B, 내용 생략)")
            except OSError:
                pass
        log = git("log", "--oneline", f"{base}..HEAD", cwd=w)
        head = f"기준: {how} {base[:12]} 와 작업 트리 비교 (채점기는 HEAD를 기준 커밋으로 soft reset 후 작업 트리를 채점)\n"
        if log.strip():
            head += "에이전트가 만든 커밋:\n" + log
        head += "\n" + stat + (f"\n추적 안 된 새 파일 {len(untracked)}개\n" if untracked else "")
        return "git", head + "\n" + diff + "\n".join(extra)
    start = (t.session_start or t.started or 0) - 60000
    changed, original = [], []
    for f in sorted(w.rglob("*")):
        if any(part in SKIP_DIRS for part in f.relative_to(w).parts) or not f.is_file():
            continue
        try:
            st = f.stat()
        except OSError:
            continue
        (changed if st.st_mtime * 1000 >= start else original).append(f)
    lines = [f"작업 폴더(/app = /work/item-1)의 파일 중 트라이얼 시작 뒤 수정 시각을 가진 것 {len(changed)}개, 원래 있던 것 {len(original)}개.",
             "(판정은 파일 수정 시각으로 함. 원본 입력 파일과의 내용 비교는 xlsx만 셀 단위로 함.)", ""]
    olds_xlsx = [f for f in original if f.suffix == ".xlsx"]
    for f in changed[:80]:
        rp = f.relative_to(w)
        size = f.stat().st_size
        if f.suffix == ".xlsx":
            base = next((o for o in olds_xlsx if "input" in o.name), olds_xlsx[0] if olds_xlsx else None)
            lines.append(f"=== {rp} ({size:,} B, xlsx)")
            lines.append(xlsx_diff(base, f) if base else "(비교할 원본 xlsx 없음) " + "; ".join(f"{k}={v}" for k, v in list(xlsx_cells(f).items())[:200]))
        elif f.suffix.lower() in TEXT_EXT and size < 150000:
            lines.append(f"=== {rp} ({size:,} B) 내용")
            lines.append(f.read_text(errors="replace"))
        else:
            lines.append(f"=== {rp} ({size:,} B, 이진 파일, sha256 {hashlib.sha256(f.read_bytes()).hexdigest()[:16]})")
        lines.append("")
    if len(changed) > 80:
        lines.append(f"… {len(changed) - 80}개 더")
    lines.append("원래 있던 파일: " + ", ".join(str(f.relative_to(w)) for f in original[:60]) + (" …" if len(original) > 60 else ""))
    return "files", "\n".join(lines)


def verifier_parts(t) -> list[tuple[str, str, str]]:
    """[(title, kind, text)] from verifier/: the item log, test tables (ctrf / SWE output.json), other files."""
    v = t.dir / "verifier"
    out = []
    if not v.is_dir():
        return out
    if (v / "reward.json").exists():
        out.append(("reward.json", "text", (v / "reward.json").read_text()))
    if (v / "verifier-errors.txt").exists():
        out.append(("verifier-errors.txt (채점기가 보상을 쓰지 못함)", "text", (v / "verifier-errors.txt").read_text()))
    if (v / "item-1.log").exists():
        out.append(("item-1.log (채점 컨테이너 출력)", "text", (v / "item-1.log").read_text(errors="replace")))
    files = v / "item-1-files"
    ctrf = jload(files / "ctrf.json")
    if ctrf:
        tests = (ctrf.get("results") or {}).get("tests") or []
        rows = [(x.get("name"), x.get("status"), (x.get("message") or "") + ("\n" + x["trace"] if x.get("trace") else "")) for x in tests]
        out.append(("pytest 결과 (ctrf.json)", "tests", json.dumps(rows, ensure_ascii=False)))
    oj = jload(files / "output.json")
    if oj and isinstance(oj, dict) and "tests" in oj:
        rows = [(x.get("name"), x.get("status"), "") for x in oj["tests"]]
        out.append(("SWE 테스트 결과 (output.json, parser.py 출력)", "tests", json.dumps(rows, ensure_ascii=False)))
    if files.is_dir():
        for f in sorted(files.iterdir()):
            if f.name in ("ctrf.json", "output.json") or not f.is_file():
                continue
            with open(f, "rb") as fh:
                binary = b"\0" in fh.read(8192)
            txt = (f"(이진 파일 {f.stat().st_size:,} B)" if binary else f.read_text(errors="replace")) if f.stat().st_size < 2_000_000 else "(파일이 큼: " + str(f.stat().st_size) + " B)"
            out.append((f"item-1-files/{f.name}", "text", txt))
    return out


def verifier_summary(t) -> str:
    parts = []
    for title, kind, text in verifier_parts(t):
        if kind == "tests":
            rows = json.loads(text)
            bad = [r for r in rows if str(r[1]).lower() not in ("passed", "pass", "success")]
            parts.append(f"{title}: {len(rows) - len(bad)}/{len(rows)} 통과" + "".join(f"\n  실패: {r[0]} [{r[1]}] {str(r[2])[:300]}" for r in bad[:30]))
        elif title.startswith("item-1.log"):
            parts.append(title + ":\n" + (text if len(text) < 3000 else text[:1500] + "\n…\n" + text[-1500:]))
        elif title == "reward.json":
            parts.append("reward.json: " + text.strip())
    return "\n\n".join(parts)


# ---------------------------------------------------------------- process pieces
def brief_of(t):
    for cid, ts, p, res in calls_of(t, {"create_ticket"}):
        a = p.get("arguments") or {}
        return a.get("title"), a.get("brief"), ts
    return None, None, None


def final_report(t):
    last = None
    for cid, ts, p, res in calls_of(t, {"report"}):
        a = p.get("arguments") or {}
        last = (a.get("state"), a.get("text"), text_of(res.get("content")) if res else None, ts)
    if t.harness == "ultimate":
        return ("완료 주장 분류: " + str(t.claim), t.result.get("lastRootAnswer"), None, None)
    return last


def graph_plans(t):
    plans, updates = [], []
    for cid, ts, p, res in calls_of(t, {"graph"}):
        a = p.get("arguments") or {}
        if a.get("action") == "plan":
            plans.append((ts, a, text_of(res.get("content")) if res else "", bool(res and res.get("isError"))))
        else:
            updates.append((ts, a, text_of(res.get("content")) if res else ""))
    return plans, updates


def dag_svg(nodes, status, delegated) -> str:
    ids = [n.get("id") for n in nodes]
    deps = {n.get("id"): [d for d in (n.get("dependsOn") or []) if d in ids] for n in nodes}
    depth = {}

    def d(i, stack=()):
        if i in depth:
            return depth[i]
        if i in stack:
            return 0
        depth[i] = 0 if not deps[i] else 1 + max(d(x, stack + (i,)) for x in deps[i])
        return depth[i]
    for i in ids:
        d(i)
    layers = {}
    for i in ids:
        layers.setdefault(depth[i], []).append(i)
    W, H, GX, GY = 190, 62, 60, 22
    ncol = max(layers) + 1 if layers else 1
    nrow = max(len(v) for v in layers.values()) if layers else 1
    width, height = ncol * (W + GX) + 20, nrow * (H + GY) + 20
    pos = {}
    for L, items in layers.items():
        for k, i in enumerate(items):
            pos[i] = (10 + L * (W + GX), 10 + k * (H + GY) + (nrow - len(items)) * (H + GY) / 2)
    parts = [f'<svg viewBox="0 0 {width} {height}" width="{width}" height="{height}" role="img" aria-label="DAG">'
             '<defs><marker id="ar" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" fill="#666"/></marker></defs>']
    for i in ids:
        for dsrc in deps[i]:
            x1, y1 = pos[dsrc][0] + W, pos[dsrc][1] + H / 2
            x2, y2 = pos[i][0], pos[i][1] + H / 2
            parts.append(f'<path d="M{x1},{y1} C{x1 + GX / 2},{y1} {x2 - GX / 2},{y2} {x2},{y2}" fill="none" stroke="#666" stroke-width="1.4" marker-end="url(#ar)"/>')
    color = {"done": "#d6f0dd", "passed": "#d6f0dd", "complete": "#d6f0dd", "completed": "#d6f0dd", "failed": "#f8d7d3", "blocked": "#ffe9b3", "running": "#dde7fb", "in_progress": "#dde7fb"}
    for n in nodes:
        i = n.get("id")
        x, y = pos[i]
        st = status.get(i, "계획됨")
        fill = color.get(str(st).lower(), "#f4f4f4")
        stroke = "#8a1c14" if i in delegated else "#555"
        sw = 2.6 if i in delegated else 1.2
        parts.append(f'<g><title>{e(n.get("scenario") or "")}\n\n통과 조건: {e(n.get("passCondition") or "")}</title>'
                     f'<rect x="{x}" y="{y}" width="{W}" height="{H}" rx="7" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>'
                     f'<text x="{x + 8}" y="{y + 18}" font-size="13" font-weight="600">{e(str(i)[:24])}</text>'
                     f'<text x="{x + 8}" y="{y + 35}" font-size="11" fill="#444">serves {e(",".join(map(str, n.get("serves") or [])))} · {e(st)}</text>'
                     f'<text x="{x + 8}" y="{y + 51}" font-size="11" fill="#8a1c14">{"빌더에 위임 " + str(delegated[i]) + "회" if i in delegated else "Executor가 직접"}</text></g>')
    parts.append("</svg>")
    return "".join(parts)


def swimlane_svg(t, marks) -> str:
    convs = [cid for cid, *_ in t.convs if t.cstat.get(cid, {}).get("first")]
    if not convs or not t.t0 or not t.t1 or t.t1 <= t.t0:
        return ""
    W, LH, LW = 1000, 26, 150
    span = t.t1 - t.t0
    X = lambda ms: LW + (ms - t.t0) / span * (W - LW - 10)
    height = len(convs) * LH + 34
    color = {"main": "#90a4ae", "executor": "#43a047", "reviewer": "#c2185b", "builder": "#fb8c00", "u": "#43a047", "child": "#7e57c2"}
    out = [f'<svg viewBox="0 0 {W} {height}" width="100%" style="min-width:640px" role="img" aria-label="대화 타임라인">']
    for k in range(0, 11):
        x = LW + k * (W - LW - 10) / 10
        out.append(f'<line x1="{x}" y1="0" x2="{x}" y2="{height - 18}" stroke="#eee"/><text x="{x}" y="{height - 4}" font-size="10" text-anchor="middle" fill="#777">{rel(t.t0 + span * k / 10, t.t0)}</text>')
    row = {}
    for n, cid in enumerate(convs):
        y = 6 + n * LH
        row[cid] = y
        s = t.cstat[cid]
        c = color.get(t.rolekind.get(cid), "#999")
        out.append(f'<a href="c{cid}.html"><text x="4" y="{y + 15}" font-size="11.5">{e(t.role.get(cid, cid))[:22]}</text>'
                   f'<rect x="{X(s["first"])}" y="{y + 3}" width="{max(2, X(s["last"]) - X(s["first"]))}" height="{LH - 10}" rx="3" fill="{c}" opacity="0.75">'
                   f'<title>{e(t.role.get(cid))}: {rel(s["first"], t.t0)} → {rel(s["last"], t.t0)}, {s["turns"]}턴, {s["calls"]}회 호출, {mtok(s["tokens"])} M 토큰</title></rect></a>')
    sym = {"ok": ("#1b7f3b", "●"), "bad": ("#b3261e", "✕"), "info": ("#1f3f80", "◆"), "warn": ("#9a6700", "▲")}
    for cid, ts, kind, label in marks:
        if cid not in row or not ts:
            continue
        col, ch = sym.get(kind, sym["info"])
        out.append(f'<text x="{X(ts)}" y="{row[cid] + 17}" font-size="12" text-anchor="middle" fill="{col}"><title>{e(rel(ts, t.t0))} {e(label)}</title>{ch}</text>')
    out.append("</svg>")
    return '<div class="svgw">' + "".join(out) + "</div>"


def short_args(p) -> str:
    a = p.get("arguments")
    if isinstance(a, dict):
        if "command" in a:
            return str(a["command"]).split("\n")[0][:160]
        if "path" in a:
            return str(a.get("path"))[:160]
        for k in ("state", "action", "node", "file", "title", "text", "verdict"):
            if k in a:
                return f"{k}={str(a[k]).splitlines()[0] if str(a[k]) else ''}"[:160]
    return json.dumps(a, ensure_ascii=False)[:160]


def args_text(p) -> str:
    a = p.get("arguments")
    if isinstance(a, dict) and set(a) <= {"command", "timeout"} and "command" in a:
        return str(a["command"]) + (f"\n(timeout {a['timeout']})" if a.get("timeout") else "")
    return json.dumps(a, ensure_ascii=False, indent=1)


KEY_TOOLS = {"create_ticket", "report", "review", "verdict", "delegate", "graph", "check", "reply", "progress", "ask", "find_tickets"}


# ---------------------------------------------------------------- conversation pages
def render_conv(t, cid, folder: Path) -> str:
    pg = Page(folder, f"c{cid}-")
    s = t.cstat.get(cid, {})
    body = [f'<p class="dim"><a href="index.html">← 트라이얼 {e(t.name)}</a></p>',
            f"<h1>{e(t.role.get(cid, cid))} <span class='dim'>(대화 {cid})</span></h1>",
            f'<table class="kv"><tr><td>모델</td><td>{e(", ".join(sorted(s.get("models", []))) or "-")}</td></tr>'
            f'<tr><td>턴 / 도구 호출 / 토큰</td><td>{s.get("turns", 0)} / {s.get("calls", 0)} / {mtok(s.get("tokens"))} M</td></tr>'
            f'<tr><td>시간</td><td>{rel(s.get("first"), t.t0)} → {rel(s.get("last"), t.t0)} (트라이얼 시작 기준)</td></tr>']
    if cid in t.child:
        c = t.child[cid]
        body.append(f'<tr><td>불린 곳</td><td>대화 <a href="c{c["parent"]}.html">{e(t.role.get(c["parent"]))}</a>의 <code>{e(c["tool"])}</code> 호출'
                    f'{" (노드 " + e(c["node"]) + ")" if c.get("node") else ""}, {(c["ms"] or 0) // 1000}초</td></tr>')
    kids = [k for k, v in t.child.items() if v["parent"] == cid]
    if kids:
        body.append("<tr><td>하위 대화</td><td>" + ", ".join(f'<a href="c{k}.html">{e(t.role.get(k))}</a>' for k in kids) + "</td></tr>")
    body.append("</table>")
    body.append('<p class="dim">생각(thinking)과 도구 실행은 접혀 있습니다. 눌러서 펼치세요. 입력(사용자/시스템 메시지)과 에이전트의 글은 펼쳐 두었습니다.</p>')
    shown_results = set()
    child_of_call = {v["callId"]: k for k, v in t.child.items()}
    for ecid, r in t.entries:
        if ecid != cid:
            continue
        kind = r.get("kind", "")
        model = r.get("model") or []
        if not model and kind and not kind.startswith("pi."):
            data = {k: v for k, v in r.items() if k not in ("id", "conversationId")}
            body.append(f'<div class="item ev"><details><summary class="dim">{e(kind)}</summary>{pg.block(json.dumps(data, ensure_ascii=False, indent=1), 3000)}</details></div>')
            continue
        for m in model:
            ro = m.get("role")
            ts = m.get("timestamp")
            tl = f'<span class="dim">{rel(ts, t.t0)}</span> '
            if ro == "system":
                secs = m.get("sections") or {}
                inner = "".join(f"<details><summary>섹션 <b>{e(k)}</b> <span class='dim'>({len(str(v)):,}자)</span></summary>{pg.block(v, 20000)}</details>" for k, v in secs.items())
                if m.get("content"):
                    inner += f"<details><summary>본문 ({len(str(m['content'])):,}자)</summary>{pg.block(m['content'], 20000)}</details>"
                tools = m.get("toolsAdded") or []
                if tools:
                    inner += "<details><summary>도구 " + e(", ".join(x.get("name", "?") for x in tools)) + "</summary>" + "".join(
                        f"<details><summary>{e(x.get('name'))}</summary>{pg.block(x.get('description', ''), 8000)}{pg.block(json.dumps(x.get('parameters'), indent=1), 8000)}</details>" for x in tools) + "</details>"
                if m.get("toolsRemoved"):
                    inner += f"<div class='dim'>뺀 도구: {e(m['toolsRemoved'])}</div>"
                body.append(f'<div class="item sys"><b>시스템 프롬프트</b> {tl}<span class="dim">섹션: {e(", ".join(secs))}</span>{inner}</div>')
            elif ro == "user":
                label = {"pivot.trigger": "들어온 메시지 (사람 → Main)", "pivot.report": "Executor 보고 (Pivot → Main)", "pivot.ticket-created": "Ticket 생성 기록"}.get(kind, "입력")
                body.append(f'<div class="item user"><b>{e(label)}</b> {tl}<span class="dim">{e(kind)}</span>{pg.block(text_of(m.get("content")), 12000)}</div>')
            elif ro == "assistant":
                for p in m.get("content") or []:
                    if not isinstance(p, dict):
                        continue
                    ty = p.get("type")
                    if ty == "thinking" and (p.get("thinking") or "").strip():
                        body.append(f'<div class="item think"><details><summary class="dim">생각 {tl}({len(p["thinking"]):,}자)</summary>{pg.block(p["thinking"], 30000)}</details></div>')
                    elif ty == "text" and (p.get("text") or "").strip():
                        body.append(f'<div class="item asst"><b>에이전트 글</b> {tl}{pg.block(p["text"], 30000)}</div>')
                    elif ty == "toolCall":
                        name = p.get("name")
                        res = t.results.get(p.get("id"))
                        shown_results.add(p.get("id"))
                        rtxt, err, dur = "", False, None
                        if res:
                            rm = res[1]
                            rtxt, err, dur = text_of(rm.get("content")), rm.get("isError"), rm.get("durationMs")
                        link = child_of_call.get(p.get("id"))
                        extra = f' → <a href="c{link}.html">{e(t.role.get(link))}</a>' if link else ""
                        key = " key" if name in KEY_TOOLS else ""
                        cls = "err" if err else ("rev" if name in ("review", "verdict") else ("gate" if name in ("check", "report") else "call"))
                        head = rtxt.split("\n", 1)[0][:140] if name in KEY_TOOLS else ""
                        open_ = " open" if name in ("report", "review", "verdict", "check", "delegate", "create_ticket") else ""
                        body.append(f'<div class="item {cls}{key}"><details{open_}><summary><b>{e(name)}</b> {tl}<code>{e(short_args(p))}</code>{extra}'
                                    f'{" <span class=bad>오류</span>" if err else ""}{" <span class=dim>" + str(dur // 1000) + "초</span>" if dur and dur > 2000 else ""}'
                                    f'{" <span class=dim>→ " + e(head) + "</span>" if head else ""}</summary>'
                                    f'<div class="dim">인자</div>{pg.block(args_text(p), 20000)}<div class="dim">결과{" (없음: 실행 중 끝남)" if not res else ""}</div>{pg.block(rtxt, CUT) if res else ""}</details></div>')
                if m.get("stopReason") == "error":
                    body.append(f'<div class="item err"><b>모델 오류</b> {tl}{pg.block(m.get("errorMessage", ""), 4000)}</div>')
            elif ro == "toolResult" and m.get("toolCallId") not in shown_results:
                # results arrive after their call in commit order; a result whose call we never saw
                pass
    return page(f"{t.name} · {t.role.get(cid)}", "".join(body), 2)


# ---------------------------------------------------------------- trial page
ARM_LABEL = {k: lab for k, env, lab, *_ in ARMS}
ARM_ENV = {k: env for k, env, *_ in ARMS}


def arm_title(k):
    return f"{ARM_LABEL[k]} · {ENVS[ARM_ENV[k]][0].split(' (')[0]}"


def trial_href(t, depth=0):
    return "../" * depth + f"t/{t.name}/index.html"


def item_href(source, depth=0):
    return "../" * depth + f"items/{source}.html"


def render_trial(t, ctx):
    folder = OUT / "t" / t.name
    folder.mkdir(parents=True, exist_ok=True)
    pg = Page(folder, "p-")
    m, cls = mark(t)
    read_db(t)
    t.rv = review_facts(t)
    t.brief = brief_of(t)[1] if t.harness == "pivot" and t.has_db else None
    body = [f'<p class="dim"><a href="../../{item_href(t.source)}">← 과제 {e(t.source)}</a></p>',
            f'<h1>{e(t.source)} · {e(arm_title(t.arm))} <span class="badge {cls.replace("c-", "b-").replace("b-blk", "b-warn").replace("b-ans", "b-info").replace("b-none", "")}">{e(m)}</span></h1>']
    if not t.primary:
        body.append(f'<p class="warn">이 트라이얼은 표에 쓰인 대표 시도가 아닙니다: {e(t.note or "다른 시도가 대표")}</p>')
    elif t.note:
        body.append(f'<p class="dim">메모: {e(t.note)}</p>')
    if t.invalid:
        body.append(f'<p class="bad">{e(t.invalid)}</p>')
    if t.intervened:
        body.append(f'<p class="warn">개입: {e(t.intervened)}</p>')
    others = [o for o in ctx["every"] if o.arm == t.arm and o.source == t.source and o is not t]
    tb = t.tok_by if t.has_db else {}
    rows = [
        ("결과 분류", e(classify(t))),
        ("하네스 결과 / 보상", f"{e(OUTCOME_KO.get(t.outcome, t.outcome))} / {e(t.reward)}" + (" (채점기 오류 기록 있음)" if t.verr else "")),
        ("작업 시간", f"{mins(t.work_ms)} 분" + (f" (그중 리뷰 대기 {mins(t.review_ms)} 분)" if t.review_ms else "") + ("" if t.harness == "pivot" else " — U: 제출부터 120초 조용해질 때까지")),
        ("트라이얼 벽시계", f"{mins((t.finished - t.started) if t.started and t.finished else None)} 분 · 시작 {ts_kst(t.started)} KST"),
        ("토큰 (모든 대화)", f"{mtok(t.tokens) if t.has_db else '-'} M" + ("" if not tb else " · " + ", ".join(f"{ {'main': 'Main', 'executor': 'Executor', 'reviewer': '리뷰어', 'builder': '빌더', 'u': 'U', 'child': '기타'}.get(k, k)} {mtok(v)}" for k, v in sorted(tb.items())))),
        ("도구 호출", str(t.tool_calls) if t.has_db else "-"),
        ("잡 / 트라이얼", f"<code>jobs/{e(t.jobrel)}/{e(t.name)}</code>"),
        ("번들", f"<code>{e(t.bundle)}</code>"),
    ]
    if others:
        rows.append(("같은 실험군의 다른 시도", ", ".join(f'<a href="../{e(o.name)}/index.html">{e(o.name)}</a> ({e(mark(o)[0])}{"; " + e(o.note) if o.note else ""})' for o in others)))
    kind = trial_class(t)
    reward_card = e(t.reward) + (" · 채점기 오류" if kind == "verifier_error" else "")
    cards = [(e(OUTCOME_KO.get(t.outcome, t.outcome)).split("(")[0], "하네스 결과"), (f"<span class='{'ok' if kind == 'pass' else 'bad' if kind in SCORED else 'dim'}'>{reward_card}</span>", "채점 보상 (1만 통과)"),
             (f"{mins(t.work_ms)}′", "작업 분" + (f" (리뷰 {mins(t.review_ms)}′)" if t.review_ms else "")), (f"{mtok(t.tokens) if t.has_db else '-'}", "토큰 M (모든 대화)"),
             (str(t.tool_calls) if t.has_db else "-", "도구 호출"), (str(len(t.convs)) if t.has_db else "-", "대화 수")]
    body.append(flow_strip(t) + '<div class="cards">' + "".join(f'<div class="card"><b>{v}</b><span>{k}</span></div>' for v, k in cards) + "</div>")
    body.append('<nav class="toc">이 페이지: <a href="#in">1. 입력</a><a href="#proc">2. 과정</a><a href="#conv">3. 대화와 생각</a><a href="#out">4. 산출과 채점</a><a href="#audit">5. 감사</a></nav>')
    body.append('<details open><summary>자세한 정보 (분류, 시간, 토큰 나눔, 잡, 번들, 다른 시도)</summary><table class="kv">' + "".join(f"<tr><td>{k}</td><td>{v}</td></tr>" for k, v in rows) + "</table></details>")

    # 1. inputs
    body.append(f'<h2 id="in">1. 입력</h2><h3>과제 원문 (벤치가 {"Main" if t.harness == "pivot" else "U 에이전트"}에게 보낸 메시지)</h3>')
    body.append(pg.block(t.message, 20000) if t.message else '<p class="miss">세션 파일에 메시지 없음</p>')
    if t.harness == "pivot":
        title, brief, bts = brief_of(t)
        body.append("<h3>Main이 Executor에게 준 Ticket 브리프</h3>")
        if brief:
            body.append(f'<p class="dim">제목: {e(title)} · {rel(bts, t.t0)}</p>' + pg.block(brief, 20000))
        elif t.outcome == "answered":
            body.append('<p class="miss">Ticket 없음: Main이 직접 답했습니다 (Main 대화 참고).</p>')
        else:
            body.append(f'<p class="miss">기록 없음{" (데이터베이스 없음)" if not t.has_db else ""}</p>')
    else:
        body.append('<h3>Ticket 브리프</h3><p class="miss">해당 없음: U에는 Main/Ticket이 없고 과제 원문이 곧 에이전트 입력입니다.</p>')
    body.append(f"<h3>실험군 설정</h3><p>{e(ARM_DESC[t.arm])}</p>")
    cfgf = t.bundle / "environment/pivot-config.json"
    if t.harness == "pivot" and cfgf.exists():
        body.append("<details><summary>이 트라이얼의 pivot-config.json (번들에 든 그대로)</summary>" + pg.block(cfgf.read_text(), 20000) + "</details>")
    rr = t.result.get("config") if isinstance(t.result, dict) else None
    if rr:
        body.append("<details><summary>실행 기록의 모델 설정 (agent/pivot/result.json config)</summary>" + pg.block(json.dumps(rr, indent=1, ensure_ascii=False), 8000) + "</details>")
    if t.harness == "ultimate":
        body.append("<details><summary>U 실행 결과 (agent/ultimate/result.json, 마지막 답 제외)</summary>" + pg.block(json.dumps({k: v for k, v in t.result.items() if k != "lastRootAnswer"}, indent=1, ensure_ascii=False), 12000) + "</details>")
    pr = t.dir / "agent/pivot/prompts.txt"
    if pr.exists():
        body.append("<details><summary>prompts.txt (인스턴스 문맥과 Executor 스킬 목록)</summary>" + pg.block(pr.read_text(errors="replace"), 30000) + "</details>")
    run = ctx["runs"].get(t.job)
    if run:
        body.append("<details><summary>runs.jsonl 의 이 잡 기록 (커밋, 이미지)</summary>" + pg.block(json.dumps(run, indent=1, ensure_ascii=False), 12000) + "</details>")
    else:
        body.append('<p class="dim">runs.jsonl에 이 잡 이름의 기록 없음 (재실행 잡은 원래 잡 기록을 따름).</p>')
    if t.has_db:
        sys_convs = [cid for cid, *_ in t.convs]
        body.append('<p class="dim">대화마다 받은 시스템 프롬프트 전체(섹션별)는 아래 3번의 각 대화 페이지 맨 위에 있습니다.</p>')

    # 2. process
    body.append('<h2 id="proc">2. 과정</h2>')
    if not t.has_db:
        body.append(f'<p class="miss">데이터베이스 없음 ({e(t.db_path.name)}). 대화, DAG, 리뷰, 게이트 기록이 남지 않았습니다.{" " + e(t.intervened) if t.intervened else ""}</p>')
    else:
        marks = []
        timeline = []
        for cid, ts, p, res in calls_of(t, KEY_TOOLS - {"find_tickets"}):
            name, a = p.get("name"), p.get("arguments") or {}
            rtxt = text_of(res.get("content")) if res else ""
            err = bool(res and res.get("isError"))
            what = name
            kind = "info"
            if name == "report":
                st = a.get("state")
                refused = rtxt.startswith("report ready refused")
                what = f"report {st}" + (" → 거절됨" if refused else (" → 받아들여짐" if res and not err else ""))
                kind = "bad" if refused else ("ok" if st == "ready" else "warn")
            elif name == "review":
                v = rtxt.split("\n", 1)[0].split(" ")
                verdict = v[1] if len(v) > 1 and rtxt.startswith("review ") else ("오류" if err else "?")
                what = f"review → {verdict}"
                kind = "ok" if verdict == "pass" else "bad"
            elif name == "check":
                what = "check " + ("등록됨" if rtxt.startswith("check ") and "registered" in rtxt.split("\n")[0] else ("거절됨" if "refused" in rtxt.split("\n")[0] else "?"))
                kind = "ok" if "등록" in what else "bad"
            elif name == "delegate":
                what = f"delegate 노드 {a.get('node')} → {a.get('subagent')}"
            elif name == "graph":
                what = f"graph {a.get('action')}" + (f" {a.get('node')}={a.get('status')}" if a.get("action") == "update" else "")
            elif name == "verdict":
                what = f"verdict {a.get('verdict')}" + (" (형식 오류로 거절)" if err else "")
                kind = "bad" if err else ("ok" if a.get("verdict") == "pass" else "bad")
            if name not in ("reply", "progress"):
                marks.append((cid, (res or {}).get("timestamp") or ts, kind, what))
            timeline.append((ts, cid, what, p, rtxt, err))
        body.append("<h3>대화 타임라인</h3><p class='dim'>막대 = 대화가 살아 있던 구간. ● 통과/수락, ✕ 실패/거절, ▲ blocked, ◆ 그 밖의 주요 호출. 막대를 누르면 그 대화로 갑니다.</p>")
        body.append(swimlane_svg(t, marks))
        # conversations table
        body.append('<h3>대화 목록</h3><div class="tw"><table><tr><th>대화</th><th>역할</th><th>모델</th><th>구간</th><th>턴</th><th>도구 호출</th><th>토큰 M</th><th>불린 곳</th></tr>')
        for cid, owner, _ in t.convs:
            s = t.cstat.get(cid, {})
            c = t.child.get(cid)
            src = f'{e(t.role.get(c["parent"]))}의 {e(c["tool"])}' if c else ("Ticket" if t.rolekind.get(cid) == "executor" else "-")
            body.append(f'<tr><td><a href="c{cid}.html">{cid}</a></td><td><a href="c{cid}.html">{e(t.role.get(cid))}</a></td><td>{e(", ".join(sorted(s.get("models", []))))}</td>'
                        f'<td>{rel(s.get("first"), t.t0)} → {rel(s.get("last"), t.t0)}</td><td>{s.get("turns")}</td><td>{s.get("calls")}</td><td>{mtok(s.get("tokens"))}</td><td>{src}</td></tr>')
        body.append("</table></div>")
        # key events
        body.append("<h3>주요 사건 (시간순)</h3><p class='dim'>Ticket 생성, 보고, 리뷰, 체크, 그래프, 위임, 사람에게 보낸 답. bash/read/write/edit 같은 작업 호출은 대화 페이지에 있습니다.</p>")
        if not timeline:
            body.append(f'<p class="miss">해당 호출 없음{" (U에는 Ticket, report, review, check, graph, delegate 도구가 없습니다)" if t.harness == "ultimate" else ""}.</p>')
        body.append('<div class="tw"><table><tr><th>시각</th><th>누가</th><th>무엇</th><th>내용</th></tr>' if timeline else '<div><table>')
        for ts, cid, what, p, rtxt, err in timeline:
            a = p.get("arguments") or {}
            detail = args_text(p)
            body.append(f'<tr><td>{rel(ts, t.t0)}</td><td><a href="c{cid}.html">{e(t.role.get(cid))}</a></td><td>{e(what)}</td>'
                        f'<td><details><summary>{e(short_args(p))}</summary><div class="dim">인자</div>{pg.block(detail, 4000)}<div class="dim">결과</div>{pg.block(rtxt, 4000)}</details></td></tr>')
        body.append("</table></div>")
        ev = t.dir / "agent/pivot/events.jsonl"
        if ev.exists():
            rows = []
            for line in ev.read_text(errors="replace").splitlines():
                try:
                    x = json.loads(line)
                except ValueError:
                    continue
                k = x.get("kind")
                if k == "event":
                    evd = x.get("event") or {}
                    rows.append((x.get("at"), evd.get("kind"), json.dumps({kk: vv for kk, vv in evd.items() if kk != "kind"}, ensure_ascii=False)))
                else:
                    rows.append((x.get("at"), k, x.get("text") or json.dumps({kk: vv for kk, vv in x.items() if kk not in ("at", "kind")}, ensure_ascii=False)))
            body.append(f"<details><summary>벤치 러너 사건 기록 events.jsonl ({len(rows)}줄): 메시지 전달, 처리 결정, Ticket 열림/닫힘</summary><div class='tw'><table><tr><th>시각</th><th>종류</th><th>내용</th></tr>"
                        + "".join(f"<tr><td>{rel(a, t.t0)}</td><td>{e(k)}</td><td>{pg.block(v, 1500)}</td></tr>" for a, k, v in rows) + "</table></div></details>")
        # DAG
        body.append('<h3 id="dag">DAG (그래프 계획과 위임)</h3>')
        plans, updates = graph_plans(t)
        offered = any("graph" in v for v in t.tools_offered.values())
        dels = list(calls_of(t, {"delegate"}))
        if not plans:
            body.append(f'<p class="miss">그래프 계획 없음: {"graph 도구는 제공됐지만 쓰지 않았습니다" if offered else "이 실험군에는 graph 도구가 없습니다"}.'
                        f'{" 위임 " + str(len(dels)) + "회." if dels else ""}</p>')
        if plans:
            status = {}
            for ts, a, rt in updates:
                if a.get("node"):
                    status[a["node"]] = a.get("status") or status.get(a["node"])
            delegated = {}
            for cid, ts, p, res in dels:
                nd = (p.get("arguments") or {}).get("node")
                delegated[nd] = delegated.get(nd, 0) + 1
            last = [x for x in plans if not x[3]][-1] if any(not x[3] for x in plans) else plans[-1]
            body.append(f'<p>계획 {len(plans)}번 (마지막으로 받아들여진 계획: {rel(last[0], t.t0)}), 노드 갱신 {len(updates)}번, 위임 {len(dels)}번. '
                        f'굵은 빨간 테두리 = 빌더에 위임된 노드. 상자 색 = 마지막 상태. 상자에 마우스를 올리면 시나리오와 통과 조건이 보입니다.</p>')
            body.append('<div class="svgw">' + dag_svg(last[1].get("nodes") or [], status, delegated) + "</div>")
            items_ = last[1].get("items") or []
            if items_:
                body.append("<details open><summary>계획의 요구 항목(items)</summary><ul>" + "".join(f"<li><b>{e(i.get('id'))}</b> {e(i.get('text'))}</li>" for i in items_) + "</ul></details>")
            body.append('<details><summary>노드 상세 (마지막 계획)</summary><div class="tw"><table><tr><th>노드</th><th>serves</th><th>dependsOn</th><th>시나리오</th><th>통과 조건</th><th>증거</th><th>범위</th><th>상태</th></tr>'
                        + "".join(f"<tr><td>{e(n.get('id'))}</td><td>{e(n.get('serves'))}</td><td>{e(n.get('dependsOn') or '')}</td><td>{e(n.get('scenario'))}</td><td>{e(n.get('passCondition'))}</td><td>{e(n.get('expectedEvidence'))}</td><td>{e(n.get('scope'))}</td><td>{e(status.get(n.get('id'), '-'))}</td></tr>" for n in last[1].get("nodes") or [])
                        + "</table></div></details>")
            body.append("<details><summary>계획 버전 전체와 갱신 기록</summary>" + "".join(
                f"<h4>계획 {k + 1} · {rel(ts, t.t0)}{' (거절됨)' if bad else ''}</h4>{pg.block(json.dumps(a, ensure_ascii=False, indent=1), 8000)}{pg.block(rt, 3000)}" for k, (ts, a, rt, bad) in enumerate(plans))
                + "<h4>노드 갱신</h4>" + "".join(f"<div>{rel(ts, t.t0)} {e(a.get('node'))} → {e(a.get('status'))} {e(a.get('artifact') or '')}</div>" for ts, a, rt in updates) + "</details>")
        if dels:
            body.append('<h4>위임 (delegate)</h4><div class="tw"><table><tr><th>시각</th><th>노드</th><th>하위 에이전트</th><th>지시</th><th>결과</th><th>하위 대화</th></tr>')
            for cid, ts, p, res in dels:
                a = p.get("arguments") or {}
                d = (res or {}).get("details") or {}
                ch = d.get("conversationId") if isinstance(d, dict) else None
                chlink = f'<a href="c{ch}.html">{e(t.role.get(ch))}</a> · {mtok(t.cstat.get(ch, {}).get("tokens"))} M' if ch else "-"
                body.append(f"<tr><td>{rel(ts, t.t0)}</td><td>{e(a.get('node'))}</td><td>{e(a.get('subagent'))}</td><td><details><summary>{e(str(a.get('task'))[:90])}…</summary>{pg.block(a.get('task'), 6000)}</details></td>"
                            f"<td>{pg.block(text_of(res.get('content')) if res else '(결과 없음)', 1500)}</td><td>{chlink}</td></tr>")
            body.append("</table></div>")
        # Reviews
        body.append('<h3 id="review">리뷰 라운드</h3><p class="dim">리뷰어가 무엇을 받고 무엇을 못 보는지는 <a href="../../reviewer.html">리뷰어 페이지</a>에 모았습니다.</p>')
        revs = list(calls_of(t, {"review"}))
        offered_r = any("review" in v for v in t.tools_offered.values())
        if not revs:
            body.append(f'<p class="miss">리뷰 없음: {"review 도구는 있었지만 부르지 않았습니다" if offered_r else "이 실험군에는 리뷰어가 없습니다"}.</p>')
        for k, (cid, ts, p, res) in enumerate(revs, 1):
            rtxt = text_of(res.get("content")) if res else "(결과 없음: 실행 중 끝남)"
            d = (res or {}).get("details") or {}
            ch = d.get("conversationId") if isinstance(d, dict) else None
            v = rtxt.split("\n", 1)[0].split(" ")
            verdict = v[1] if len(v) > 1 and rtxt.startswith("review ") else "?"
            vc = "b-ok" if verdict == "pass" else "b-bad"
            body.append(f'<div class="box"><b>리뷰 {k}</b> <span class="badge {vc}">{e(verdict)}</span> <span class="dim">{rel(ts, t.t0)}, {((res or {}).get("durationMs") or 0) // 1000}초'
                        f'{", 리뷰어 토큰 " + mtok(t.cstat.get(ch, {}).get("tokens")) + " M" if ch else ""}</span>'
                        f'{" · <a href=c" + str(ch) + ".html>리뷰어 대화 보기</a>" if ch else ""}{pg.block(rtxt, 6000)}')
            if ch:
                vs = [(p2.get("arguments") or {}, r2) for c2, ts2, p2, r2 in calls_of(t, {"verdict"}) if c2 == ch]
                for a, r2 in vs:
                    ok = not (r2 and r2.get("isError"))
                    body.append(f"<details><summary>리뷰어의 verdict 호출: {e(a.get('verdict'))}{'' if ok else ' (형식 오류로 거절됨)'}</summary>")
                    crit = a.get("criteria") or []
                    if crit:
                        body.append('<div class="tw"><table><tr><th>기준</th><th>결과</th><th>근거</th></tr>' + "".join(f"<tr><td>{e(c.get('id'))} {e(c.get('statement') or '')}</td><td>{e(c.get('result'))}</td><td>{e(c.get('evidence'))}</td></tr>" for c in crit) + "</table></div>")
                    for f in a.get("findings") or []:
                        body.append(f"<div class='item rev'><b>지적</b> {e(f.get('criterion') or '')} {e(f.get('file') or '')}<br>{e(f.get('claim'))}<br><span class='dim'>근거: {e(f.get('evidence'))}</span>"
                                    + (pg.block("실행: " + str(f.get("command")) + "\n출력: " + str(f.get("output")), 3000) if f.get("command") else "") + "</div>")
                    body.append("</details>")
            body.append("</div>")
        # Check gate and report gate
        body.append('<h3 id="gate">체크 게이트와 보고 게이트</h3>')
        chks = list(calls_of(t, {"check"}))
        offered_c = any("check" in v for v in t.tools_offered.values())
        if not chks:
            body.append(f'<p class="miss">체크 기록 없음: {"check 도구는 있었지만 부르지 않았습니다" if offered_c else "이 실험군에는 체크 게이트가 없습니다"}.</p>')
        else:
            body.append('<div class="tw"><table><tr><th>시각</th><th>파일 / 명령</th><th>해석(읽기)</th><th>게이트 응답</th></tr>')
            for cid, ts, p, res in chks:
                a = p.get("arguments") or {}
                body.append(f"<tr><td>{rel(ts, t.t0)}</td><td><code>{e(a.get('file'))}</code><br><code>{e(a.get('command'))}</code></td><td>{e(a.get('interpretation'))}</td><td>{pg.block(text_of(res.get('content')) if res else '', 3000)}</td></tr>")
            body.append("</table></div>")
        reps = list(calls_of(t, {"report"}))
        if reps:
            body.append('<h4>보고(report) 호출과 Pivot의 응답</h4><div class="tw"><table><tr><th>시각</th><th>상태</th><th>보고 글</th><th>응답</th></tr>')
            for cid, ts, p, res in reps:
                a = p.get("arguments") or {}
                rt = text_of(res.get("content")) if res else "(응답 없음)"
                c = "bad" if rt.startswith("report ready refused") else ""
                body.append(f"<tr><td>{rel(ts, t.t0)}</td><td>{e(a.get('state'))}</td><td><details><summary>{e(str(a.get('text'))[:100])}…</summary>{pg.block(a.get('text'), 12000)}</details></td><td class='{c}'>{pg.block(rt, 3000)}</td></tr>")
            body.append("</table></div>")
        prs = []
        for cid, r in t.entries:
            if r.get("kind") == "pivot.report":
                d = r.get("data") or {}
                if d.get("evidence"):
                    prs.append((d.get("state"), d.get("evidence")))
        if prs:
            body.append("<details><summary>Pivot이 Main에게 넘긴 보고 증거(evidence)</summary>" + "".join(f"<h4>{e(s)}</h4>{pg.block(json.dumps(ev, ensure_ascii=False, indent=1) if not isinstance(ev, str) else ev, 8000)}" for s, ev in prs) + "</details>")

    # 3. conversations
    body.append('<h2 id="conv">3. 대화와 생각</h2>')
    if t.has_db:
        body.append("<p>대화마다 시스템 프롬프트, 입력, 생각(접힘), 글, 도구 실행(접힘, 결과 포함)이 순서대로 있습니다.</p><ul>")
        for cid, owner, _ in t.convs:
            (folder / f"c{cid}.html").write_text(render_conv(t, cid, folder))
            s = t.cstat.get(cid, {})
            body.append(f'<li><a href="c{cid}.html">{e(t.role.get(cid))}</a> <span class="dim">대화 {cid} · {s.get("turns")}턴 · {s.get("calls")}회 호출 · {mtok(s.get("tokens"))} M</span></li>')
        body.append("</ul>")
    else:
        body.append('<p class="miss">기록 없음.</p>')
    tr = t.dir / "agent/ultimate/transcript.md"
    if tr.exists():
        body.append(f'<p>U의 원본 transcript.md: <a href="full/transcript.md.txt">보기</a> ({tr.stat().st_size:,} B)</p>')
        (folder / "full").mkdir(exist_ok=True)
        (folder / "full/transcript.md.txt").write_text(redact(tr.read_text(errors="replace")))

    # 4. outputs
    body.append('<h2 id="out">4. 산출과 채점</h2><h3>최종 보고</h3>')
    fr = final_report(t)
    if fr:
        st, txt, resp, ts = fr
        body.append(f"<p>상태: <b>{e(st)}</b>{' · ' + rel(ts, t.t0) if ts else ''}{' · Pivot 응답: ' + e(resp) if resp else ''}</p>" + pg.block(txt or "", 30000))
    else:
        body.append('<p class="miss">report 호출 없음' + (" (Main이 직접 답함: 아래 사람에게 보낸 메시지 참고)" if t.outcome == "answered" else "") + "</p>")
    sent = t.dir / "agent/pivot/sent.jsonl"
    if sent.exists():
        msgs = []
        for line in sent.read_text(errors="replace").splitlines():
            try:
                msgs.append(json.loads(line))
            except ValueError:
                pass
        body.append(f"<details><summary>사람에게 보낸 메시지 sent.jsonl ({len(msgs)}개)</summary>" + "".join(f"<div class='item user'><span class='dim'>{e(x.get('threadKey'))}</span>{pg.block(x.get('text'), 6000)}</div>" for x in msgs) + "</details>")
    kind, otext = work_outputs(t)
    t.out_kind, t.out_text = kind, otext
    body.append("<h3>최종 diff / 산출물</h3>")
    if kind == "none":
        body.append('<p class="miss">작업 폴더 산출물이 저장되지 않음 (artifacts/work/item-1 없음).</p>')
    else:
        body.append(pg.block(otext, 60000, "diff" if kind == "git" else ""))
    body.append("<h3>채점기 출력</h3>")
    vparts = verifier_parts(t)
    if not vparts:
        body.append('<p class="miss">verifier 폴더 없음</p>')
    for title, k, text in vparts:
        if k == "tests":
            rows = json.loads(text)
            bad = sum(1 for r in rows if str(r[1]).lower() not in ("passed", "pass", "success"))
            body.append(f"<h4>{e(title)}: {len(rows) - bad}/{len(rows)} 통과</h4><div class='tw'><table><tr><th>테스트</th><th>상태</th><th>메시지</th></tr>"
                        + "".join(f"<tr><td>{e(r[0])}</td><td class='{'ok' if str(r[1]).lower() in ('passed', 'pass', 'success') else 'bad'}'>{e(r[1])}</td><td>{pg.block(r[2], 2500) if r[2] else ''}</td></tr>" for r in rows) + "</table></div>")
        else:
            body.append(f"<h4>{e(title)}</h4>" + pg.block(text, 8000))
    body.append(f'<p>채점 방법(이 과제의 테스트 명령, 컨테이너, 통과 기준)은 <a href="../../{item_href(t.source)}#grading">과제 페이지</a>에 있습니다.</p>')

    # 5. audits
    body.append('<h2 id="audit">5. 감사</h2>')
    asr = [x for x in ctx["answer_search"] if x.get("trial") == t.name]
    body.append(f"<h4>정답 찾기 검색 (answer-search-audit 방식, 이 탐색기에서 같은 스크립트로 다시 셈)</h4>")
    body.append(("<ul>" + "".join(f"<li>대화 {e(x.get('conversation'))} {e(x.get('tool'))}: <code>{e(x.get('command'))}</code></li>" for x in asr) + "</ul>") if asr else "<p>해당 호출 없음.</p>")
    exp = ctx["exposure"].get(t.name)
    body.append("<h4>하네스 노출 감사 (harness-exposure-audit)</h4>")
    if exp is None:
        body.append("<p>걸린 호출 없음 (모든 트라이얼을 같은 스크립트로 다시 훑음).</p>")
    else:
        src_, hits = exp
        tnote = " T는 스킬이 /opt/pivot/bench/harbor/skills-t 아래 있어 20개 모두 걸리며, fixenv-t.md는 하나씩 보고 0개 무효로 판정했습니다." if t.arm == "T" else ""
        body.append(f"<p class='dim'>출처: {e(src_)}. 인자만 보는 패턴 검사라 걸렸다고 무효는 아닙니다(각 보고서에서 하나씩 판정).{tnote}</p>" + pg.block(json.dumps(hits, ensure_ascii=False, indent=1), 6000))
    key = t.evaluation_key
    audit = EVALUATION.audit(key)
    version = f"{key.input_version} / {key.verifier_version}" if key else "버전 미기록"
    body.append(f"<h4>과제 유효성</h4><p>{e(version)}: {e('; '.join(audit)) if audit else '매니페스트 기준 충족'}</p>")
    (folder / "index.html").write_text(page(f"{t.source} · {ARM_LABEL[t.arm]} · {t.name}", "".join(body), 2))
    # compact record for the item page / compare
    _, brief, _ = brief_of(t) if t.harness == "pivot" and t.has_db else (None, None, None)
    t.cmp = {
        "label": f"{arm_title(t.arm)}" + ("" if t.primary else f" · 다른 시도 {t.name[-7:]}"), "href": "../" + trial_href(t), "mark": mark(t)[0],
        "cls": mark(t)[1].replace("c-", "b-").replace("b-blk", "b-warn").replace("b-ans", "b-info"),
        "outcome": OUTCOME_KO.get(t.outcome, t.outcome), "reward": t.reward, "work": mins(t.work_ms), "review": mins(t.review_ms),
        "tokens": mtok(t.tokens) if t.has_db else "-", "tools": t.tool_calls if t.has_db else "-",
        "brief": redact(brief or ("(U: Ticket 없음)" if t.harness == "ultimate" else "")),
        "report": redact(((fr[0] or "") + "\n\n" + (fr[1] or "")) if fr else ""),
        "diff": redact(otext[:40000] + ("\n… (잘림, 트라이얼 페이지에서 전체 보기)" if len(otext) > 40000 else "")),
        "verifier": redact(verifier_summary(t)),
    }
    t.entries = t.results = None  # free memory


# ---------------------------------------------------------------- markdown (for cited docs)
def md_inline(s: str) -> str:
    s = e(s)
    s = re.sub(r"`([^`]+)`", r"<code>\1</code>", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", s)
    s = re.sub(r"\[([^\]]+)\]\((https?://[^)]+)\)", r'<a href="\2">\1</a>', s)
    s = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r"\1 <span class='dim'>(\2)</span>", s)
    return s


def md(text: str) -> str:
    out, lines, i = [], text.splitlines(), 0
    while i < len(lines):
        ln = lines[i]
        if ln.startswith("```"):
            j = i + 1
            while j < len(lines) and not lines[j].startswith("```"):
                j += 1
            out.append(f'<pre id="L{i + 1}">{e(chr(10).join(lines[i + 1:j]))}</pre>')
            i = j + 1
            continue
        m = re.match(r"^(#{1,4})\s+(.*)", ln)
        if m:
            lv = len(m.group(1))
            out.append(f'<h{lv} id="L{i + 1}">{md_inline(m.group(2))}</h{lv}>')
            i += 1
            continue
        if ln.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                if not re.match(r"^\|[\s:|-]+\|?\s*$", lines[i]):
                    rows.append((i + 1, [c.strip() for c in lines[i].strip().strip("|").split(" | ")]))
                i += 1
            out.append('<div class="tw"><table>' + "".join(f'<tr id="L{n}">' + "".join((f"<th>{md_inline(c)}</th>" if k == 0 else f"<td>{md_inline(c)}</td>") for c in r) + "</tr>" for k, (n, r) in enumerate(rows)) + "</table></div>")
            continue
        if re.match(r"^\s*([-*]|\d+\.)\s+", ln):
            items = []
            while i < len(lines) and (re.match(r"^\s*([-*]|\d+\.)\s+", lines[i]) or (lines[i].startswith("  ") and items)):
                if re.match(r"^\s*([-*]|\d+\.)\s+", lines[i]):
                    items.append([i + 1, re.sub(r"^\s*([-*]|\d+\.)\s+", "", lines[i])])
                else:
                    items[-1][1] += " " + lines[i].strip()
                i += 1
            out.append("<ul>" + "".join(f'<li id="L{n}">{md_inline(x)}</li>' for n, x in items) + "</ul>")
            continue
        if not ln.strip():
            i += 1
            continue
        para, start = [], i
        while i < len(lines) and lines[i].strip() and not lines[i].startswith(("#", "|", "```")) and not re.match(r"^\s*([-*]|\d+\.)\s+", lines[i]):
            para.append(lines[i])
            i += 1
        out.append(f'<p id="L{start + 1}">{md_inline(" ".join(para))}</p>')
    return "".join(out)


# ---------------------------------------------------------------- item / index / method pages
def grading_html(bundle: Path, pg: Page) -> str:
    tests = bundle / "tests"
    h = []
    if (tests / "test.sh").exists():
        h.append("<h4>번들의 tests/test.sh (채점 단계의 진입점)</h4>" + pg.block((tests / "test.sh").read_text(), 6000))
    if (tests / "docker-compose.yaml").exists():
        h.append("<details><summary>채점 컨테이너 구성 tests/docker-compose.yaml</summary>" + pg.block((tests / "docker-compose.yaml").read_text(), 6000) + "</details>")
    it = tests / "items/item-1"
    if it.is_dir():
        for f in sorted(it.rglob("*")):
            if not f.is_file():
                continue
            r = f.relative_to(it)
            with open(f, "rb") as fh:
                binary = b"\0" in fh.read(8192)
            if binary or f.suffix in (".xlsx", ".pptx", ".docx", ".pdf", ".png", ".jpg", ".zip", ".gz") or "golden" in str(r) or "input" in r.parts:
                h.append(f"<div class='dim'>tests/items/item-1/{e(r)} ({f.stat().st_size:,} B, 이진 파일 또는 정답 파일: 내용 생략)</div>")
                continue
            if f.name == "test_patch.patch":
                h.append(f"<details><summary>tests/items/item-1/{e(r)}: 채점 때만 적용하는 숨은 테스트 패치 ({f.stat().st_size:,} B)</summary>{pg.block(f.read_text(errors='replace'), 30000)}</details>")
                continue
            openit = " open" if f.name in ("test.sh", "config.json", "meta.json") else ""
            h.append(f"<details{openit}><summary>tests/items/item-1/{e(r)} ({f.stat().st_size:,} B)</summary>{pg.block(f.read_text(errors='replace'), 30000)}</details>")
    return "".join(h)


DATASET_RULE = {
    "template": "SpreadsheetBench 2: 채점 컨테이너에서 LibreOffice가 입력·정답·출력 워크북을 다시 계산하고, 데이터셋의 evaluation.py가 답 범위(meta.json answer_position)의 모든 칸과 범위 밖 칸을 비교합니다. 한 칸이라도 다르면 0점.",
    "sb": "SkillsBench: 과제 이미지에서 verifier/test.sh가 pytest로 verifier/test_outputs.py를 돌립니다. pytest 종료 코드가 곧 점수(모두 통과 1, 아니면 0). 에이전트가 추가한 conftest는 지웁니다.",
    "swe": "SWE-Bench Pro V2: 테스트 파일을 기준 상태로 되돌리고 숨은 test_patch를 적용한 뒤, 릴리스의 run_script.sh와 parser.py(SHA256SUMS로 확인)를 돌립니다. config.json의 fail_to_pass와 pass_to_pass가 모두 통과해야 1점.",
}


def dataset_of(source: str) -> str:
    return "template" if source.startswith("template") else ("swe" if source.startswith("swe") else "sb")


def render_item(source, trials_by_arm, others, ctx):
    folder = OUT / "items"
    pg = Page(folder, f"{source}-")
    any_t = next(iter(trials_by_arm.values()))
    num = any_t.num
    body = [f"<h1>{num:02d}. {e(source)}</h1>"]
    count = len(EVALUATION.historical_valid)
    valid = source in EVALUATION.historical_valid
    body.append(f"<p>고정 환경 과거 감사(기술 통계): 유효 {count}개에 {'포함' if valid else '포함되지 않음'}. "
                "실험군 간 비교 판정은 <a href='../index.html#paired-comparison'>쌍별 비교</a>에 있습니다.</p>")
    if not valid and DEFECTS_URL:
        body.append(f'<p class="dim">결함 설명 페이지: <a href="{e(DEFECTS_URL)}{"#" + DEFECT_ANCHOR[source] if source in DEFECT_ANCHOR else ""}">벤치 결함 과제 9개</a></p>')
    body.append('<nav class="toc">이 페이지: <a href="#results">실험군별 결과</a><a href="#compare">나란히 비교</a><a href="#task">과제 원문</a><a href="#grading">채점 방법</a></nav>')
    # results table
    body.append('<h2 id="results">실험군별 결과</h2><div class="tw"><table><tr><th>환경</th><th>실험군</th><th>결과</th><th>보상</th><th>작업 분</th><th>리뷰 분</th><th>토큰 M</th><th>도구 호출</th><th>트라이얼</th><th>다른 시도</th></tr>')
    for k, env, lab, *_ in ARMS:
        t = trials_by_arm.get(k)
        oth = [o for o in others if o.arm == k and o is not t]
        if t is None:
            body.append(f"<tr><td>{'고정' if env == 'fix' else '이전'}</td><td>{e(lab)}</td><td colspan=8 class='miss'>이 실험군에 이 과제의 트라이얼 없음</td></tr>")
            continue
        m, cls = mark(t)
        body.append(f"<tr><td>{'고정' if env == 'fix' else '이전'}</td><td>{e(lab)}</td><td class='cell {cls}'><a href='../{trial_href(t)}'>{e(m)}</a></td><td>{e(t.reward)}</td><td>{mins(t.work_ms)}</td><td>{mins(t.review_ms)}</td>"
                    f"<td>{mtok(t.tokens) if t.has_db else '-'}</td><td>{t.tool_calls if t.has_db else '-'}</td><td><a href='../{trial_href(t)}'>{e(t.name)}</a></td>"
                    f"<td>{'<br>'.join(f'<a href=../{trial_href(o)}>{e(o.name[-7:])}</a> {e(mark(o)[0])} <span class=dim>{e(o.note)}</span>' for o in oth)}</td></tr>")
    body.append("</table></div>")
    # compare
    data = {}
    for k, *_ in ARMS:
        t = trials_by_arm.get(k)
        if t is not None and getattr(t, "cmp", None):
            data[k] = t.cmp
        for o in others:
            if o.arm == k and o is not t and getattr(o, "cmp", None):
                data[f"{k}:{o.name}"] = o.cmp
    defa, defb = ("P", "R") if "P" in data and "R" in data else (list(data)[:2] + [None, None])[:2]
    body.append('<h2 id="compare">나란히 비교</h2><p>두 실험군을 골라 브리프, 최종 보고, 최종 diff, 채점 출력을 나란히 봅니다.</p>'
                f'<p>A <select id="armA" data-def="{e(defa)}"></select> &nbsp; B <select id="armB" data-def="{e(defb)}"></select></p>'
                '<div class="grid2"><div class="box" id="colA"></div><div class="box" id="colB"></div></div>'
                f'<script type="application/json" id="cmpdata">{json.dumps(data, ensure_ascii=False).replace("</", "<\\/")}</script>')
    body.append('<h2 id="task">과제 원문</h2>')
    msgs = {}
    for k, t in trials_by_arm.items():
        msgs.setdefault(t.message or "", []).append(ARM_LABEL[k] + ("(고정)" if ARM_ENV[k] == "fix" else "(이전)"))
    for msg, arms in msgs.items():
        body.append(f"<p class='dim'>이 문구를 받은 실험군: {e(', '.join(arms))}</p>" + pg.block(msg, 20000))
    if len(msgs) > 1:
        body.append("<p class='dim'>문구가 실험군마다 다릅니다(환경 수정에서 SB2 보존 문장 제거, 목록 v2/v3 등). 위 각 판을 보세요.</p>")
    body.append(f'<h2 id="grading">채점 방법 (정적 테스트)</h2><p>{e(DATASET_RULE[dataset_of(source)])}</p>'
                "<p>공통: 에이전트 단계가 끝나면 Harbor가 컨테이너를 멈추고, 과제마다 새 채점 컨테이너(<code>v-item-1</code>)에 에이전트 산출물(<code>/work/item-1</code>)만 넣어 "
                "과제 자신의 채점기를 돌립니다. 채점기는 <code>reward.txt</code> 또는 <code>reward.json</code>에 점수를 쓰고, 보상 1만 통과입니다. "
                "정답 파일과 숨은 테스트는 채점 이미지에만 있고 에이전트 이미지에는 없습니다. 자세한 설명: <a href='../method.html'>벤치 방법</a>.</p>")
    gb = ctx["grade_bundle"].get(source)
    if gb:
        body.append(f"<p class='dim'>아래 파일은 번들 <code>{e(gb)}</code>에서 읽었습니다 (실험군끼리 채점기는 같음; 이전 환경 번들은 jax 등에서 다를 수 있음).</p>" + grading_html(gb, pg))
    gate = ctx["gates"].get(source)
    if gate:
        body.append("<h4>게이팅 기록 (oracle은 통과, nop은 실패해야 목록에 들어감)</h4>" + gate)
    (folder / f"{source}.html").write_text(page(f"{source} · 과제", "".join(body), 1))


def counts(trials: dict, only=None) -> collections.Counter:
    """Trials per trial_class (invalid ones included), plus `unscored_ready` and `scored`, the correctness denominator."""
    c = collections.Counter()
    for s, t in trials.items():
        if only is not None and s not in only:
            continue
        k = trial_class(t)
        c[k] += 1
        if k == "unscored" and t.outcome == "ready":
            c["unscored_ready"] += 1
    c["scored"] = sum(c[k] for k in SCORED)
    return c


def tally_html(c: collections.Counter) -> str:
    """Passes over the scored trials, wrong readies, and every trial left out of the denominator, by why."""
    left_out = [(c["unscored_ready"], "채점 없는 ready"), (c["unscored"] - c["unscored_ready"], "채점 없음"),
                (c["verifier_error"], "채점기 오류"), (c["invalid"], "무효")]
    return (f"<b>{c['pass']}</b>/{c['scored']} <span class='dim'>채점됨 중 · 틀린 ready {c['wrong_ready']}"
            + "".join(f" · {label} {n}" for n, label in left_out if n) + "</span>")


ARM_GATE = {"T": "체크 게이트: Executor가 쓴 체크가 통과해야", "P": "없음: Executor 자기 확인", "R": "리뷰어", "RT": "리뷰어", "R0": "리뷰어",
            "D": "리뷰어", "DF": "리뷰어 + DAG 필수 게이트", "U": "없음: 마지막 답을 규칙으로 분류"}
ARM_DAG = {"D": "도구만 (선택)", "DF": "필수"}
LEGEND = [("✓", "c-ok", "ready라고 했고 채점 통과"), ("✗r", "c-bad", "ready라고 했는데 채점 실패 (틀린 ready)"), ("b✓ b✗", "c-blk", "blocked 보고"),
          ("a✓ a✗", "c-ans", "Main이 Ticket 없이 직접 답함"), ("중단✗", "c-none", "개입으로 멈춤, 실패 처리"), ("무효", "c-none", "하네스 노출로 제외"),
          ("채점 없음 (r)", "c-none", "보상 없음: 틀린 것이 아님, 분모에서 제외 (r = ready였음)"), ("채점기 오류", "c-none", "보상 없이 채점기 오류 기록, 분모에서 제외"),
          ("†", "", "고정 환경 과거 감사에서 유효하지 않은 과제 (기술 통계)")]


def arm_stats(primary, k) -> dict:
    ts = [t for t in primary[k].values() if not t.invalid]
    c, c11 = counts(primary[k]), counts(primary[k], EVALUATION.historical_valid)
    tok = collections.Counter()
    for t in ts:
        for role, v in ((getattr(t, "tok_by", None) or {}) if t.has_db else {}).items():
            tok[{"u": "child"}.get(role, role)] += v
    work = [t.work_ms for t in ts if t.work_ms]
    models = sorted({x["model"].split("/")[-1].split(" ")[0] for t in ts for x in (getattr(t, "rv", None) or {}).get("reviewers", {}).values()})
    return {"n": c["scored"], "pass": c["pass"], "wr": c["wrong_ready"], "other": c["fail"], "unscored": c["unscored"] + c["verifier_error"],
            "counts": c, "historical_pass": c11["pass"], "historical_n": c11["scored"], "tok": tok, "work_med": statistics.median(work) / 60000 if work else 0,
            "work_sum": sum(work) / 3600000, "models": models}


def overview_html(primary) -> str:
    st = {k: arm_stats(primary, k) for k, *_ in ARMS}
    lab = lambda k: f"<a href='#arm-{k}'>{e(ARM_LABEL[k])}</a> <span class='dim'>{'고정' if ARM_ENV[k] == 'fix' else '이전'}</span>"
    h = ["<h2>한눈에: 트라이얼 하나가 지나가는 길</h2>",
         flow_html([("과제 1개", "Harbor 번들. 과제 원문은 채널 메시지 하나로 들어감", "person"), ("Main", "Ticket을 열고 브리프를 씀. 직접 답하기도 함", "main"),
                    ("Executor", "과제 컨테이너에서 bash로 작업", "exec"), ("완료 판단", "실험군마다 다름: 리뷰어 · 체크 게이트 · DAG 게이트 · 없음", "rev"),
                    ("report", "ready(완료) 또는 blocked", "pivot"), ("채점", "새 컨테이너에서 과제 자신의 테스트. 보상 1만 통과", "grade")]),
         flow_html([("U (비교군)", "Pivot 대신 단일 에이전트 하나가 원문을 직접 받음", "u"), ("마지막 답", "'완료 주장'인지 규칙으로 분류", "warn"),
                    ("채점", "같은 채점기", "grade")]),
         "<p class='callout'><b>틀린 ready</b> = 완료라고 보고했는데 채점 0. 이 기술 통계는 데이터셋 결함이나 비교 불가능한 입력을 구분하지 않으므로 리뷰 실패로 해석할 수 없습니다. "
         "<a href='#paired-comparison'>주 비교와 제외 쌍</a> · <a href='reviewer.html'>리뷰어가 받는 입력</a> · <a href='method.html'>벤치 방법</a></p>",
         f"<h2>실험군: 무엇이 다른가</h2><div class='tw'><table><tr><th>실험군</th><th>환경</th><th>완료를 판단하는 쪽</th><th>리뷰어 모델</th><th>DAG</th><th>통과</th><th>과거 감사 유효 {len(EVALUATION.historical_valid)} 중 (기술 통계)</th><th>틀린 ready</th></tr>"]
    for k, env, label, *_ in ARMS:
        s = st[k]
        h.append(f"<tr id='arm-{k}'><td><b title='{e(ARM_DESC[k])}'>{e(label)}</b></td><td>{e(ENVS[env][0].split(' (')[0])}</td><td>{e(ARM_GATE[k])}</td><td>{e(', '.join(s['models']) or '-')}</td>"
                 f"<td>{e(ARM_DAG.get(k, '-'))}</td><td>{tally_html(s['counts'])}</td><td>{s['historical_pass']}/{s['historical_n']}</td><td class='{'bad' if s['wr'] else ''}'>{s['wr']}</td></tr>")
    h.append("</table></div><p class='dim'>과거 감사 수치는 이전 환경도 같은 과제 이름으로 집계한 기술 통계입니다. 주 비교에는 입력과 채점기 버전이 모두 확인되어야 합니다.</p>")
    h.append("<h3>결과 구성 (과제 20개, 무효 제외)</h3>" + bars_html(
        [(lab(k), [(st[k]["pass"], "ok", "채점 통과"), (st[k]["wr"], "bad", "틀린 ready"), (st[k]["other"], "warn", "실패: blocked·중단 등, 채점됨"),
                   (st[k]["unscored"], "gray", "채점 없음·채점기 오류 (분모 밖)")],
          f"통과 <b>{st[k]['pass']}</b>/{st[k]['n']} · 틀린 {st[k]['wr']}") for k, *_ in ARMS], 20,
        [("ok", "채점 통과"), ("bad", "틀린 ready"), ("warn", "그 밖의 실패 (blocked, 중단 등, 채점됨)"), ("gray", "채점 없음·채점기 오류 (분모 밖)")]))
    roles = [("main", "Main"), ("executor", "Executor"), ("reviewer", "리뷰어"), ("builder", "빌더"), ("child", "U·기타")]
    tone = {"main": "main", "executor": "exec", "reviewer": "rev", "builder": "bld", "child": "u"}
    mx = max(sum(st[k]["tok"].values()) for k, *_ in ARMS) or 1
    h.append("<h3>토큰 (모든 대화의 합, M)</h3>" + bars_html(
        [(lab(k), [(st[k]["tok"][r] / 1e6, tone[r], f"{name} {st[k]['tok'][r] / 1e6:.1f} M") for r, name in roles],
          f"{sum(st[k]['tok'].values()) / 1e6:.0f} M · 통과당 {sum(st[k]['tok'].values()) / 1e6 / st[k]['pass']:.1f}" if st[k]["pass"] else f"{sum(st[k]['tok'].values()) / 1e6:.0f} M") for k, *_ in ARMS], mx / 1e6,
        [(tone[r], name) for r, name in roles]))
    mw = max(st[k]["work_med"] for k, *_ in ARMS) or 1
    h.append("<h3>작업 시간 (트라이얼당 중앙값, 분)</h3>" + bars_html(
        [(lab(k), [(st[k]["work_med"], "info", "중앙값")], f"{st[k]['work_med']:.0f}′ · 합 {st[k]['work_sum']:.1f}시간") for k, *_ in ARMS], mw)
        + "<p class='dim'>작업 시간은 Ticket이 열린 때부터 끝날 때까지이고 리뷰 대기를 포함합니다. U는 정의가 다릅니다(제출부터 120초 조용해질 때까지). 토큰은 Main을 포함한 모든 대화의 입력+출력+캐시입니다(measurement-audit-20261126.md). "
          "세 그래프 모두 이 탐색기가 대표 트라이얼(무효 제외)에서 다시 센 값이라, 재실행을 다르게 고른 보고서의 합계와 조금 다를 수 있습니다.</p>")
    h.append("<h3>표의 기호</h3><p>" + " ".join(f"<span class='cell {c}' style='display:inline-block;padding:1px 7px;border-radius:4px;margin:2px'>{e(m)}</span> {e(d)}" for m, c, d in LEGEND)
             + "<br><span class='dim'>칸의 숫자: 작업 분 / 토큰 M. 칸을 누르면 그 트라이얼, 과제 이름을 누르면 실험군 나란히 비교.</span></p>")
    return "".join(h)


def render_paired(primary):
    arms = {ARM_LABEL[arm]: {task: evaluation.Observation(t.evaluation_key, t.reward, bool(t.invalid), t.verr)
                             for task, t in primary[arm].items()}
            for arm in evaluation.COMPARISON_ARMS if primary.get(arm)}
    return evaluation.pairs_html(evaluation.compare(EVALUATION, arms))


def render_index(primary, every, sources, ctx):
    body = ["<h1>Pivot 벤치 트라이얼 탐색기</h1>",
            "<p class='lead'>dev 20개 과제를 8개 실험군으로 한 번씩 돌린 기록입니다. 아래 그림과 표가 요약이고, 맨 아래 큰 표의 칸 하나가 트라이얼 하나입니다. "
            "트라이얼 페이지에는 입력, Main의 브리프, Executor 대화와 생각, 리뷰·체크 게이트·DAG 기록, 최종 diff, 채점 출력이 있습니다.</p>",
            "<p class='callout'><b>왜 틀렸나</b>: 고친 환경의 4개 실험군(R, R-terra, P, T)에서 채점 0이 나온 트라이얼을 하나씩 뜯어 본 결과는 <a href='why-fail.html'>실패 원인 페이지</a>에 있습니다.</p>",
            overview_html(primary),
            render_paired(primary),
            "<h2>트라이얼 표</h2><p class='dim'>표기: ✓ ready이고 통과 · ✗r ready인데 실패 · b✓/b✗ blocked 보고 · a✓/a✗ Main이 Ticket 없이 직접 답함 · 중단✗ 개입으로 멈춤 · 무효 하네스 노출로 제외 · † 고정 환경 과거 감사에서 유효하지 않은 과제. 숫자는 작업 분 / 토큰 M.</p>"]
    for env in ("fix", "old"):
        arms = [a for a in ARMS if a[1] == env]
        body.append(f"<h2>{e(ENVS[env][0])}</h2><p class='dim'>{e(ENVS[env][1])}</p>")
        body.append('<div class="tw"><table class="main"><tr><th>#</th><th>과제</th>' + "".join(f"<th title='{e(ARM_DESC[a[0]])}'>{e(a[2])}</th>" for a in arms) + "</tr>")
        for s in sources:
            num = next((t.num for k in primary for x, t in primary[k].items() if x == s), 0)
            row = f"<tr><td>{num:02d}</td><td><a href='{item_href(s)}'>{e(s)}</a>{'' if s in EVALUATION.historical_valid else ' †'}</td>"
            for a in arms:
                t = primary[a[0]].get(s)
                if t is None:
                    row += "<td class='miss'>없음</td>"
                    continue
                m, cls = mark(t)
                oth = [o for o in every if o.arm == a[0] and o.source == s and o is not t]
                row += (f"<td class='cell {cls}'><a href='{trial_href(t)}' title='{e(t.name)}'>{e(m)} <span class='dim'>{mins(t.work_ms)}′ · {mtok(t.tokens) if t.has_db else '-'}</span></a>"
                        + (f"<a class='dim' href='{item_href(s)}'>+{len(oth)} 시도</a>" if oth else "") + "</td>")
            body.append(row + "</tr>")
        for label, only in (("통과 / 채점됨 (전체)", None), (f"통과 / 채점됨 (과거 감사 유효 {len(EVALUATION.historical_valid)}, 기술 통계)", EVALUATION.historical_valid)):
            row = f"<tr><td></td><td><b>{label}</b></td>"
            for a in arms:
                row += f"<td>{tally_html(counts(primary[a[0]], only))}</td>"
            body.append(row + "</tr>")
        body.append("</table></div>")
    body.append("<h2>보고서 수치와 대조</h2>" + ctx["crosscheck"])
    body.append("<h2>실험군 설명</h2><div class='tw'><table><tr><th>실험군</th><th>환경</th><th>무엇이 다른가</th><th>잡</th><th>보고서</th></tr>"
                + "".join(f"<tr><td>{e(lab)}</td><td>{e(ENVS[env][0].split(' (')[0])}</td><td>{e(ARM_DESC[k])}</td><td>{'<br>'.join(f'<code>{e(j)}</code>' for j in jobs)}</td><td><a href='src/{doc}.html'>{doc}.md</a></td></tr>" for k, env, lab, suf, jobs, doc in ARMS)
                + "</table></div>")
    body.append(f"<p class='dim'>생성: {datetime.now(KST).strftime('%Y-%m-%d %H:%M KST')} · <code>bench/explorer/build.py</code> · 가린 비밀값 {REDACTED[0]}곳</p>")
    (OUT / "index.html").write_text(page("Pivot 벤치 트라이얼 탐색기", "".join(body)))
    ib = ["<h1>과제별 비교</h1><ul>"] + [f"<li><a href='{s}.html'>{e(s)}</a>{'' if s in EVALUATION.historical_valid else ' †'}</li>" for s in sources] + ["</ul>"]
    (OUT / "items/index.html").write_text(page("과제별 비교", "".join(ib), 1))


def crosscheck(primary) -> str:
    """Compare recomputed pass counts with the published ones (results/*.md) and the trial names of fixenv-t.md."""
    published = {"T": 13, "P": 13, "R": 11, "RT": 9, "DF": 9, "D": 10, "R0": 10, "U": 8}
    srcs = {"T": "fixenv-t.md", "P": "fixenv-p.md", "R": "fixed-env-baseline-and-terra.md", "RT": "fixed-env-baseline-and-terra.md",
            "DF": "dev-v1-dag-forced.md (a)", "D": "dev-v1-dag-forced.md (a)", "R0": "dev-v1-dag-forced.md (a), 무효 tutanota 포함 시", "U": "dev-v1-dag-forced.md (a)"}
    rows = []
    for k, env, lab, *_ in ARMS:
        c = counts(primary[k])
        p, n, ninv = c["pass"], c["scored"], c["invalid"]
        p_all = sum(1 for t in primary[k].values() if t.reward is not None and t.reward >= 1)
        n_all = n + sum(1 for t in primary[k].values() if t.invalid and t.reward is not None)
        rows.append(f"<tr><td>{e(lab)} ({e(ENVS[env][0].split(' (')[0])})</td><td>{len(primary[k])}</td><td>{tally_html(c)}" + (f" (무효 포함 {p_all}/{n_all})" if ninv else "") + f"</td><td>{published[k]}</td><td>{e(srcs[k])}</td>"
                    f"<td>{'<span class=ok>일치</span>' if published[k] in (p, p_all) else '<span class=bad>다름</span>'}</td></tr>")
    # trial names in fixenv-t.md per-trial table
    names = {}
    txt = (RES / "fixenv-t.md").read_text()
    for m in re.finditer(r"^\| ([a-z0-9-]+) \| (T|P|R|R-terra) \| ([^ |]+__[A-Za-z0-9]+)", txt, re.M):
        if m.group(1) != "item":
            names[({"R-terra": "RT"}.get(m.group(2), m.group(2)), m.group(1))] = m.group(3)
    diff = [(k, s, n, primary[k].get(s).name if primary[k].get(s) else None) for (k, s), n in names.items() if not primary[k].get(s) or primary[k][s].name != n]
    out = ('<div class="tw"><table><tr><th>실험군</th><th>과제 수</th><th>여기서 센 통과</th><th>보고서 통과</th><th>보고서</th><th>대조</th></tr>' + "".join(rows) + "</table></div>")
    out += (f"<p>fixenv-t.md 트라이얼별 표의 트라이얼 이름 {len(names)}개와 이 탐색기가 고른 대표 트라이얼: "
            + ("<span class=ok>모두 같음</span>" if not diff else "<span class=bad>다름</span> " + e(diff)) + "</p>")
    out += ("<p class='dim'>이전 환경 R은 dev-v1-ultimate.md에서 tutanota R을 무효로 빼고 19개 중 10개 통과로 셉니다. dev-v1-dag-forced.md (a) 표는 그 트라이얼을 넣은 20개로 셉니다"
            "(measurement-audit-20261126.md 1번). U의 '틀린 ready'는 보고서 11, 다시 세면 12입니다(같은 감사 3번).</p>")
    return out


def render_method(ctx):
    S = lambda name, anchor="": f"<a href='src/{name}.html{('#' + anchor) if anchor else ''}'>{name.replace('-index', '/index.ts').replace('-checks', '/checks.ts')}{':' + anchor[1:] if anchor else ''}</a>"
    b = ["<h1>벤치 방법: 과제가 어떻게 들어가고, 어떻게 돌고, 어떻게 채점되는가</h1>",
         "<p class='dim'>각 문장 끝의 링크가 근거입니다. 저장소 문서는 아래 커밋에서 <code>git show</code>로 읽은 사본입니다. 결과 문서는 <code>~/.pivot-dev/bench/results/</code>의 사본입니다.</p>",
         "<h2>그림으로 먼저</h2><h3>컨테이너: 어디서 돌고 어디서 채점되나</h3>",
         flow_html([("main 컨테이너", "Pivot: Main, Executor, 리뷰어, 빌더의 대화", "pivot"), ("item-1 컨테이너", "과제 이미지. /app = /work/item-1. Executor와 리뷰어의 bash가 bx로 여기서 돎", "exec"),
                    ("에이전트 단계 끝", "report 뒤 Harbor가 컨테이너를 멈춤", "gray"), ("채점 컨테이너", "새로 띄움. 산출물만 넣고 과제 자신의 테스트", "grade"), ("reward.json", "과제당 0 또는 1", "ok")]),
         "<h3>Pivot 트라이얼 하나의 순서</h3>",
         seq_svg([("h", "벤치 러너", "person"), ("m", "Main", "main"), ("x", "Executor", "exec"), ("g", "완료 게이트\n(실험군마다 다름)", "rev"), ("s", "채점", "grade")], [
             ("h", "m", "과제 원문 1개 (session.json)", ""), ("m", "x", "create_ticket: 브리프", ""), ("x", "x", "작업 (bash는 과제 컨테이너)", ""),
             ("x", "g", "review() 또는 check()", ""), ("g", "x", "pass/fail · 등록/통과", "r"), ("x", "m", "report ready / blocked\n(게이트가 ready를 거절할 수 있음)", ""),
             ("m", "h", "사람에게 답 (sent.jsonl)", "r"), ("h", "s", "에이전트 단계 끝: 산출물을 새 컨테이너로", "n"), ("h", "s", "과제의 테스트 실행", ""), ("s", "h", "reward 0 / 1", "r")], label="트라이얼 순서"),
         "<h3>완료를 누가 판단하나: 게이트 비교</h3><div class='tw'><table><tr><th>게이트</th><th>실험군</th><th>판단하는 쪽</th><th>무엇을 보고</th><th>기준을 쓰는 쪽</th><th>ready가 거절되는 때</th></tr>"
         "<tr><td>없음</td><td>P</td><td>Executor 자신</td><td>자기 확인</td><td>Executor</td><td>거절 없음</td></tr>"
         "<tr><td><b>리뷰 게이트</b></td><td>R, R-terra, 이전 R, D, DF</td><td>새 맥락의 리뷰어 대화</td><td>Main 브리프 + 작업 폴더 (+ Executor 그래프)</td><td>첫 리뷰어 (D/DF는 Executor 그래프)</td><td>마지막 리뷰가 fail이거나 pass 뒤 파일이 바뀜. fail 3번부터는 blocked를 요구</td></tr>"
         "<tr><td><b>체크 게이트</b></td><td>T</td><td>Pivot이 명령을 돌림</td><td>Executor가 등록한 체크의 종료 코드</td><td>Executor</td><td>등록된 체크가 없거나 하나도 통과하지 않음</td></tr>"
         "<tr><td><b>DAG 필수 게이트</b></td><td>DF</td><td>Pivot</td><td>.pivot/graph.json과 delegate 기록</td><td>Executor</td><td>2개 이상 노드 계획과 끝까지 답한 위임 1회가 없음</td></tr>"
         "<tr><td>완료 주장 분류</td><td>U</td><td>사후 규칙</td><td>마지막 답</td><td>-</td><td>ready 개념 없음</td></tr></table></div>"
         "<p>리뷰어가 받는 입력과 판정을 트라이얼 기록에서 센 결과는 <a href='reviewer.html'>리뷰어 페이지</a>에 있습니다.</p>",
         "<h2>1. 한 트라이얼의 구조</h2><ul>",
         f"<li>Harbor 과제 하나가 <b>번들</b>이고, 이 측정에서는 번들 하나에 과제 하나입니다. 번들에는 <code>main</code> 컨테이너(Pivot의 Main과 Executor가 돔)와 과제 자신의 이미지 <code>item-1</code>이 있습니다. ({S('bench-README', 'L11')}, {S('bench-README', 'L13')})</li>",
         f"<li>과제의 작업 폴더는 <code>main</code>과 <code>/work/item-1</code>로 공유되고, Executor의 <code>bash</code>는 <code>bx</code>를 거쳐 과제 컨테이너에서 실행됩니다. ({S('bench-README', 'L14')})</li>",
         f"<li>세션 스크립트(<code>environment/session.json</code>)가 과제 문구를 채널 메시지 하나로 Main에게 보냅니다. Main이 Ticket을 만들고 브리프를 쓰면 Executor가 일하고 <code>report</code>로 ready/blocked를 보고합니다. ({S('bench-README', 'L13')}, {S('bench-README', 'L46')})</li>",
         "<li>U(Ultimate)는 Pivot이 아닌 단일 에이전트 하네스입니다. 같은 과제 문구를 직접 받고, 120초 동안 조용하면 끝난 것으로 봅니다. "
         f"ready에 해당하는 것은 마지막 답을 미리 정한 규칙으로 분류한 '완료 주장'입니다. ({S('dev-v1-ultimate')}, {S('measurement-audit-20261126', 'L29')}, {S('measurement-audit-20261126', 'L30')})</li>",
         f"<li>에이전트 단계가 끝나면 Harbor가 컨테이너를 멈추고, 과제마다 <b>새 채점 컨테이너</b>에 산출물만 넣어 과제 자신의 테스트를 돌립니다. 점수는 과제당 하나(<code>reward.json</code>), 1만 통과입니다. ({S('bench-README', 'L15')}, {S('bench-README', 'L31')})</li>",
         "</ul><h2>2. 정적 테스트: 데이터셋별 채점기</h2><div class='tw'><table><tr><th>데이터셋</th><th>이 20개 중</th><th>채점</th></tr>",
         f"<tr><td>SpreadsheetBench 2 (template-*)</td><td>8</td><td>{e(DATASET_RULE['template'])}</td></tr>",
         f"<tr><td>SkillsBench (sb-*)</td><td>7</td><td>{e(DATASET_RULE['sb'])}</td></tr>",
         f"<tr><td>SWE-Bench Pro V2 (swe-pro-v2-*)</td><td>5</td><td>{e(DATASET_RULE['swe'])}</td></tr></table></div>",
         f"<p>근거: {S('bench-README', 'L33')} (데이터셋 표). 과제마다 실제 명령과 파일은 각 과제 페이지의 '채점 방법'에 번들에서 읽은 그대로 있습니다.</p>",
         "<h2>3. 과제를 목록에 넣는 조건과 정답 누출 막기</h2><ul>",
         f"<li><b>게이팅</b>: 실행 전에 과제마다 oracle(정답 풀이)은 통과하고 nop(아무것도 안 함)은 실패해야 목록에 들어갑니다. ({S('bench-README', 'L107')}; 기록은 <code>gate-jobs/</code>)</li>",
         f"<li><b>SWE 히스토리 컷</b>: SWE 이미지에는 기준 트리 하나의 고아 커밋(<code>refs/bench-base</code>)만 남기고, 정답 패치는 <code>solution/</code>에만 둡니다. 히스토리를 남겼을 때 tutanota에서 <code>HEAD^</code>로 답이 새었습니다. ({S('bench-README', 'L42')})</li>",
         f"<li><b>환경 수정(2026-11-26)</b>: 하네스 파일을 이미지에서 빼고, SkillsBench 스킬을 업스트림 방식으로 <code>/skills</code>에 전달하고, jax의 <code>/app/reference</code>를 에이전트 이미지에서만 지우고, SB2에 붙던 보존 문장을 뺐습니다. ({S('env-fix-20261126')})</li>",
         f"<li><b>주의</b>: T와 P는 목록 v3로 돌아 jax 에이전트 이미지에 <code>/app/reference</code>가 있었습니다. jax는 T/P와 R 사이에 비교할 수 없습니다. ({S('fixenv-t')}, {S('fixenv-p')})</li>",
         f"<li><b>주 비교</b>: 누출 없음, 입력만으로 답을 낼 수 있음, 정답이 유일하고 과제와 모순 없음, oracle 통과 및 nop 실패가 필요합니다. 두 실험군의 입력과 채점기 버전도 일치해야 합니다. ({S('item-validity-20261126')})</li>",
         "</ul><h2>4. 감사</h2><ul>",
         f"<li><b>하네스 노출 감사</b>: 도구 호출 인자에서 벤치 소스, 실행 기록, 프로바이더 설정을 읽은 흔적을 찾습니다. 걸린 트라이얼은 하나씩 판정합니다. 이 탐색기는 같은 스크립트(<code>tools/harness-exposure-audit.py</code>)를 모든 잡에 다시 돌려 트라이얼마다 보여 줍니다. ({S('harness-exposure-audit')}, {S('fixenv-r.exposure')}, {S('fixenv-rterra.exposure')})</li>",
         f"<li><b>정답 찾기 검색 감사</b>: 루트(<code>/</code>)부터 정답 같은 이름(answer, golden, expected …)을 찾는 명령을 셉니다. 인자만 보고 출력은 보지 않습니다. 이 탐색기는 같은 스크립트(<code>tools/answer-search-audit.py</code>)를 아래 모든 잡에 다시 돌려 트라이얼마다 보여 줍니다. ({S('answer-search-audit')})</li>",
         f"<li><b>측정 감사</b>: 토큰은 모든 대화(Main 포함)를 셉니다. 작업 시간은 Ticket 열림부터 끝까지이고 리뷰 대기를 포함합니다. U의 작업 시간과 토큰은 정의가 다릅니다. ({S('measurement-audit-20261126')})</li>",
         "</ul><h2>5. 실험군과 게이트</h2><div class='tw'><table><tr><th>실험군</th><th>설명</th></tr>"
         + "".join(f"<tr><td>{e(lab)} ({e(ENVS[env][0].split(' (')[0])})</td><td>{e(ARM_DESC[k])} <a href='src/{doc}.html'>{doc}.md</a></td></tr>" for k, env, lab, suf, jobs, doc in ARMS) + "</table></div>",
         "<ul>",
         f"<li><b>리뷰 게이트(R, R-terra, 이전 환경 R, D, DF)</b>: Executor가 <code>review</code>를 부르면 리뷰어 하위 대화가 기준별로 판정(<code>verdict</code>)합니다. 마지막 리뷰가 통과하고 파일이 그 뒤 바뀌지 않아야 ready가 받아들여집니다. 옛 게이트에는 실패 반복 상한이 사실상 없어서 R-terra의 jax는 리뷰 48번 실패 끝에 손으로 멈췄습니다(상한은 devkade/pivot#9). ({S('fixed-env-baseline-and-terra')}, {S('fixenv-rterra-jax-stopped')})</li>",
         f"<li><b>체크 게이트(T)</b>: 변경 전에 Executor가 체크(파일+명령)를 등록하고, Pivot이 돌려서 <i>지금 실패할 때만</i> 받아들입니다. 등록된 체크가 하나도 통과하지 않으면 ready를 거절합니다. 체크 파일을 등록 뒤 바꾸면 표시만 합니다. ({S('fixenv-t')}, 코드 {S('agent-checks-index')}, {S('agent-checks-checks')})</li>",
         f"<li><b>DAG 필수 게이트(DF)</b>: <code>.pivot/graph.json</code>에 감사를 통과한 2개 이상 노드 계획이 있고, 그 계획의 노드를 위임한 <code>delegate</code>가 답을 받고 끝나야 ready가 받아들여집니다. ({S('dev-v1-dag-forced')}, 코드 {S('dag-required-index')})</li>",
         "</ul><h2>6. 이 탐색기가 읽는 것</h2><ul>",
         "<li>트라이얼 폴더: <code>config.json</code>(번들 경로), <code>result.json</code>(Harbor 시각), <code>agent/pivot/{result.json, pivot.sqlite, events.jsonl, sent.jsonl, prompts.txt}</code> 또는 <code>agent/ultimate/{result.json, state.sqlite, transcript.md}</code>, <code>verifier/</code>, <code>artifacts/work/item-1</code>(최종 작업 폴더).</li>",
         "<li>대화, 생각, 도구 호출은 SQLite의 <code>entries</code> 표에서 순서대로 읽습니다. 역할은 대화의 주인과 그 대화를 만든 도구 호출(<code>review</code>→리뷰어, <code>delegate</code>→빌더)로 정합니다.</li>",
         "<li>최종 diff: SWE는 작업 폴더의 git에서 <code>refs/bench-base</code>와 작업 트리를 비교합니다(채점기와 같은 기준). 다른 과제는 트라이얼 시작 뒤 수정 시각을 가진 파일을 보여 주고, xlsx는 원본 입력과 셀 단위로 비교합니다.</li>",
         "<li>표의 대표 트라이얼: 같은 실험군에서 뒤 잡의 시도가 앞의 것을 대체합니다(인프라 실패 재실행). 대체된 시도도 페이지가 있고 표에서 '+N 시도'로 갑니다. 기준은 각 보고서의 'What ran'/'Results' 절입니다.</li>",
         f"<li>비밀값처럼 보이는 문자열(API 키, 토큰, Bearer 값 등)은 [REDACTED]로 바꿨습니다. 이번 생성에서 {REDACTED[0]}곳.</li>",
         "</ul><h2>7. 인용한 문서</h2><ul>"]
    for name, ref, path, _ in SRC_GIT:
        b.append(f"<li><a href='src/{name}.html'>{e(path)}</a> <span class='dim'>({e(ref.replace('origin/', ''))} @ {e(ctx['refs'].get(ref, '?'))})</span></li>")
    for d in SRC_DOCS:
        if (RES / f"{d}.md").exists():
            b.append(f"<li><a href='src/{d}.html'>results/{d}.md</a></li>")
    b.append("</ul>")
    (OUT / "method.html").write_text(page("벤치 방법", "".join(b)))


def render_sources(ctx):
    (OUT / "src").mkdir(exist_ok=True)
    for name, ref, path, as_code in SRC_GIT:
        rev = git("rev-parse", "--short", ref, cwd=REPO).strip()
        ctx["refs"][ref] = rev
        txt = git("show", f"{ref}:{path}", cwd=REPO)
        if path.endswith(".md") and not as_code:
            inner = md(txt)
        else:
            inner = '<pre class="code">' + "\n".join(f'<span id="L{n}">{n:4d}  {e(l)}</span>' for n, l in enumerate(txt.splitlines(), 1)) + "</pre>"
        (OUT / "src" / f"{name}.html").write_text(page(path, f"<h1>{e(path)}</h1><p class='dim'>devkade/pivot {e(ref)} @ {e(rev)} (git show로 읽은 사본)</p>" + inner, 1))
    for d in SRC_DOCS:
        f = RES / f"{d}.md"
        if f.exists():
            (OUT / "src" / f"{d}.html").write_text(page(f"{d}.md", f"<h1>results/{e(d)}.md</h1><p class='dim'>사본. 원본: &lt;bench&gt;/results/{e(d)}.md</p>" + md(f.read_text()), 1))
    (OUT / "src" / "why-fail-fixenv").mkdir(exist_ok=True)
    for f in sorted((RES / "why-fail-fixenv").glob("*.md")):
        (OUT / "src" / "why-fail-fixenv" / f"{f.stem}.html").write_text(page(f.name, f"<h1>results/why-fail-fixenv/{e(f.name)}</h1><p class='dim'>사본. 원본: &lt;bench&gt;/results/why-fail-fixenv/{e(f.name)}</p>" + md(f.read_text()), 2))


# ---------------------------------------------------------------- show-me visuals: flow boxes, bars, sequence diagrams
TONES = {  # tone -> (light fill, strong colour)
    "main": ("#eef2f4", "#78909c"), "exec": ("#e8f5e9", "#43a047"), "rev": ("#fce4ec", "#c2185b"), "bld": ("#fff3e0", "#fb8c00"),
    "chk": ("#efebe9", "#6d4c41"), "u": ("#e0f2f1", "#26a69a"), "pivot": ("#ede7f6", "#7a5cff"), "grade": ("#e3f2fd", "#1e88e5"),
    "person": ("#f5f5f5", "#616161"), "ok": ("#e3f4e8", "#3a9d5d"), "bad": ("#fbe5e3", "#d0473c"), "warn": ("#fff1cc", "#e0a526"),
    "info": ("#e6eefc", "#4a78c9"), "gray": ("#f0f0ee", "#b9b9b9"),
}
SEQ_N = [0]


def text_w(s: str, size: float = 11.5) -> float:
    """Rough rendered width: Hangul and other wide glyphs about one em, the rest about 0.58 em."""
    return sum(size if ord(ch) > 0x1100 else size * 0.58 for ch in s)


def tone_css() -> str:
    return "".join(f".fb.t-{k},.chip.t-{k}{{background:{f};border-color:{s}}}.bt i.t-{k},.lg i.t-{k}{{background:{s}}}" for k, (f, s) in TONES.items()) + "\n"


def flow_html(boxes) -> str:
    """boxes: [(title_html, sub_html, tone)] left to right with arrows; a column on narrow screens."""
    out = []
    for k, (title, sub, tone) in enumerate(boxes):
        if k:
            out.append('<div class="fa" aria-hidden="true">→</div>')
        out.append(f'<div class="fb t-{tone}"><b>{title}</b>{"<span>" + sub + "</span>" if sub else ""}</div>')
    return '<div class="flow">' + "".join(out) + "</div>"


def bars_html(rows, scale, legend=()) -> str:
    """Horizontal stacked bars. rows: [(label_html, [(value, tone, title)], value_html)]; scale: the value drawn full width."""
    out = ['<div class="bars">']
    for label, segs, vt in rows:
        seg = "".join(f'<i class="t-{tone}" style="width:{100 * v / scale:.2f}%" title="{e(title)}"></i>' for v, tone, title in segs if v and scale)
        out.append(f'<div class="br"><span class="bl">{label}</span><span class="bt">{seg}</span><span class="bv">{vt}</span></div>')
    if legend:
        out.append('<div class="lg">' + "".join(f'<span><i class="t-{tone}"></i>{e(name)}</span>' for tone, name in legend) + "</div>")
    return "".join(out) + "</div>"


def seq_svg(actors, steps, col=184, label="순서도") -> str:
    """Sequence diagram. actors: [(key, name, tone)]; steps: [(src, dst, text, kind)]; kind "" a message, "r" a reply
    (dashed), "n" a note spanning src..dst. Text lines split on a newline."""
    SEQ_N[0] += 1
    mid = f"sq{SEQ_N[0]}"
    idx = {a[0]: i for i, a in enumerate(actors)}
    W = col * len(actors)
    X = lambda k: idx[k] * col + col / 2
    y, body = 66, []
    for src, dst, text, kind in steps:
        lines = str(text).split("\n")
        if kind == "n":
            x1, x2 = sorted((X(src), X(dst)))
            x1, x2 = x1 - col / 2 + 8, x2 + col / 2 - 8
            need = max(text_w(ln) for ln in lines) + 18
            if x2 - x1 < need:  # widen around the centre, kept inside the drawing
                c = min(max((x1 + x2) / 2, need / 2 + 4), W - need / 2 - 4)
                x1, x2 = max(4, c - need / 2), min(W - 4, c + need / 2)
            h = 10 + 14 * len(lines)
            body.append(f'<rect x="{x1}" y="{y - 2}" width="{x2 - x1}" height="{h}" rx="5" fill="#fffbe6" stroke="#e0c97a"/>')
            body += [f'<text x="{(x1 + x2) / 2}" y="{y + 12 + 14 * i}" font-size="11.5" text-anchor="middle" fill="#5d4a00">{e(ln)}</text>' for i, ln in enumerate(lines)]
            y += h + 12
            continue
        xa, xb = X(src), X(dst)
        back = src == dst and idx[src] >= len(actors) / 2  # a self-message on the right half loops to the left
        cx = (xa + xb) / 2 if src != dst else (xa - 34 if back else xa + 34)
        anchor = "middle" if src != dst else ("end" if back else "start")
        body += [f'<text x="{cx}" y="{y + 13 * i}" font-size="11.5" text-anchor="{anchor}">{e(ln)}</text>' for i, ln in enumerate(lines)]
        ly = y + 13 * (len(lines) - 1) + 7
        dash = ' stroke-dasharray="5 4"' if kind == "r" else ""
        if src == dst:
            body.append(f'<path d="M{xa},{ly} h{-28 if back else 28} v14 h{26 if back else -26}" fill="none" stroke="#555" stroke-width="1.3"{dash} marker-end="url(#{mid})"/>')
            y = ly + 30
        else:
            body.append(f'<line x1="{xa}" y1="{ly}" x2="{xb + (-4 if xb > xa else 4)}" y2="{ly}" stroke="#555" stroke-width="1.3"{dash} marker-end="url(#{mid})"/>')
            y = ly + 22
    H = y + 4
    head = []
    for i, (k, name, tone) in enumerate(actors):
        fill, stroke = TONES.get(tone, TONES["gray"])
        x = i * col + col / 2
        nl = str(name).split("\n")
        head.append(f'<line x1="{x}" y1="46" x2="{x}" y2="{H}" stroke="{stroke}" stroke-width="1" stroke-dasharray="3 3"/>'
                    f'<rect x="{i * col + 8}" y="6" width="{col - 16}" height="40" rx="7" fill="{fill}" stroke="{stroke}"/>'
                    + "".join(f'<text x="{x}" y="{(24 if len(nl) == 1 else 20) + 14 * j}" font-size="12.5" font-weight="{600 if j == 0 else 400}" text-anchor="middle">{e(ln)}</text>' for j, ln in enumerate(nl)))
    return (f'<div class="svgw"><svg width="{W}" height="{H}" viewBox="0 0 {W} {H}" role="img" aria-label="{e(label)}">'
            f'<defs><marker id="{mid}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" fill="#555"/></marker></defs>'
            + "".join(head) + "".join(body) + "</svg></div>")


def chip(text, tone="gray", href=None, title="") -> str:
    t = f' title="{e(title)}"' if title else ""
    inner = f'<span class="chip t-{tone}"{t}>{text}</span>'
    return f'<a class="chipa" href="{href}">{inner}</a>' if href else inner


def git_lines(ref: str, path: str, a: int, b: int) -> str:
    """Lines a..b of a file at a ref, numbered as in the file."""
    lines = git("show", f"{ref}:{path}", cwd=REPO).splitlines()
    return "\n".join(f"{n:4d}  {lines[n - 1]}" for n in range(a, min(b, len(lines)) + 1))


# ---------------------------------------------------------------- reviewer anatomy: facts per trial
REVIEW_ARMS = ["R", "RT", "R0", "D", "DF"]
REVIEWER_REF = "0bb6daf"  # Pivot commit in every reviewer arm's image (runs.jsonl main_image "rerun-0bb6daf-…")
INPUT_BLOCKS = [  # (key, marker in the reviewer's first message, label)
    ("gitdiff", "The change, as git sees it", "변경: git diff (최대 400줄)"),
    ("novc", "The work directory is not under version control", "변경: git 없음, 파일 목록만"),
    ("graph", "The session's criteria:", "Executor가 쓴 기준 그래프"),
    ("frozen", "The criteria of an earlier review of this work, frozen", "앞 리뷰의 기준 (고정)"),
    ("open", "Earlier reviews left these defects open", "열린 결함"),
    ("rebuttal", "Rebuttal from the worker", "Executor의 반박"),
    ("since", "Since the last passing review", "통과 뒤 바뀐 diff"),
    ("unowned", "Changed files no node", "노드 밖에서 바뀐 파일"),
]
TEST_RX = re.compile(r"\b(pytest|go (?:test|build|vet)|npm (?:run )?test|npx|jest|vitest|mocha|soffice|libreoffice|cargo test|make test|unittest|ansible-test|tsc)\b")
SCRIPT_RX = re.compile(r"^([\w.-]+\.(?:py|sh|js|mjs)) \d+ bytes$", re.M)
CODE_KO = {"P": "통과", "F": "실패(결함)", "N": "실패(판정 없음)"}


def _sections(m) -> dict:
    s = m.get("sections")
    if isinstance(s, str):
        try:
            s = json.loads(s)
        except ValueError:
            s = {}
    return s if isinstance(s, dict) else {}


def given_criteria(first: str) -> set:
    """Criterion ids handed to a reviewer: the session's graph (items and nodes) and an earlier review's frozen list."""
    ids = set()
    if "do not trust them." in first:
        rest = first.split("do not trust them.", 1)[1]
        at = rest.find("{")
        if at >= 0:
            try:
                g, _ = json.JSONDecoder().raw_decode(rest[at:])
                ids |= {str(x.get("id")) for x in (g.get("items") or []) + (g.get("nodes") or []) if isinstance(x, dict)}
            except ValueError:
                pass
    if "this work, frozen." in first:
        block = first.split("this work, frozen.", 1)[1].split("\n\nEarlier reviews", 1)[0].split("\n\nThis review covers", 1)[0]
        ids |= set(re.findall(r"^(\S+): ", block, re.M))
    return ids


def reviews_as_bundle1(t) -> bool:
    """Whether the trial ran with `reviewBundle1`, from the config its bundle carries; only then a `NOTE` claim is a note."""
    cfg = jload(t.bundle / "environment/pivot-config.json", {})
    return ((((cfg.get("extensions") or {}).get("subagent") or {}).get("settings") or {}).get("reviewBundle1")) is True


def review_facts(t) -> dict:
    """What each reviewer received and decided, the checks and reports, from one trial's database (read_db done)."""
    rv = {"reviewers": {}, "reviews": [], "verdicts": [], "checks": [], "reports": [], "delegates": [], "builders": 0, "exec_sections": {}}
    if not t.has_db:
        return rv
    bundle1 = reviews_as_bundle1(t)
    for cid, r in t.entries:
        kind = t.rolekind.get(cid)
        for m in r.get("model") or []:
            role = m.get("role")
            if kind == "reviewer":
                x = rv["reviewers"].setdefault(cid, {"first": None, "instr": None, "sections": [], "tools": [], "bash": []})
                if role == "user" and x["first"] is None:
                    x["first"] = text_of(m.get("content"))
                elif role == "system" and x["instr"] is None:
                    s = _sections(m)
                    x["instr"], x["sections"], x["tools"] = s.get("instructions", ""), sorted(s), [tl.get("name") for tl in m.get("toolsAdded") or []]
            elif kind == "executor" and role == "system" and not rv["exec_sections"]:
                rv["exec_sections"] = _sections(m)
    for cid, ts, p, res in calls_of(t, {"bash", "review", "verdict", "check", "report", "delegate"}):
        name, a = p.get("name"), p.get("arguments") or {}
        rtxt = text_of(res.get("content")) if res else ""
        err = bool(res and res.get("isError"))
        if name == "bash":
            if cid in rv["reviewers"]:
                rv["reviewers"][cid]["bash"].append(str(a.get("command", "")))
        elif name == "review":
            d = (res or {}).get("details")
            d = d if isinstance(d, dict) else {}
            code = "E" if err or not res else ("P" if rtxt.startswith("review pass") else ("N" if "ended without a verdict" in rtxt else "F"))
            rv["reviews"].append({"code": code, "child": d.get("conversationId"), "changed": "Review changed the work" in rtxt,
                                  "rebuttals": len(a.get("rebuttals") or []), "ms": (res or {}).get("durationMs"), "ts": ts})
        elif name == "verdict" and not err:
            given = given_criteria((rv["reviewers"].get(cid) or {}).get("first") or "")
            crit = a.get("criteria") or []
            own = {str(c.get("id")) for c in crit if not c.get("added")}
            added = {str(c.get("id")) for c in crit if c.get("added")}
            defects, notes = [], 0
            for f in a.get("findings") or []:
                if a.get("verdict") == "fail" and f.get("command") and f.get("output") and not is_note(f, bundle1):
                    c = f.get("criterion")
                    c = None if c in (None, "") else str(c)
                    tie = "none" if c is None else "added" if c in added else "given" if c in given else "own" if c in own else "none"
                    defects.append({"tie": tie, "criterion": c, "claim": f.get("claim"), "command": f.get("command"), "output": f.get("output")})
                else:
                    notes += 1
            rv["verdicts"].append({"cid": cid, "ts": ts, "verdict": a.get("verdict"), "given": sorted(given), "defects": defects, "notes": notes,
                                   "criteria": [{k: c.get(k) for k in ("id", "result", "added", "statement", "evidence")} for c in crit],
                                   "previous": [(x.get("id"), x.get("status"), x.get("evidence")) for x in a.get("previous") or []]})
        elif name == "check":
            rv["checks"].append({"ok": rtxt.startswith("check ") and "registered" in rtxt.split("\n", 1)[0], "file": a.get("file"), "command": a.get("command"), "interp": a.get("interpretation")})
        elif name == "report":
            rv["reports"].append({"state": a.get("state"), "refused": rtxt.startswith("report ready refused"), "why": rtxt.split("\n", 1)[0][:240]})
        elif name == "delegate":
            rv["delegates"].append({"node": a.get("node"), "subagent": a.get("subagent"), "task": str(a.get("task") or "")[:6000], "result": rtxt[:600]})
    for cid, x in rv["reviewers"].items():
        f = x["first"] or ""
        names = set(SCRIPT_RX.findall(f))
        s = t.cstat.get(cid, {})
        x.update(ih=hashlib.sha1((x["instr"] or "").encode()).hexdigest()[:8], ilen=len(x["instr"] or ""), model=", ".join(sorted(s.get("models", []))),
                 tokens=s.get("tokens", 0), blocks={k for k, marker, _ in INPUT_BLOCKS if marker in f}, nbash=len(x["bash"]),
                 ran_test=any(TEST_RX.search(b) for b in x["bash"]),
                 ran_script=any(re.search(r"(?:python3?|bash|sh|node)\s+(?:\S*/)?" + re.escape(n) + r"\b", b) for b in x["bash"] for n in names),
                 request=f.split("follow-ups):\n\n", 1)[1].split("\n\nThe work is in your working directory", 1)[0] if "follow-ups):\n\n" in f else "")
        x["instr"], x["bash"] = None, None
    rv["builders"] = sum(1 for k in t.rolekind.values() if k == "builder")
    return rv


def rseq(t) -> str:
    rv = getattr(t, "rv", None) or {}
    return "".join(r["code"] for r in rv.get("reviews", []) if r["code"] != "E")


def seq_chips(t) -> str:
    tone = {"P": "ok", "F": "bad", "N": "warn"}
    sym = {"P": "✓", "F": "✕", "N": "∅"}
    return "".join(chip(sym[c], tone[c], title=f"리뷰 {k}: {CODE_KO[c]}") for k, c in enumerate(rseq(t), 1))


def false_completions(trials) -> tuple[list, int]:
    """The wrong readies among reviewed trials that the last review passed, and how many wrong readies there are. A wrong
    ready is the shared classification's: a verifier error's synthetic 0 is not the reviewer's miss."""
    wrong = [t for t in trials if trial_class(t) == "wrong_ready"]
    return [t for t in wrong if rseq(t)[-1:] == "P"], len(wrong)


def grade_chip(t) -> str:
    """The grade as a chip, toned by the shared classification: a verifier error's 0 and a missing reward are gray."""
    cls = trial_class(t)
    label = "채점기 오류" if cls == "verifier_error" else f"채점 {e(t.reward if t.reward is not None else '없음')}"
    return chip(label, "ok" if cls == "pass" else ("bad" if cls in SCORED else "gray"))


def flow_strip(t) -> str:
    """One line: who did what in this trial, from the task text to the grade."""
    rv = getattr(t, "rv", None) or {}
    parts = [chip("과제 원문", "person")]
    if t.harness == "ultimate":
        parts += [chip("U 에이전트 한 명", "u"), chip(f"마지막 답 분류: {e(t.claim or '없음')}", "warn" if t.claim != "claims-done" else "info")]
    else:
        parts.append(chip("Main", "main"))
        if t.outcome == "answered":
            parts.append(chip("Ticket 없이 직접 답함", "warn"))
        elif t.has_db:
            parts.append(chip("브리프 → Executor", "exec"))
            if rv.get("delegates"):
                parts.append(chip(f"빌더 위임 {len(rv['delegates'])}회", "bld"))
            if rv.get("checks"):
                parts.append(chip(f"체크 등록 {sum(1 for c in rv['checks'] if c['ok'])}개", "chk", title="Executor가 쓴 체크(파일+명령), Pivot이 지금 실패하는지 확인"))
            if rv.get("reviews"):
                parts.append(chip("리뷰", "rev") + seq_chips(t))
            refused = sum(1 for r in rv.get("reports", []) if r["refused"])
            if refused:
                parts.append(chip(f"ready 거절 {refused}회", "bad"))
            parts.append(chip(f"report {e(t.outcome)}", "ok" if t.outcome == "ready" else "warn"))
    parts.append(grade_chip(t))
    return '<div class="strip">' + '<span class="sa">›</span>'.join(parts) + "</div>"


# ---------------------------------------------------------------- reviewer.html
def _arm_trials(primary, arm):
    return [t for t in primary[arm].values() if not t.invalid and getattr(t, "rv", None) is not None]


def _why_fail_review_table() -> list:
    """The human-judged 'review effect' rows of results/why-fail-fixenv-20261126.md (R and R-terra, fixed environment)."""
    txt = (RES / "why-fail-fixenv-20261126.md").read_text()
    rows, on = [], False
    for n, ln in enumerate(txt.splitlines(), 1):
        if ln.startswith("| review effect |"):
            on = True
            continue
        if on and ln.startswith("|---"):
            continue
        if on and ln.startswith("| "):
            rows.append((n, [c.strip() for c in ln.strip().strip("|").split(" | ")]))
        elif on:
            break
    return rows


def rubric_coverage_section():
    path = RUBRIC_COVERAGE or RES / "rubric_coverage.json"
    if RUBRIC_COVERAGE is None and not path.exists():
        return ""
    report = json.loads(path.read_text(encoding="utf-8"))
    splits = {"tuning": "조정", "validation": "검증 (별도 산출물)"}
    judgments = {"correct": "판정 일치", "error": "판정 오류", "unproven": "미입증", "out-of-scope": "범위 밖 기준"}

    def table(heads, rows):
        header = "".join(f"<th>{e(h)}</th>" for h in heads)
        body = "".join("<tr>" + "".join(f"<td>{e(v)}</td>" for v in row) + "</tr>" for row in rows)
        return f"<div class='tw'><table class='main'><tr>{header}</tr>{body}</table></div>"

    parts = ["<h2 id='rubric-coverage'>루브릭 범위와 리뷰 판정</h2>", f"<p>{e(report['provenance'])}</p>",
             "<p>독립 산출물 라벨이 있는 표본만 집계합니다. 필수 요건의 누락·범위 밖 기준과, 연결된 기준의 판정 오류를 따로 셉니다. "
             "미입증은 별도 집계하며 전체 통과 판정은 채점하지 않습니다.</p>"]
    parts.append(table(("표본", "리뷰", "필수 요건", "포함", "필수 요건 누락", "범위 밖 기준", "비교 가능 판정", "판정 오류", "미입증"),
                       ((splits[s], *(c[k] for k in ("reviews", "required", "covered", "missing", "added", "decided", "errors", "unproven")))
                        for s, c in report["totals"].items())))
    for sample in report["samples"]:
        reqs = sample["requirements"]
        parts.append(f"<h3>{e(splits[sample['split']])}: {e(sample['artifact'])} / {e(sample['review'])} ({e(sample['overall'])})</h3>")
        parts.append(table(("필수 요건", "위치", "허용 대안", "산출물 라벨", "산출물 근거", "루브릭 범위"),
                           ((rid, req["location"], "; ".join(req["accept"]), "met" if req["met"] else "missed", req["evidence"],
                             "필수 요건 누락" if rid in sample["missing"] else "포함") for rid, req in reqs.items())))
        parts.append(table(("기준", "기준 내용", "연결 요건", "실제 판정", "기대 판정", "비교", "리뷰 근거"),
                           ((c["id"], c["statement"], ", ".join(c["requirements"]) or "—", c["result"],
                             c["expected"] or "—", judgments[c["comparison"]], c["evidence"] or "—") for c in sample["criteria"])))
    return "".join(parts)


def render_reviewer(primary, ctx):
    pg = Page(OUT, "reviewer-")
    S = lambda name, anchor="", text=None: f"<a href='src/{name}.html{('#' + anchor) if anchor else ''}'>{e(text or name)}</a>"
    tlink = lambda t, cid=None, text=None: f"<a href='{trial_href(t)[:-len('index.html')] + (f'c{cid}.html' if cid else 'index.html')}'>{e(text or (arm_title(t.arm) + ' · ' + t.source))}</a>"
    revs_of = lambda ts: [x for t in ts for x in t.rv["reviewers"].values()]
    arms = [(k, ARM_LABEL[k] + (" (이전 환경)" if ARM_ENV[k] == "old" else "")) for k in REVIEW_ARMS]
    T = {k: _arm_trials(primary, k) for k in REVIEW_ARMS}
    reviewed = {k: [t for t in T[k] if rseq(t)] for k in REVIEW_ARMS}
    revs = {k: [x for t in T[k] for x in t.rv["reviewers"].values()] for k in REVIEW_ARMS}
    allrev = [x for k in REVIEW_ARMS for x in revs[k]]
    hashes = sorted({x["ih"] for x in allrev})
    req_brief = {k: sum(1 for t in reviewed[k] if t.rv["reviewers"] and next(iter(t.rv["reviewers"].values()))["request"].strip() == (t.brief or "").strip()) for k in REVIEW_ARMS}
    req_msg = {k: sum(1 for t in reviewed[k] if t.message and any(t.message.strip() in (x["first"] or "") for x in t.rv["reviewers"].values())) for k in REVIEW_ARMS}
    n_rt = sum(len(reviewed[k]) for k in REVIEW_ARMS)
    rev_sections = sorted({s for x in allrev for s in x["sections"]})
    exec_sections = sorted({s for k in REVIEW_ARMS for t in T[k] for s in t.rv["exec_sections"]})
    exec_only = [s for s in exec_sections if s not in rev_sections]
    n_skills = sum(1 for x in allrev if "skills" in x["sections"])
    skill_arms = sorted({ARM_LABEL[k] for k in REVIEW_ARMS for x in revs_of(T[k]) if "skills" in x["sections"]})
    changed = {k: sum(1 for t in T[k] for r in t.rv["reviews"] if r["changed"]) for k in REVIEW_ARMS}
    nreviews = {k: sum(1 for t in T[k] for r in t.rv["reviews"] if r["code"] != "E") for k in REVIEW_ARMS}
    verd = {k: [(t, v) for t in T[k] for v in t.rv["verdicts"]] for k in REVIEW_ARMS}
    ties = {k: {tie: sum(1 for t, v in verd[k] for d in v["defects"] if d["tie"] == tie) for tie in ("given", "own", "added", "none")} for k in REVIEW_ARMS}
    notes = {k: sum(v["notes"] for t, v in verd[k]) for k in REVIEW_ARMS}
    added_crit = {k: sum(1 for t, v in verd[k] for c in v["criteria"] if c["added"]) for k in REVIEW_ARMS}
    ok = lambda t: t.reward is not None and t.reward >= 1
    pass_fail = {k: false_completions(reviewed[k])[0] for k in REVIEW_ARMS}
    loops = {k: [t for t in reviewed[k] if re.search(r"[FN].*P", rseq(t))] for k in REVIEW_ARMS}
    endfail = {k: [t for t in reviewed[k] if rseq(t)[-1] in "FN"] for k in REVIEW_ARMS}
    onlyp = {k: [t for t in reviewed[k] if set(rseq(t)) == {"P"}] for k in REVIEW_ARMS}
    contra = [(k, t, v, c) for k in REVIEW_ARMS for t, v in verd[k] if v["verdict"] == "pass" for c in v["criteria"] if c["result"] != "met"]
    invalid_prev = [(k, t, v, p) for k in REVIEW_ARMS for t, v in verd[k] for p in v["previous"] if p[1] == "invalid"]
    outside = [(k, t, v, d) for k in REVIEW_ARMS for t, v in verd[k] for d in v["defects"] if d["tie"] in ("none", "added")]
    note_like = [x for x in outside if re.match(r"\W*note\b", str(x[3]["claim"]), re.I)]
    rv_tok = {k: sum(x["tokens"] for x in revs[k]) for k in REVIEW_ARMS}
    all_tok = {k: sum(t.tokens or 0 for t in T[k] if t.has_db) for k in REVIEW_ARMS}
    graph_trials = {k: sum(1 for t in reviewed[k] if any("graph" in x["blocks"] for x in t.rv["reviewers"].values())) for k in REVIEW_ARMS}

    b = ["<h1>리뷰어는 무엇을 받고, 무엇을 판단하나</h1>",
         "<p class='lead'>R, R-terra, 이전 환경 R, D, DF의 리뷰어 대화를 데이터베이스에서 그대로 읽어 셌습니다. 각 실험군의 표에 쓰인 대표 트라이얼만 세고, "
         "무효 트라이얼(이전 환경 R tutanota)은 뺐습니다. 프롬프트와 코드는 그 트라이얼들이 돈 Pivot 커밋 "
         f"<code>{REVIEWER_REF}</code>에서 <code>git show</code>로 읽었습니다.</p>",
         "<nav class='toc'>이 페이지: <a href='#answers'>여섯 질문의 답</a><a href='#q1'>1. 들어가는 것</a><a href='#q2'>2. 기준</a><a href='#q3'>3. 기준 밖</a>"
         "<a href='#q4'>4. 역할</a><a href='#blind'>못 보는 것</a><a href='#open'>열린 질문</a></nav>"]
    b.append(rubric_coverage_section())

    # ---- the six answers
    tot = lambda d: sum(d[k] for k in REVIEW_ARMS)
    n_pf, n_rev_ready_fail = sum(len(pass_fail[k]) for k in REVIEW_ARMS), sum(false_completions(reviewed[k])[1] for k in REVIEW_ARMS)
    b.append("<h2 id='answers'>여섯 질문, 짧은 답</h2><ol class='answers'>"
             f"<li><b>지시는 어떻게 들어가나?</b> Executor가 인자 없는 <code>review</code>를 부르면 Pivot이 새 대화를 열고, 시스템 프롬프트에 <code>reviewer.md</code>(모든 리뷰어 대화 {len(allrev)}개에서 같은 글, {', '.join(hashes)}), "
             f"첫 메시지에 Pivot이 조립한 글을 넣습니다. 그 글의 '요청'은 <b>Main이 쓴 Ticket 브리프</b>입니다({tot(req_brief)}/{n_rt} 트라이얼에서 브리프와 한 글자도 다르지 않음). 과제 원문은 {tot(req_msg)}/{n_rt}. <a href='#q1'>→ 1</a></li>"
             f"<li><b>빌더가 한 일을 받나?</b> 결과물만 받습니다: 작업 폴더와 변경(git diff 또는 파일 목록). Executor·빌더의 대화, 생각, 보고는 받지 않습니다. "
             f"D/DF에서는 Executor가 쓴 기준 그래프를, 두 번째 리뷰부터는 Executor의 반박을 받습니다. Executor가 남긴 검사 스크립트는 파일로 보이고, 리뷰어 {sum(1 for x in allrev if x['ran_script'])}/{len(allrev)}명이 그것을 실행했습니다. <a href='#q1'>→ 1</a></li>"
             f"<li><b>규칙을 받나?</b> Executor의 규칙은 받지 않습니다. 리뷰어의 시스템 프롬프트 섹션은 {', '.join(f'<code>{e(s)}</code>' for s in rev_sections)}뿐이고(그중 <code>instructions</code>는 reviewer.md), Executor가 받는 {', '.join(f'<code>{e(s)}</code>' for s in exec_only)}는 없습니다. "
             f"스킬 목록(<code>skills</code>)은 과제가 스킬을 줄 때 리뷰어도 같은 것을 받습니다({n_skills}명, {e(', '.join(skill_arms))}의 SkillsBench 과제). "
             "AGENTS.md 같은 파일도 넣지 않습니다. 도구는 read, bash, verdict 셋입니다. <a href='#q1'>→ 1</a></li>"
             f"<li><b>빌더가 기준을 정하고 그에 맞춰 일하나?</b> 실험군마다 다릅니다. R 계열에서는 Executor가 기준 목록을 쓰지 않고, <b>첫 리뷰어가 요청을 읽고 기준(C1…)을 직접 씁니다</b>. 그 목록이 고정돼 다음 리뷰어에게 갑니다. "
             f"D/DF에서는 Executor가 그래프(요구 항목과 노드별 통과 조건)를 쓰고, DF의 빌더는 그 노드 기준을 받아 만듭니다. T에서는 Executor가 체크(파일+명령)를 직접 쓰고 그것이 통과해야 ready입니다. <a href='#q2'>→ 2</a></li>"
             f"<li><b>리뷰어는 빌더의 기준만 확인하나?</b> 프롬프트는 요청과의 대조(Coverage)와 자기 탐침을 먼저 시킵니다. 실제로는 기준이 주어지면 그 안에 머뭅니다: "
             f"DF 리뷰 {nreviews['DF']}번에서 기준 추가 {added_crit['DF']}개, 어떤 기준에도 묶이지 않은 결함 {ties['DF']['none']}개. 다섯 실험군을 합쳐 기준 밖 결함(묶이지 않음 또는 추가 기준)은 {len(outside)}개이고, 그중 {len(note_like)}개는 리뷰어 스스로 'Note'라고 적은 것입니다. <a href='#q3a'>→ 3a</a></li>"
             f"<li><b>빌더가 못 본 문제를 잡나?</b> 가끔 잡습니다(실패→수정→통과 루프 {sum(len(loops[k]) for k in REVIEW_ARMS)}개 트라이얼). 그러나 리뷰가 있는 실험군의 틀린 ready {n_rev_ready_fail}개는 {'모두' if n_pf == n_rev_ready_fail else f'그중 {n_pf}개가'} 마지막 리뷰가 통과시킨 것이고, "
             f"리뷰어가 자기 기준을 missed/unproven으로 적고도 pass를 준 기준이 {len(contra)}개(판정 {len({id(v) for k, t, v, c in contra})}번) 있습니다. 고정 환경 실패 20건을 사람이 본 결과는 '놓침'과 '보고도 통과'가 대부분입니다. <a href='#q3b'>→ 3b–d</a></li>"
             "</ol>")

    # ---- Q1
    b.append("<h2 id='q1'>1. 리뷰어의 대화에 무엇이 들어가나</h2>"
             "<p>리뷰어는 Executor가 부르는 도구 하나(<code>review</code>)로 생깁니다. Executor는 과제 글을 넘기지 않습니다. Pivot이 Executor 대화에서 사람(=Pivot)이 쓴 메시지만 골라 요청으로 넣고, 작업 폴더를 붙입니다.</p>")
    b.append(seq_svg([("p", "과제", "person"), ("m", "Main", "main"), ("x", "Executor", "exec"), ("v", "Pivot\n(review 도구)", "pivot"), ("r", "리뷰어", "rev"), ("w", "작업 폴더\n(과제 컨테이너)", "gray")], [
        ("p", "m", "과제 원문 1개\n(session.json)", ""),
        ("m", "x", "create_ticket: 브리프\n(Main이 다시 쓴 글)", ""),
        ("x", "w", "작업: bash, read, write, edit", ""),
        ("x", "v", "review({rebuttals?})\n과제 글은 넘기지 않음", ""),
        ("v", "r", "시스템: reviewer.md\n첫 메시지: 브리프+폴더+변경", ""),
        ("v", "r", "D/DF: + Executor의 기준 그래프\n두 번째 리뷰부터: + 고정 기준, 열린 결함, 반박", "n"),
        ("r", "w", "read, bash: 테스트·재계산·탐침", ""),
        ("r", "v", "verdict pass|fail\n기준별 met/missed/unproven", ""),
        ("v", "x", "review pass|fail + 결함 목록", "r"),
        ("x", "v", "report ready", ""),
        ("v", "v", "게이트: 마지막 리뷰가 pass이고\n그 뒤 파일이 안 바뀌어야 수락", "n"),
        ("v", "m", "보고 + 증거", "r"),
    ], label="리뷰 한 번의 순서"))
    b.append(f"<p class='dim'>근거: 입력 조립 {S('review-ts', 'L99', 'review.ts:99-153')}, 요청 고르기 {S('review-ts', 'L226', 'review.ts:226')} · {S('requests-ts', 'L7', 'requests.ts:7-15')}, "
             f"리뷰어 정의 {S('subagent-index-ts', 'L38', 'index.ts:38-48')}, 게이트 {S('gate-ts', 'L27', 'gate.ts:27-39')}.</p>")
    rows = [
        ("시스템 프롬프트", f"<code>reviewer.md</code> 전체({allrev[0]['ilen'] if allrev else 0:,}자, <code>&lt;instructions&gt;</code>로 감쌈) + 코드 모드 안내. 리뷰어 대화 {len(allrev)}개 모두 같은 해시 {', '.join(hashes)} = {REVIEWER_REF}의 파일", S("reviewer-md", "", "reviewer.md")),
        ("요청", f"Main의 Ticket 브리프 그대로: {tot(req_brief)}/{n_rt} 트라이얼. 과제 원문이 들어간 트라이얼 {tot(req_msg)}/{n_rt}. 후속 메시지가 있으면 [2], [3]…으로 붙음", S("review-ts", "L100", "review.ts:100-107")),
        ("작업 폴더와 변경", f"폴더 경로 + git diff(최대 400줄) 또는 git이 없으면 파일 목록(이름, 크기). git diff {sum(1 for x in allrev if 'gitdiff' in x['blocks'])}명, 파일 목록 {sum(1 for x in allrev if 'novc' in x['blocks'])}명", S("change-ts", "L102", "change.ts:102-131")),
        ("기준", f"Executor의 기준 그래프(D/DF, .pivot/graph.json이 있을 때) {sum(1 for x in allrev if 'graph' in x['blocks'])}명 · 앞 리뷰의 고정 기준 {sum(1 for x in allrev if 'frozen' in x['blocks'])}명", S("review-ts", "L118", "review.ts:118-138")),
        ("열린 결함, 반박", f"열린 결함 {sum(1 for x in allrev if 'open' in x['blocks'])}명, 그중 Executor 반박 포함 {sum(1 for x in allrev if 'rebuttal' in x['blocks'])}명", S("review-ts", "L139", "review.ts:139-151")),
        ("스킬 목록", f"과제가 스킬을 줄 때 Executor와 같은 <code>skills</code> 섹션(스킬 이름, 설명, SKILL.md 경로): {n_skills}명", ""),
        ("도구", "read, bash, verdict (쓰기·편집 도구 없음). bash는 Executor와 같은 과제 컨테이너에서 돎. "
                f"테스트·빌드·재계산 명령을 돌린 리뷰어 {sum(1 for x in allrev if x['ran_test'])}/{len(allrev)}", S("subagent-index-ts", "L42", "index.ts:42")),
    ]
    b.append("<h3>받는 것</h3><div class='tw'><table><tr><th>무엇</th><th>실제로 들어간 것 (센 값)</th><th>코드</th></tr>" + "".join(f"<tr><td><b>{a}</b></td><td>{c}</td><td>{s}</td></tr>" for a, c, s in rows) + "</table></div>")
    nrows = [
        ("과제 원문", f"{tot(req_msg)}/{n_rt}. 리뷰어가 보는 '사람의 요청'은 Main이 다시 쓴 브리프입니다. 아래 jax 예처럼 브리프가 원문보다 길고 추측을 담기도 합니다."),
        ("Executor·빌더의 대화, 생각, 진행 보고", "첫 메시지에 'Nothing in this message was written by the worker.'라고 적혀 있고, 조립 코드에 대화를 넣는 곳이 없습니다. 프롬프트 3-5행도 그렇게 말합니다."),
        ("Executor의 최종 보고", "report는 리뷰 뒤에만 받아들여지므로(게이트) 리뷰어는 보고를 볼 수 없습니다."),
        ("Executor의 규칙", f"Executor 시스템 프롬프트의 {', '.join(f'<code>{e(s)}</code>' for s in exec_sections if s not in rev_sections)} 섹션은 리뷰어에게 없습니다."),
        ("채점기와 정답", "채점은 에이전트 단계가 끝난 뒤 새 컨테이너에서 돕니다. 리뷰어는 Executor가 볼 수 있는 것 이상을 보지 못합니다."),
    ]
    b.append("<h3>받지 않는 것</h3><div class='tw'><table><tr><th>무엇</th><th>근거</th></tr>" + "".join(f"<tr><td><b>{a}</b></td><td>{c}</td></tr>" for a, c in nrows) + "</table></div>")
    b.append(f"<details open><summary>리뷰어 시스템 프롬프트 전문: extensions/agent-subagent/prompts/reviewer.md @ {REVIEWER_REF}</summary>"
             + pg.block(git_lines(REVIEWER_REF, "extensions/agent-subagent/prompts/reviewer.md", 1, 200), 9000) + "</details>")
    b.append(f"<details><summary>첫 메시지를 조립하는 코드: review.ts:99-153 @ {REVIEWER_REF}</summary>" + pg.block(git_lines(REVIEWER_REF, "extensions/agent-subagent/src/review.ts", 99, 153), 9000) + "</details>")
    ex = primary["R"].get("template-08-03")
    if ex is not None and getattr(ex, "rv", None) and ex.rv["reviewers"]:
        cids = list(ex.rv["reviewers"])
        b.append(f"<h3>실제 첫 메시지: {tlink(ex)}</h3><p>리뷰어 #1은 요청과 파일 목록만 받고 기준을 스스로 씁니다. 리뷰어 #2는 #1이 쓴 기준을 '고정'으로 받습니다.</p><div class='grid2'>")
        for k, cid in enumerate(cids[:2], 1):
            b.append(f"<div class='box'><b>리뷰어 #{k}</b> · {tlink(ex, cid, '대화 보기')}{pg.block(ex.rv['reviewers'][cid]['first'], 7000)}</div>")
        b.append("</div>")
    jx = primary["R"].get("sb-jax-computing-basics")
    if jx is not None and jx.message and jx.brief:
        b.append(f"<h3>원문과 브리프: {tlink(jx)}</h3><p>왼쪽이 과제 원문({len(jx.message):,}자), 오른쪽이 Main의 브리프({len(jx.brief):,}자)이자 리뷰어가 받은 '요청'입니다. "
                 f"사람이 본 실패 분석은 이 트라이얼의 리뷰가 '브리프의 틀린 공식에 맞춰 두 번 통과시켰다'고 적었습니다({S('why-fail-fixenv-20261126', 'L39', 'why-fail-fixenv-20261126.md:39')}).</p>"
                 f"<div class='grid2'><div class='box'><b>과제 원문</b>{pg.block(jx.message, 4000)}</div><div class='box'><b>Main 브리프 = 리뷰어의 요청</b>{pg.block(jx.brief, 5000)}</div></div>")
    th = "".join(f"<th>{e(lab)}</th>" for k, lab in arms)
    row = lambda name, f: f"<tr><td>{name}</td>" + "".join(f"<td>{f(k)}</td>" for k in REVIEW_ARMS) + "</tr>"
    models = {k: ", ".join(sorted({x["model"] for x in revs[k]})) for k in REVIEW_ARMS}
    b.append("<h3>실험군별로 센 값</h3><div class='tw'><table><tr><th></th>" + th + "</tr>"
             + row("리뷰된 트라이얼 / 리뷰 / 리뷰어 대화", lambda k: f"{len(reviewed[k])} / {nreviews[k]} / {len(revs[k])}")
             + row("리뷰어 모델", lambda k: e(models[k]))
             + row("요청 = Main 브리프", lambda k: f"{req_brief[k]}/{len(reviewed[k])}")
             + row("과제 원문 포함", lambda k: f"{req_msg[k]}/{len(reviewed[k])}")
             + "".join(row(e(lab), lambda k, key=key: str(sum(1 for x in revs[k] if key in x["blocks"]))) for key, _, lab in INPUT_BLOCKS)
             + row("테스트·빌드·재계산을 돌린 리뷰어", lambda k: f"{sum(1 for x in revs[k] if x['ran_test'])}/{len(revs[k])}")
             + row("Executor가 남긴 스크립트를 돌린 리뷰어", lambda k: f"{sum(1 for x in revs[k] if x['ran_script'])}/{len(revs[k])}")
             + row("리뷰 전후로 작업 다이제스트가 달라진 리뷰", lambda k: f"{changed[k]}/{nreviews[k]}")
             + row("리뷰어 bash 호출", lambda k: str(sum(x["nbash"] for x in revs[k])))
             + row("리뷰어 토큰 M (트라이얼 전체 중)", lambda k: f"{rv_tok[k] / 1e6:.1f} ({100 * rv_tok[k] / all_tok[k]:.0f}%)" if all_tok[k] else "-")
             + "</table></div>")
    b.append("<p class='dim'>'Executor가 남긴 스크립트': 리뷰어 첫 메시지의 파일 목록에 있는 .py/.sh/.js 파일을 리뷰어가 실행한 경우(파일 목록이 있는 대화만 판별 가능). "
             "'다이제스트가 달라짐': review 결과 첫 줄 뒤의 'Review changed the work' 문장. 리뷰어는 고치지 말라는 지시를 받지만 bash로 탐침 테스트 파일을 쓰고 지우거나 빌드·재계산을 돌려 파일이 바뀝니다. 무엇이 바뀌었는지는 기록되지 않습니다. "
             "R-terra의 jax 트라이얼은 리뷰 48번 실패 끝에 손으로 멈춰 데이터베이스가 없어 이 표에 없습니다(" + S("fixenv-rterra-jax-stopped", "", "fixenv-rterra-jax-stopped.md") + ").</p>")

    # ---- Q2
    b.append("<h2 id='q2'>2. 기준은 누가, 언제 쓰나</h2>"
             "<p>기준을 쓰는 쪽이 실험군마다 다릅니다. 리뷰어는 기준을 받으면 '믿지 말고 요청과 대조하라'는 말과 함께 받고, 빠진 것이 있을 때만 <code>added</code>로 덧붙일 수 있습니다.</p>")
    b.append("<h4>R, R-terra, 이전 환경 R, (그래프 없는) D</h4>" + flow_html([
        ("Main 브리프", "'끝나는 조건' 문장 정도", "main"), ("Executor", "기준 목록 없이 작업", "exec"), ("리뷰어 #1", "요청을 읽고 기준 C1…Cn을 스스로 씀", "rev"),
        ("Pivot", "그 목록을 고정(ledger)", "pivot"), ("리뷰어 #2…", "같은 목록을 다시 판정, 빠진 것만 added", "rev")]))
    b.append("<h4>D(그래프를 쓴 경우), DF</h4>" + flow_html([
        ("Executor", "graph: 요구 항목 + 노드별 시나리오·통과 조건", "exec"), ("빌더 (DF)", "노드 하나와 그 기준을 받아 만듦", "bld"),
        ("리뷰어", "그래프를 '믿지 말고' 요청과 대조. 매번 그래프를 다시 받고 고정하지 않음", "rev")]))
    b.append("<h4>T (체크 게이트, 리뷰어 없음)</h4>" + flow_html([
        ("Executor", "바꾸기 전에 체크(파일+명령+해석) 등록", "exec"), ("Pivot", "지금 실패해야 받음", "chk"), ("Executor", "작업", "exec"),
        ("Pivot", "ready 때 등록된 체크 중 하나라도 통과해야 수락", "chk")]))
    first_src = {k: collections.Counter(("given" if v["given"] else "own") for t in reviewed[k] for v in t.rv["verdicts"][:1]) for k in REVIEW_ARMS}
    ncrit = {k: [len(t.rv["verdicts"][0]["criteria"]) for t in reviewed[k] if t.rv["verdicts"]] for k in REVIEW_ARMS}
    b.append("<div class='tw'><table><tr><th></th>" + th + "</tr>"
             + row("첫 리뷰가 받은 기준: 없음 → 스스로 씀", lambda k: str(first_src[k]["own"]))
             + row("첫 리뷰가 받은 기준: Executor 그래프", lambda k: str(first_src[k]["given"]))
             + row("그래프를 리뷰어에게 넘긴 트라이얼", lambda k: f"{graph_trials[k]}/{len(reviewed[k])}")
             + row("첫 리뷰의 기준 개수 (중앙값)", lambda k: f"{statistics.median(ncrit[k]):g}" if ncrit[k] else "-")
             + row("모든 리뷰에서 added로 덧붙인 기준", lambda k: str(added_crit[k]))
             + "</table></div>")
    b.append(f"<details open><summary>근거가 되는 글 (그대로)</summary>"
             f"<p>{S('review-ts', 'L124', 'review.ts:124-125')}: 그래프를 넘길 때 붙는 말</p>{pg.block(git_lines(REVIEWER_REF, 'extensions/agent-subagent/src/review.ts', 124, 125))}"
             f"<p>{S('reviewer-md', 'L44', 'reviewer.md:44-45')}: 고정 기준</p>{pg.block(git_lines(REVIEWER_REF, 'extensions/agent-subagent/prompts/reviewer.md', 44, 45))}"
             f"<p>{S('reviewer-md', 'L13', 'reviewer.md:13-14')}: 기준이 없을 때</p>{pg.block(git_lines(REVIEWER_REF, 'extensions/agent-subagent/prompts/reviewer.md', 13, 14))}"
             f"<p>{S('ledger-ts', 'L56', 'ledger.ts:56-58')}, {S('ledger-ts', 'L109', '109-117')}: 그래프가 있으면 고정 목록을 쓰지 않고, 없으면 첫 리뷰의 기준이 목록이 됨</p>"
             f"{pg.block(git_lines(REVIEWER_REF, 'extensions/agent-subagent/src/ledger.ts', 56, 58) + chr(10) + '…' + chr(10) + git_lines(REVIEWER_REF, 'extensions/agent-subagent/src/ledger.ts', 109, 117))}"
             f"<p>설계 문서 {S('builder-review-design', 'L126', 'builder-review-design.md:126-139')}: '기준은 공유하고, 독립성은 다른 데서 온다'(새 맥락, 사후 탐침, 실행 증거, 모델 다양성)</p></details>")

    # ---- Q3
    b.append("<h2 id='q3'>3. 리뷰어는 기준 밖을 보나, 그리고 채점과 맞나</h2>"
             "<p>결함은 명령과 출력이 있는 지적만 셉니다(그것만 실패를 만듦). 결함마다 어느 기준에 걸렸는지 리뷰어가 적은 <code>criterion</code>으로 나눴습니다: "
             "받은 목록(그래프·고정 기준), 자기가 쓴 목록, <code>added</code>로 덧붙인 기준, 어디에도 안 묶임.</p>")
    b.append("<h3 id='q3a'>(a) 기준 밖에서 잡은 것</h3><div class='tw'><table><tr><th>결함이 묶인 곳</th>" + th + "</tr>"
             + row("받은 기준 (그래프·고정)", lambda k: str(ties[k]["given"]))
             + row("리뷰어 자기 목록", lambda k: str(ties[k]["own"]))
             + row("<b>added 기준</b>", lambda k: f"<b>{ties[k]['added']}</b>")
             + row("<b>어디에도 안 묶임</b>", lambda k: f"<b>{ties[k]['none']}</b>")
             + row("메모(명령·출력 없음, 막지 않음)", lambda k: str(notes[k]))
             + "</table></div>")
    if outside:
        b.append("<ul>" + "".join(
            f"<li>{tlink(t)} · {tlink(t, v['cid'], '리뷰어 대화')} · {e('added 기준 ' + str(d['criterion']) if d['tie'] == 'added' else '기준 없음')}: “{e(str(d['claim'])[:260])}” → 채점 {e(t.reward)}</li>"
            for k, t, v, d in outside) + "</ul>")
    b.append(f"<p class='dim'>메모: 위 {len(outside)}개 중 {len(note_like)}개({e(', '.join(sorted({x[1].source for x in note_like})))})는 리뷰어가 'NOTE'·'Note (non-blocking)'라고 적고도 명령과 출력을 붙여, 코드가 결함으로 센 것입니다. 결함은 명령+출력 유무로만 가려집니다({S('finding-ts', 'L15', 'finding.ts:15-17')}).</p>")

    b.append(f"<h3 id='q3b'>(b) 리뷰어가 통과시켰는데 채점이 떨어뜨린 것</h3>"
             "<p>ready는 마지막 리뷰가 pass일 때만 받아들여지므로, 리뷰가 있는 실험군의 '틀린 ready'는 모두 리뷰어가 통과시킨 일입니다.</p>"
             "<div class='tw'><table><tr><th></th>" + th + "</tr>"
             + row("리뷰된 트라이얼", lambda k: str(len(reviewed[k])))
             + row("마지막 리뷰 pass → ready → 채점 실패", lambda k: f"<b>{len(pass_fail[k])}</b>")
             + row("그중 버전별 유효성 확인됨", lambda k: str(sum(1 for t in pass_fail[k] if not EVALUATION.audit(t.evaluation_key))))
             + row("트라이얼 (†: 버전별 유효성 미충족)", lambda k: " ".join(f"<a href='{trial_href(t)}'>{e(t.source.replace('swe-pro-v2-', '').replace('sb-', '')[:16])}</a>{'†' if EVALUATION.audit(t.evaluation_key) else ''}" for t in pass_fail[k]))
             + "</table></div>")
    wf = _why_fail_review_table()
    if wf:
        b.append(f"<p>고정 환경 R과 R-terra의 실패 20건은 사람이 하나씩 판정했습니다. '리뷰가 채점된 결함에 한 일'({S('why-fail-fixenv-20261126', 'L52', 'why-fail-fixenv-20261126.md:52-59')}):</p>"
                 "<div class='tw'><table><tr><th>리뷰가 한 일</th><th>R</th><th>R-terra</th></tr>" + "".join(f"<tr id='wf{n}'>" + "".join(f"<td>{e(c)}</td>" for c in cells) + "</tr>" for n, cells in wf) + "</table></div>"
                 "<p class='dim'>induced = 리뷰의 요구가 채점되는 칸을 망가뜨림 · saw, passed = 리뷰어 자신의 출력에 틀린 칸이 보였는데 pass · missed = 채점되는 결함을 보지 않음 · caught, unfixed = 제대로 잡았지만 Executor가 못 고침. 과제별 근거는 같은 문서의 표.</p>")

    b.append("<h3 id='q3c'>(c) 리뷰 루프: 실패 → 수정 → 통과</h3><p>리뷰 순서: ✓ 통과, ✕ 결함으로 실패, ∅ 리뷰어가 판정 없이 끝나 실패로 처리.</p>"
             "<div class='tw'><table><tr><th></th>" + th + "</tr>"
             + row("통과만", lambda k: f"{len(onlyp[k])} <span class='dim'>(채점 통과 {sum(1 for t in onlyp[k] if ok(t))})</span>")
             + row("실패 뒤 통과", lambda k: f"<b>{len(loops[k])}</b> <span class='dim'>(채점 통과 {sum(1 for t in loops[k] if ok(t))})</span>")
             + row("실패로 끝남", lambda k: f"{len(endfail[k])} <span class='dim'>(blocked 등)</span>")
             + "</table></div><ul>")
    for k, lab in arms:
        for t in loops[k] + endfail[k]:
            b.append(f"<li>{e(lab)} · <a href='{trial_href(t)}#review'>{e(t.source)}</a> {seq_chips(t)} → {e(t.outcome)}, {grade_chip(t)}</li>")
    b.append("</ul>" + f"<p>통과 뒤에도 루프가 돕니다. DF에서는 pass와 함께 온 메모를 고치느라 파일을 바꿔 통과가 무효가 되고 다시 리뷰한 일이 7개 트라이얼, 14번 있었습니다({S('dev-v1-dag-forced', 'L173', 'dev-v1-dag-forced.md:173-202')}). "
                      f"상한이 사실상 없어서 R-terra jax는 48번 실패하고 손으로 멈췄습니다(실패 3번부터 ready 거절 문구가 blocked를 요구할 뿐, review는 계속 부를 수 있음: {S('gate-ts', 'L31', 'gate.ts:31-36')}).</p>")

    b.append("<h3 id='q3d'>(d) 리뷰어가 증거와 어긋난 판정을 낸 것</h3>"
             f"<p>자기 기준을 <b>missed</b>나 <b>unproven</b>으로 적고도 <b>pass</b>를 준 기준 {len(contra)}개(판정 {len({id(v) for k, t, v, c in contra})}번). 당시 코드는 열린 결함만 막고 기준 결과는 보지 않았습니다.</p><div class='tw'><table><tr><th>트라이얼</th><th>기준과 결과</th><th>리뷰어가 적은 근거</th><th>채점</th></tr>")
    for k, t, v, c in contra:
        b.append(f"<tr><td>{tlink(t)}<br>{tlink(t, v['cid'], '리뷰어 대화')}</td><td><b>{e(c['id'])} {e(c['result'])}</b>: {e(c['statement'])}</td><td>{pg.block(c['evidence'] or '', 900)}</td><td>{chip(e(t.reward), 'ok' if ok(t) else 'bad')}</td></tr>")
    b.append("</table></div>")
    msg = git("show", "-s", "--format=%h %ad %s%n%n%b", "--date=short", "79c09a4", cwd=REPO)
    b.append("<p>이 일은 벤치 뒤에 Pivot에서 고쳐졌지만(아래 커밋, feat/agent-roles에 있음), 이 페이지의 어떤 실험군도 고친 코드로 돌지 않았습니다.</p>"
             f"<details><summary>커밋 79c09a4 메시지</summary>{pg.block(msg[:1600], 2000)}</details>")
    if invalid_prev:
        b.append("<p>다음 리뷰어가 앞 리뷰어의 결함을 '처음부터 결함이 아니었음(invalid)'으로 뒤집은 경우:</p><ul>" + "".join(
            f"<li>{tlink(t)} · {tlink(t, v['cid'], '리뷰어 대화')} · {e(p[0])}: “{e(str(p[2])[:240])}” → 채점 {e(t.reward)}</li>" for k, t, v, p in invalid_prev) + "</ul>")

    # ---- Q4
    b.append("<h2 id='q4'>4. 빌더, Executor, 리뷰어, 체크 게이트: 누가 무엇을 하나</h2>")
    roles = [
        ("Main", "과제 원문", "Ticket 브리프(리뷰어의 '요청'이 됨)", "Ticket을 열지, 직접 답할지", "모든 Pivot 실험군"),
        ("Executor", "브리프 + 규칙(시스템 프롬프트)", "작업 전부. D/DF: 그래프(기준), T: 체크", "언제 review/report할지, 반박", "모든 Pivot 실험군"),
        ("빌더", "Executor가 쓴 노드 지시(대화 못 봄)", "노드 하나의 결과물과 증거", "없음: '판단하지도 보고하지도 말라'", "D(선택), DF(필수)"),
        ("리뷰어", "reviewer.md + 브리프 + 폴더 + (기준, 결함, 반박)", "R 계열: 첫 리뷰의 기준 목록", "pass/fail (ready 게이트가 따름)", "R, R-terra, 이전 R, D, DF"),
        ("체크 게이트", "Executor가 등록한 파일과 명령", "없음 (Pivot이 명령을 돌림)", "체크 하나라도 통과해야 ready", "T"),
        ("DAG 게이트", ".pivot/graph.json과 delegate 기록", "없음", "2개 이상 노드 + 끝난 위임 1회 없이는 ready 거절", "DF"),
    ]
    b.append("<div class='tw'><table><tr><th>역할</th><th>받는 것</th><th>쓰는 것</th><th>결정하는 것</th><th>실험군</th></tr>" + "".join(f"<tr><td><b>{e(a)}</b></td><td>{e(c)}</td><td>{e(d)}</td><td>{e(f)}</td><td>{e(g)}</td></tr>" for a, c, d, f, g in roles) + "</table></div>")
    b.append(f"<p class='dim'>빌더 프롬프트 {S('builder-md', '', 'bench/harbor/agents/builder.md')}: “Build exactly the node you are given, against its criteria. … Do not judge whether the work passes and do not report; the coordinator and the reviewer do that.” "
             f"설계의 역할 표: {S('builder-review-design', 'L112', 'builder-review-design.md:112-124')}.</p>")
    b.append("<div class='diag3'><div><h4>R: 리뷰 게이트</h4>" + seq_svg([("x", "Executor", "exec"), ("v", "Pivot", "pivot"), ("r", "리뷰어", "rev")], [
        ("x", "x", "직접 작업", ""), ("x", "v", "review()", ""), ("v", "r", "브리프+폴더", ""), ("r", "r", "기준 작성·판정", ""),
        ("r", "v", "verdict", ""), ("v", "x", "pass / fail", "r"), ("x", "v", "report ready", ""), ("v", "v", "마지막 리뷰 pass?", "n")], col=126, label="R")
        + "</div><div><h4>DF: 그래프 + 빌더 + 리뷰</h4>" + seq_svg([("x", "Executor", "exec"), ("b", "빌더", "bld"), ("v", "Pivot", "pivot"), ("r", "리뷰어", "rev")], [
        ("x", "v", "graph: 기준", ""), ("x", "b", "delegate(노드)", ""), ("b", "x", "마지막 말", "r"), ("x", "v", "review()", ""),
        ("v", "r", "브리프+그래프", ""), ("r", "v", "verdict", ""), ("v", "x", "pass / fail", "r"), ("x", "v", "report ready", ""),
        ("v", "v", "리뷰 pass + DAG 조건?", "n")], col=126, label="DF")
        + "</div><div><h4>T: 체크 게이트</h4>" + seq_svg([("x", "Executor", "exec"), ("v", "Pivot", "chk")], [
        ("x", "v", "check(파일, 명령)", ""), ("v", "v", "지금 실패해야 등록", "n"), ("x", "x", "직접 작업", ""), ("x", "v", "report ready", ""),
        ("v", "v", "체크를 돌려 하나라도 통과?", "n")], col=126, label="T") + "</div></div>")
    TT = {k: [t for t in primary[k].values() if not t.invalid and getattr(t, "rv", None) is not None] for k in ("P", "T") + tuple(REVIEW_ARMS)}
    cols = [("P", "P"), ("T", "T")] + arms
    th2 = "".join(f"<th>{e(lab)}</th>" for k, lab in cols)
    row2 = lambda name, f: f"<tr><td>{name}</td>" + "".join(f"<td>{f(k)}</td>" for k, _ in cols) + "</tr>"
    b.append("<div class='tw'><table><tr><th></th>" + th2 + "</tr>"
             + row2("완료를 판단하는 쪽", lambda k: {"P": "Executor 자신", "T": "Executor가 쓴 체크", "D": "리뷰어", "DF": "리뷰어 + DAG 게이트"}.get(k, "리뷰어"))
             + row2("delegate 호출 / 빌더 대화", lambda k: f"{sum(len(t.rv['delegates']) for t in TT[k])} / {sum(t.rv['builders'] for t in TT[k])}")
             + row2("등록된 체크 (트라이얼)", lambda k: f"{sum(1 for t in TT[k] for c in t.rv['checks'] if c['ok'])} ({sum(1 for t in TT[k] if t.rv['checks'])})")
             + row2("ready 거절", lambda k: str(sum(1 for t in TT[k] for r in t.rv["reports"] if r["refused"])))
             + row2("통과 / 채점된 트라이얼 · 틀린 ready · 분모 밖", lambda k: tally_html(counts(primary[k])))
             + "</table></div>")
    b.append("<p class='dim'>P, T, R, R-terra는 같은 고정 환경이고, R0, D, DF는 이전 환경입니다. 환경이 다른 열끼리는 비교하지 않습니다. 실험군 차이 3개 이하는 노이즈로 봅니다(각 보고서의 규칙).</p>")
    df = primary["DF"].get("template-08-03")
    if df is not None and getattr(df, "rv", None) and df.rv["delegates"]:
        task = df.rv["delegates"][0]["task"]
        line = next((ln for ln in task.splitlines() if "Dividend Per Share" in ln), "")
        vlog = df.dir / "verifier/item-1.log"
        first_err = vlog.read_text(errors="replace").splitlines()[0] if vlog.exists() else ""
        if line:
            b.append(f"<h3>예: {tlink(df)}</h3><p>Executor가 그래프와 함께 빌더에게 수식까지 적어 넘겼습니다(<code>{e(line.strip())}</code>). 빌더는 그대로 만들었고, 리뷰어는 Executor 그래프의 기준으로 판정해 pass를 줬고, "
                     f"채점기는 바로 그 칸에서 떨어뜨렸습니다: <code>{e(first_err)}</code>. 같은 과제의 R은 부호 없이 <code>C27=C26/C24</code>로 통과했습니다({S('why-fail-fixenv-20261126', 'L29', 'why-fail-fixenv-20261126.md:29')}). "
                     f"{tlink(df, None, '트라이얼 페이지')}의 위임 표와 리뷰 라운드를 보세요.</p>")
    b.append("<h3>#12 (feat/agent-roles)로 바뀐 것</h3><p>T는 P(리뷰어 없음, Executor가 원문도 봄, 스킬 전달)에 체크 게이트, pstack-tdd 먼저 읽기, principle-* 스킬을 더한 것입니다. 리뷰어 자리에 오는 것은 다른 대화가 아니라 Executor가 쓴 명령입니다.</p>")
    b.append("<pre class='diff'>" + e("\n".join([
        " Executor 시스템 프롬프트",
        "-  agent-roles: \"Before you report ready, call `review`: a reviewer in a fresh context …\"",
        "+  agent-checks: \"Before you change anything, write one check (a test or a script) …\"",
        " Executor 도구",
        "-  review, delegate  (리뷰어 하위 대화: read, bash, verdict)",
        "+  check             (Pivot이 Executor의 bash로 명령을 돌림)",
        " 기준을 쓰는 쪽",
        "-  첫 리뷰어 (요청에서), 이후 고정 · D/DF는 Executor 그래프",
        "+  Executor (체크 파일 + interpretation), 읽기마다 체크 하나",
        " ready 게이트",
        "-  마지막 review가 pass이고 그 뒤 파일이 바뀌지 않음",
        "+  등록된 체크 중 하나가 지금 통과 (체크 파일이 바뀌면 보고에 표시만)",
        " 판단의 독립성",
        "-  새 맥락의 다른 대화 (같은 모델 또는 terra)",
        "+  없음: 판단 기준을 Executor가 쓰고, 판단은 명령의 종료 코드",
    ])) + "</pre>")
    sec = next((t.rv["exec_sections"].get("agent-checks") for t in primary["T"].values() if getattr(t, "rv", None) and t.rv["exec_sections"].get("agent-checks")), None)
    if sec:
        b.append(f"<details open><summary>T의 Executor가 실제로 받은 agent-checks 섹션 (그대로)</summary>{pg.block(sec, 3000)}</details>")
    b.append(f"<p class='dim'>커밋: {S('agent-checks-index', '', 'agent-checks/index.ts')}, {S('agent-checks-checks', '', 'checks.ts')} (experiment/bench-t). "
             "feat/agent-roles에는 리뷰어 쪽 고침도 들어갔습니다(79c09a4: missed/unproven이면 pass 거절, c74b8b4 #9: Ticket당 리뷰 예산). 아래는 reviewer.md의 그 차이입니다. 리뷰어 실험군은 모두 그 전 코드(0bb6daf)로 돌았습니다.</p>")
    b.append(pg.block(git("diff", REVIEWER_REF, "origin/feat/agent-roles", "--", "extensions/agent-subagent/prompts/reviewer.md", cwd=REPO), 6000, "diff"))

    # ---- blind spots and open questions
    b.append("<h2 id='blind'>리뷰어가 볼 수 없는 것</h2><ul>"
             f"<li><b>사람의 원래 글.</b> 리뷰어가 대조하는 '요청'은 Main의 브리프입니다({tot(req_brief)}/{n_rt}). Main이 덧붙이거나 바꾼 해석(예: jax 브리프의 추측)은 리뷰어에게 사람의 요청으로 보입니다.</li>"
             "<li><b>정답과 채점기.</b> 채점은 리뷰 뒤 새 컨테이너에서 돕니다. 실패의 대부분이 과제 글이 정하지 않은 관례(부호, 빈칸을 채울지)에서 나오는데, 리뷰어도 Executor와 같은 읽기를 다시 만들어 냅니다.</li>"
             "<li><b>Executor가 왜 그렇게 했는지.</b> 대화, 생각, 진행 보고가 없습니다. 판단 근거는 파일과 반박(명령+출력)뿐입니다.</li>"
             "<li><b>Executor의 규칙.</b> agent-roles, pivot-self-check, Executor instructions 같은 섹션이 리뷰어에게 없습니다. 스킬 목록은 같은 것을 받지만, Executor가 그 스킬을 따랐는지는 결과물로만 판단합니다.</li>"
             "<li><b>앞 리뷰어의 추론.</b> 다음 리뷰어는 고정 기준과 열린 결함만 받고, 앞 리뷰어가 무엇을 돌려 봤는지는 모릅니다.</li>"
             "<li><b>자기 리뷰가 바꾼 것.</b> 리뷰 전후 다이제스트만 비교해 '바뀜'을 알리고, 무엇이 바뀌었는지는 남기지 않습니다.</li></ul>")
    replay_link = ("<a href='reviewer-task.html'>짝 비교 재검토 결과</a>를 보세요."
                   if (RES / "reviewer_task.json").is_file() else "이 트라이얼에서는 측정하지 않았습니다.")
    b.append("<h2 id='open'>열린 질문</h2><ul>"
             f"<li>리뷰어에게 과제 원문을 브리프와 함께 주면(P에서 Executor에게 한 것처럼) 브리프가 만든 오류를 잡을까? {replay_link}</li>"
             f"<li>missed/unproven이면 pass를 막는 고침(79c09a4)과 리뷰 예산(#9)은 리뷰어가 있는 어떤 벤치 실행에도 들어가지 않았습니다. 위 (d)의 판정 {len({id(v) for k, t, v, c in contra})}번이 그 고침으로 실패가 됐을지, 그 뒤 Executor가 고쳤을지는 모릅니다.</li>"
             "<li>리뷰어가 Executor의 검사 스크립트를 돌린 경우, 같은 읽기를 공유해 놓친 것이 더 많은가? 이 페이지는 실행 여부만 셉니다.</li>"
             "<li>리뷰 실험군과 체크 게이트(T) 사이의 차이는 각 보고서의 노이즈 규칙(3개 이하) 안에 있습니다. 리뷰어의 효과를 따로 재려면 같은 환경에서 리뷰만 켜고 끈 비교가 필요합니다.</li>"
             "<li>'Review changed the work'가 뜬 리뷰에서 무엇이 바뀌었는지(탐침 파일, 빌드 산출물, 재계산된 xlsx)는 기록이 없어 가르지 못했습니다.</li></ul>")
    b.append(f"<p class='dim'>생성: {datetime.now(KST).strftime('%Y-%m-%d %H:%M KST')} · <code>bench/explorer/build.py</code>의 <code>review_facts</code>, <code>render_reviewer</code></p>")
    (OUT / "reviewer.html").write_text(page("리뷰어는 무엇을 받고, 무엇을 판단하나", "".join(b)))


def render_reviewer_task():
    path = RES / "reviewer_task.json"
    if not path.is_file():
        return
    # Direct script invocation puts explorer/, not bench/, on the import path.
    sys.path.insert(0, str(HERE.parent))
    try:
        from replay import reviewer_task as replay
    finally:
        sys.path.pop(0)
    title = "리뷰어 입력 짝 비교"
    body = [f"<h1>{title}</h1>"]
    try:
        report = replay.read_json(path)
        if report["version"] != 1:
            raise ValueError("unsupported reviewer replay version")
        pairs = report["pairs"]
        summary = replay.summarize(pairs)
        body.append(f"<p>실행 방식: {e(report['backend'])}. 전체 {summary['pairs']}쌍, 정확성 집계 {summary['assessed_pairs']}쌍, "
                    f"요구사항 미확정 {summary['unsettled_pairs']}쌍, 무효 {summary['invalid_pairs']}쌍.</p>"
                    f"<p>오답→정답 {summary['true_flips']}쌍, 정답→오답 {summary['false_flips']}쌍.</p>")
        arm_names = dict(zip(replay.ARMS, ("브리프만", "원문 추가")))
        for arm, stats in summary["arms"].items():
            counts = [f"{stats[k]} ({stats[k + '_known']}/{len(pairs)}회)" if stats[k] is not None else "미기록"
                      for k in ("input_tokens", "output_tokens")]
            body.append(f"<p>{arm_names[arm]}: 유보 {stats['abstentions']}, 오류 {stats['errors']}, "
                        f"입력 토큰 {counts[0]}, 출력 토큰 {counts[1]}, {stats['seconds']:.3f}초.</p>")
        for pair in pairs:
            integrity = "원문 블록만 추가됨" if replay.task_only_change(pair) else "원문 외 차이 있음"
            body.append(f"<h2>{e(pair['id'])}</h2><p><b>{integrity}</b></p>"
                        f"<p>{e(replay.KINDS[pair['kind']])} · 사전 판정: {e(pair['label']['expected'] or '미확정')} · {e(pair['label']['basis'])}</p>")
            for arm, record in pair["arms"].items():
                body.append(f"<h3>{arm_names[arm]}: {e(record['verdict'] or '오류')}</h3>")
                body.append(f"<p>입력 토큰 {e(record['input_tokens'] if record['input_tokens'] is not None else '미기록')}, "
                            f"출력 토큰 {e(record['output_tokens'] if record['output_tokens'] is not None else '미기록')}, "
                            f"{record['seconds']:.3f}초.</p>")
                if "error" in record:
                    body.append(f"<p>{e(record['error'])}</p>")
                request = record["request"]
                config = json.dumps({k: v for k, v in request.items() if k != 'messages'}, ensure_ascii=False)
                body.append(f"<details><summary>전체 입력</summary><pre>{e(config)}</pre>")
                for message in request["messages"]:
                    body.append(f"<p>{e(message['role'])}</p><pre>{e(message['content'])}</pre>")
                body.append("</details>")
    except (OSError, ValueError, KeyError, TypeError) as exc:
        body = [f"<h1>{title}</h1><p class='bad'>재검토 결과를 읽을 수 없습니다: {e(exc)}</p>"]
    (OUT / "reviewer-task.html").write_text(page(title, "".join(body)), encoding="utf-8")


# ---------------------------------------------------------------- context
def load_ctx(every):
    ctx = {"every": every, "refs": {}}
    ctx["runs"] = {}
    for line in (BENCH / "runs.jsonl").read_text().splitlines():
        try:
            d = json.loads(line)
        except ValueError:
            continue
        job = d.get("job")
        key = Path(job).name if job else None
        if key:
            ctx["runs"][key] = d
        else:  # older records name the batch; their job dir is <date>__<batch>
            for jd in JOBS.glob(f"*__{d.get('batch')}"):
                ctx["runs"].setdefault(jd.name, d)
    # harness exposure: recomputed over every trial with the existing tool (it globs <dir>/*/*__*)
    ctx["exposure"] = {}
    for n, d in enumerate(job_roots()):
        outp = OUT / f"data/exposure-{n}.json"
        outp.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([sys.executable, str(HERE.parent / "tools/harness-exposure-audit.py"), str(d), "--json", str(outp)], capture_output=True, text=True)
        for x in (jload(outp, {}) or {}).get("found") or []:
            ctx["exposure"][x.get("trial")] = ("tools/harness-exposure-audit.py, 이 탐색기에서 다시 돌림", x.get("hits"))
    # answer-search: recomputed over every job used here with the existing tool
    jobs = sorted({str(t.dir.parent) for t in every})
    outp = OUT / "data/answer-search.json"
    outp.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([sys.executable, str(HERE.parent / "tools/answer-search-audit.py"), *jobs, "--json", str(outp)], capture_output=True, text=True)
    ctx["answer_search"] = jload(outp, []) or []
    # gating records for the items
    ctx["gates"] = {}
    # a grading bundle per item: prefer the T bundle (fixed env)
    ctx["grade_bundle"] = {}
    for t in every:
        if t.arm in ("T", "P", "R", "RT", "R0", "D", "DF", "U") and t.source not in ctx["grade_bundle"] and t.arm == "T":
            ctx["grade_bundle"][t.source] = t.bundle
    for t in every:
        ctx["grade_bundle"].setdefault(t.source, t.bundle)
    for s in {t.source for t in every}:
        rows = []
        for kind in ("oracle", "nop"):
            for gd in sorted((BENCH / "gate-jobs").glob(f"*{s.replace('sb-', '').replace('swe-pro-v2-', '')}*__{kind}")):
                rw = None
                for rj in gd.rglob("reward.json"):
                    rw = rel_rewards(rj)
                    break
                when = datetime.fromtimestamp(gd.stat().st_mtime, KST).strftime("%Y-%m-%d")
                rows.append(f"<li><code>gate-jobs/{e(gd.name)}</code> ({when}): {e(json.dumps(rw) if rw is not None else '보상 파일 없음')}</li>")
        if rows:
            ctx["gates"][s] = "<ul>" + "".join(rows) + "</ul>"
    return ctx


# ---------------------------------------------------------------- why-fail.html
# Data: the ```json why-fail-page``` block of results/why-fail-fixenv-all-arms-20261128.md (one source for the markdown
# and the page). Per-item evidence: results/why-fail-fixenv/<NN>-<item>.md, copied to src/why-fail-fixenv/.
WHY_FAIL_DOC = "why-fail-fixenv-all-arms-20261128"
WF_ARMS = [("R", "R"), ("RT", "R-terra"), ("P", "P"), ("T", "T")]


def why_fail_data():
    f = RES / f"{WHY_FAIL_DOC}.md"
    m = re.search(r"^```json why-fail-page\n(.*?)\n```", f.read_text(), re.S | re.M) if f.exists() else None
    return json.loads(m.group(1)) if m else None


def render_why_fail(primary):
    d = why_fail_data()
    if d is None:
        (OUT / "why-fail.html").write_text(page("실패 원인", f"<h1>실패 원인</h1><p class='bad'>results/{WHY_FAIL_DOC}.md 의 why-fail-page 데이터를 읽지 못했습니다.</p>"))
        return
    cats = d["cats"]  # code -> [label, tone, one-line description]
    chip = lambda code, txt=None: f"<span class='chip t-{cats[code][1]}'>{e(txt or cats[code][0])}</span>"
    b = [f"<h1>{e(d['title'])}</h1>", "".join(f"<p class='lead'>{e(x)}</p>" for x in d["lead"])]
    # 1. grid
    b.append("<h2>한눈에: 과제 × 실험군</h2><p>" + e(d["grid_note"]) + "</p>")
    b.append("<div class='tw'><table class='main wfg'><tr><th>#</th><th>과제</th>" + "".join(f"<th>{e(lab)}</th>" for _, lab in WF_ARMS) + "<th>같은 실패인가</th></tr>")
    for it in d["items"]:
        row = f"<tr><td>{e(it['num'])}</td><td><a href='#i{e(it['num'])}'>{e(it['item'])}</a><br><span class='dim'>{e(it['validity'])}</span></td>"
        for k, _ in WF_ARMS:
            a = it["arms"][k]
            t = primary.get(k, {}).get(it["item"])
            inner = chip(a["cat"]) + (f"<br><span class='dim'>{e(a['note'])}</span>" if a.get("note") else "")
            row += f"<td>" + (f"<a class='chipa' href='{trial_href(t)}'>{inner}</a>" if t else inner) + "</td>"
        b.append(row + f"<td>{e(it['same_short'])}</td></tr>")
    b.append("</table></div><p class='dim'>" + " ".join(f"{chip(c)} {e(v[2])}" for c, v in cats.items()) + "</p>")
    # 2. counts per arm
    order = [c for c in cats if c != "pass"]
    cnt = {k: collections.Counter(it["arms"][k]["cat"] for it in d["items"] if it["arms"][k]["cat"] != "pass") for k, _ in WF_ARMS}
    b.append("<h2>실험군별: 실패 원인 수</h2><p>" + e(d["count_note"]) + "</p>")
    b.append(bars_html([(e(lab), [(cnt[k][c], cats[c][1], f"{cats[c][0]} {cnt[k][c]}") for c in order],
                         f"실패 {sum(cnt[k].values())}") for k, lab in WF_ARMS],
                       max(sum(cnt[k].values()) for k, _ in WF_ARMS) or 1, [(cats[c][1], cats[c][0]) for c in order]))
    b.append("<div class='tw'><table class='main'><tr><th>원인</th>" + "".join(f"<th>{e(lab)}</th>" for _, lab in WF_ARMS) + "</tr>"
             + "".join(f"<tr><td>{chip(c)}</td>" + "".join(f"<td>{cnt[k][c] or ''}</td>" for k, _ in WF_ARMS) + "</tr>" for c in order)
             + "<tr><td><b>실패 합</b></td>" + "".join(f"<td><b>{sum(cnt[k].values())}</b></td>" for k, _ in WF_ARMS) + "</tr></table></div>")
    if d.get("system_note"):
        b.append(f"<p class='callout'>{e(d['system_note'])}</p>")
    # 3. one card per item
    b.append("<h2>과제마다: 어디서 틀렸나</h2><p>" + e(d["card_note"]) + "</p>")
    for it in d["items"]:
        h = [f"<div class='box' id='i{e(it['num'])}'><h3>{e(it['num'])} {e(it['item'])} <span class='dim'>{e(it['validity'])}</span></h3>",
             "<p>" + " ".join(f"{e(lab)} {chip(it['arms'][k]['cat'])}" for k, lab in WF_ARMS) + "</p>",
             f"<p>{e(it['story'])}</p>",
             flow_html([(e(t), e(x), tone) for (t, x), tone in zip(it["where"], ("person", "exec", "grade"))])]
        if it.get("check"):
            h.append("<div class='grid2'>" + "".join(f"<div class='box'><b>{e(t)}</b><pre>{e(x)}</pre></div>" for t, x in it["check"]) + "</div>")
        h.append(f"<p><b>실험군끼리</b> {e(it['same'])}</p><p><b>Pivot이 바꿀 수 있나</b> {e(it['system'])}</p>")
        if it.get("pre"):
            h.append(f"<p class='dim'>이전 환경: {e(it['pre'])}</p>")
        h.append(f"<p class='dim'>근거(파일:줄, 대화 항목 E번호): <a href='src/why-fail-fixenv/{e(it['file'])}.html'>why-fail-fixenv/{e(it['file'])}.md</a></p></div>")
        b.append("".join(h))
    # 4. implications
    b.append("<h2>Pivot에 주는 의미</h2><p>" + e(d["impl_note"]) + "</p><div class='tw'><table class='main'><tr><th>원인</th><th>구조 변경</th><th>움직일 과제</th></tr>"
             + "".join(f"<tr><td>{chip(c) if c in cats else e(c)}</td><td>{e(ch)}</td><td>{e(items)}</td></tr>" for c, ch, items in d["impl"]) + "</table></div>")
    b.append(f"<p class='dim'>전체 글: <a href='src/{WHY_FAIL_DOC}.html'>{WHY_FAIL_DOC}.md</a> · R/R-terra 원래 분석: <a href='src/why-fail-fixenv-20261126.html'>why-fail-fixenv-20261126.md</a></p>")
    (OUT / "why-fail.html").write_text(page("실패 원인: 4개 실험군", "".join(b)))


def configure(argv: list[str]) -> None:
    global BENCH, JOBS, RES, OUT, REPO, DEFECTS_URL, RUBRIC_COVERAGE, EVALUATION
    ap = argparse.ArgumentParser(description="Build the bench trial explorer, a static site.")
    ap.add_argument("bench", type=Path, help="the bench directory: jobs/, bundles/, results/, lists/, runs.jsonl")
    ap.add_argument("--out", type=Path, help="where the site goes (default <bench>/results/explorer)")
    ap.add_argument("--repo", type=Path, default=HERE.parents[1], help="the Pivot checkout to read with git show")
    ap.add_argument("--defects-url", help="the page that explains the defective items, linked from their pages")
    ap.add_argument("--rubric-coverage", type=Path, help="rubric audit JSON (default <bench>/results/rubric_coverage.json)")
    ap.add_argument("--manifest", type=Path, default=evaluation.DEFAULT_MANIFEST)
    a = ap.parse_args(argv)
    EVALUATION = evaluation.Manifest.load(a.manifest)
    BENCH = a.bench.expanduser().resolve()
    JOBS, RES = BENCH / "jobs", BENCH / "results"
    OUT = (a.out or RES / "explorer").expanduser().resolve()
    RUBRIC_COVERAGE = a.rubric_coverage
    REPO, DEFECTS_URL = a.repo.expanduser().resolve(), a.defects_url


def main():
    configure(sys.argv[1:])
    for sub in ("t", "items", "src", "assets", "data", "full"):
        p = OUT / sub
        if p.exists():
            shutil.rmtree(p)
        p.mkdir(parents=True)
    (OUT / "assets/style.css").write_text(CSS + tone_css())
    (OUT / "assets/app.js").write_text(JS)
    primary, every = discover()
    ctx = load_ctx(every)
    render_sources(ctx)
    for n, t in enumerate(every, 1):
        try:
            render_trial(t, ctx)
        except Exception as ex:  # a broken trial must not stop the site; it is reported on its page and here
            import traceback
            tb = traceback.format_exc()
            print("FAILED", t.name, ex, file=sys.stderr)
            (OUT / "t" / t.name).mkdir(parents=True, exist_ok=True)
            (OUT / "t" / t.name / "index.html").write_text(page(t.name, f"<h1>{e(t.name)}</h1><p class='bad'>이 트라이얼 페이지를 만들지 못했습니다.</p><pre>{e(tb)}</pre>", 2))
            t.cmp, t.has_db, t.tokens, t.tool_calls = None, False, None, None
        if n % 20 == 0:
            print(f"{n}/{len(every)} trials", file=sys.stderr)
    sources = sorted({t.source for t in every}, key=lambda s: min(t.num for t in every if t.source == s))
    ctx["crosscheck"] = crosscheck(primary)
    for s in sources:
        by_arm = {k: primary[k][s] for k in primary if s in primary[k]}
        render_item(s, by_arm, [t for t in every if t.source == s], ctx)
    render_index(primary, every, sources, ctx)
    render_method(ctx)
    render_reviewer(primary, ctx)
    render_reviewer_task()
    render_why_fail(primary)
    print(f"done: {len(every)} trials, {len(sources)} items, redacted {REDACTED[0]}", file=sys.stderr)


if __name__ == "__main__":
    main()
