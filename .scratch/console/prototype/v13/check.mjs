// Walks prototype v13 in Chromium at 1440x900 by clicking the real controls, once per session style
// (A = Pi coding agent, B = Pivot renderer), and checks the frame: the clean default (only the Inbox sidebar and the
// body), the five activity views, collapsing both sidebars, moving the primary sidebar right, status-bar segments
// opening their view, the queue living only in the bottom panel, no emoji in the product, every scenario step,
// 390 px phones, and the guide page with its deep links. Screens go to screens/.
// With no URL it serves this directory itself on 127.0.0.1 (the shared python http.server resets bursts of
// parallel requests, which made page loads fail at random); with a URL it checks that server instead:
//   PLAYWRIGHT_DIR=<a dir whose node_modules holds playwright> node check.mjs [url of v13/] [screens dir]
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
const require = createRequire(`${process.env.PLAYWRIGHT_DIR ?? process.cwd()}/`);
const { chromium } = require("playwright");
const HERE = fileURLToPath(new URL(".", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png" };
let server = null;
if (!process.argv[2]) {
  server = createServer(async (req, res) => {
    let path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^\/+/, "");
    if (path === "" || path.endsWith("/")) path += "index.html";
    try { res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" }).end(await readFile(join(HERE, path))); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
}
const ROOT = process.argv[2] ?? `http://127.0.0.1:${server.address().port}/`;
const BASE = `${ROOT}console/`;
const OUT = process.argv[3] ?? fileURLToPath(new URL("./screens", import.meta.url));
const results = [];
const ok = (name, cond, info = "") => { results.push(!!cond); console.log(cond ? "PASS" : "FAIL", name, info === "" ? "" : `· ${info}`); };
const browser = await chromium.launch();
const errors = [];

// One context per page, closed with it. A load that never renders reports the page's own errors and failed requests.
async function open(w, h, q = "") {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on("close", () => ctx.close());
  p.on("pageerror", (e) => errors.push(`${q}: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error") errors.push(`${q}: ${m.text()}`); });
  p.on("requestfailed", (r) => errors.push(`${q}: ${r.url()} ${r.failure() && r.failure().errorText}`));
  await p.goto(BASE + q);
  await p.waitForSelector("#scn [data-step-id]", { state: "attached", timeout: 10000 }).catch((e) => { throw new Error(`${q} did not render: ${errors.join(" | ") || e.message}`); });
  return p;
}
const count = (p, sel) => p.$$eval(sel, (n) => n.length);
const text = (p, sel) => p.textContent(sel);
const attr = (p, sel, a) => p.getAttribute(sel, a);
const stepId = (p) => p.getAttribute("#scn [data-step-id]", "data-step-id");
const inbox = async (p) => ((await count(p, "[data-count=inbox]")) ? +(await text(p, "[data-count=inbox]")) : 0);
const segs = (p) => p.$$eval("#status .seg-b", (n) => n.map((x) => x.dataset.seg).join(","));
const segText = (p, id) => p.textContent(`#status [data-seg="${id}"]`).then((s) => s.trim());
const sideView = (p) => p.$eval("#side", (n) => { const b = n.querySelector("[data-side-view]"); return getComputedStyle(n).display === "none" || !b ? "" : b.dataset.sideView; });
const groups = (p) => p.$$eval("#side [data-group]", (n) => n.map((x) => x.dataset.group).join(","));
const visible = (p, sel) => p.$eval(sel, (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).display !== "none"; }).catch(() => false);
const box = (p, sel) => p.$eval(sel, (n) => { const r = n.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });
const activeTab = (p) => p.$eval("#tabs .btab.on", (n) => n.dataset.tab).catch(() => "");
const qorder = (p) => p.$$eval("#panel .qitem", (n) => n.map((x) => `${x.dataset.t}:${[...x.classList].find((c) => c.startsWith("st-")).slice(3)}`).join(","));
const lastEntries = (p, tid, n) => p.evaluate(([t, k]) => [...document.querySelectorAll(`.sv[data-t="${t}"] .conv-in > [data-entry]`)].slice(-k).map((x) => x.textContent.replace(/\s+/g, " ").trim()), [tid, n]);
// Emoji: any Extended_Pictographic code point in the product's DOM text (the scenario strip is not the product).
const emoji = (p) => p.$eval("#app", (n) => (n.textContent.match(/\p{Extended_Pictographic}/gu) || []).join(""));
const frame = (p) => p.evaluate(() => ({ tabs: document.querySelectorAll("#tabs .btab").length, panel: document.body.dataset.panel, aux: document.body.dataset.aux }));

// What each style must draw for an agent turn: tool calls with arguments and output, thinking collapsed, the report inline.
async function styleChecks(p, style, tag) {
  const conv = `.sv .conv.style-${style}`;
  ok(`${tag}: the session is drawn in style ${style}`, (await count(p, conv)) === 1);
  ok(`${tag}: tool calls are drawn (read, bash, edit)`, (await count(p, `${conv} [data-tool=read]`)) > 0 && (await count(p, `${conv} [data-tool=bash]`)) > 0 && (await count(p, `${conv} [data-tool=edit]`)) > 0);
  ok(`${tag}: thinking starts collapsed`, (await count(p, `${conv} [data-thinking]`)) > 0 && (await count(p, `${conv} [data-thinking][data-open="1"]`)) === 0);
  ok(`${tag}: the show-me report is a turn of the same conversation`, (await count(p, `${conv} > .conv-in > .rep[data-entry]`)) >= 1);
  ok(`${tag}: no scenario placeholder is left unfilled`, !/\{(retry|worst|delays)\}/.test(await p.$eval(conv, (n) => n.innerHTML)));
}

// ================================================================ the default state and the frame's controls
{
  const p = await open(1440, 900, "?step=start");
  ok("default: only the Inbox sidebar and the body are visible", (await sideView(p)) === "inbox" && (await visible(p, "#body")) && !(await visible(p, "#aux")) && !(await visible(p, "#panel")));
  ok("default: Main and the bottom panel start collapsed (title toggles not pressed)", (await attr(p, '#title [data-act="mainside"]', "aria-pressed")) === "false" && (await attr(p, '#title [data-act="paneltog"]', "aria-pressed")) === "false");
  ok("default: the body opens nothing by itself (no tab)", (await count(p, "#tabs .btab")) === 0 && (await count(p, ".empty-body")) === 1);
  ok("default: the status bar has three segments: host, branch, running", (await segs(p)) === "host,branch,running");
  ok("activity bar: five views, Inbox first, no Queue view", (await p.$$eval("#act [data-side]", (n) => n.map((x) => x.dataset.side).join(","))) === "inbox,sessions,files,sched,hosts");
  ok("activity bar: every icon is an inline SVG line icon", (await count(p, "#act [data-side] > svg.ic")) === 5 && (await p.$$eval("#act [data-side]", (n) => n.every((x) => x.textContent.trim() === ""))));
  ok("no emoji in the product at the start", (await emoji(p)) === "", await emoji(p));
  await p.screenshot({ path: `${OUT}/frame-01-default.png` });
  for (const v of ["sessions", "files", "sched", "hosts", "inbox"]) {
    await p.click(`#act [data-side="${v}"]`);
    ok(`activity: ${v} switches the primary sidebar`, (await sideView(p)) === v && (await attr(p, `#act [data-side="${v}"]`, "aria-pressed")) === "true");
  }
  await p.click('#act [data-side="inbox"]');
  ok("collapse: clicking the active activity icon folds the primary sidebar", (await sideView(p)) === "" && (await p.evaluate(() => document.body.dataset.side)) === "0");
  await p.click('#title [data-act="sidetog"]');
  ok("collapse: the title-bar toggle brings it back", (await sideView(p)) === "inbox");
  await p.click('#title [data-act="sidetog"]');
  const bodyW = (await box(p, "#body")).w;
  ok("collapse: the body takes the freed width", bodyW > 1300, `body ${bodyW}px`);
  await p.click('#title [data-act="sidetog"]');
  await p.click('#title [data-act="mainside"]');
  ok("Main: the title toggle opens the secondary sidebar on the right", (await visible(p, "#aux")) && (await box(p, "#aux")).x > (await box(p, "#body")).x);
  await p.click('#aux [data-act="auxx"]');
  ok("Main: and it collapses again", !(await visible(p, "#aux")));
  await p.click('#title [data-act="swap"]');
  const s = await box(p, "#side"), b = await box(p, "#body"), a = await box(p, "#act");
  ok("swap: the primary sidebar and the activity bar move to the right", (await p.evaluate(() => document.body.dataset.pos)) === "right" && s.x > b.x && a.x > s.x);
  await p.click('#title [data-act="mainside"]');
  ok("swap: Main then sits on the left of the body", (await box(p, "#aux")).x < (await box(p, "#body")).x);
  await p.click('#act [data-side="files"]');
  await p.screenshot({ path: `${OUT}/frame-02-sidebar-right.png` });
  await p.click('#aux [data-act="auxx"]');
  await p.click('#title [data-act="swap"]');
  ok("swap: and back to the left", (await p.evaluate(() => document.body.dataset.pos)) === "left" && (await box(p, "#side")).x < (await box(p, "#body")).x);
  await p.click('#title [data-act="paneltog"]');
  ok("panel: the title toggle opens the bottom panel with Terminal, Queue, Logs, Checks", (await visible(p, "#panel")) && (await p.$$eval("#panel [data-ptab]", (n) => n.map((x) => x.dataset.ptab).join(","))) === "terminal,queue,logs,checks");
  await p.click('#panel [data-act="paneltog"]');
  ok("panel: and folds", !(await visible(p, "#panel")));
  for (const [seg, view] of [["host", "hosts"], ["branch", "files"], ["running", "sessions"]]) {
    await p.click(`#status [data-seg="${seg}"]`);
    ok(`status: the ${seg} segment opens ${view}`, (await sideView(p)) === view);
  }
  await p.close();
}

// ================================================================ the scenario, once per style
async function walk(style) {
  const S = style === "pi" ? "A" : "B";
  const T = (n) => `${S} ${n}`;
  const shot = (p, name) => p.screenshot({ path: `${OUT}/${style}-${name}.png` });
  const p = await open(1440, 900, `?step=start&style=${style}`);
  // A step nobody pressed for (an Executor, Main, the system) never opens a tab, the panel or Main.
  const next = async () => {
    const before = await frame(p);
    await p.click("[data-act=next]");
    const after = await frame(p);
    ok(T(`${await stepId(p)}: arrives without opening a tab, the panel or Main`), JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  };

  ok(T("1 start: 09:00, Inbox 0, three status segments"), (await stepId(p)) === "start" && (await text(p, "#clock")) === "09:00" && (await inbox(p)) === 0 && (await segs(p)) === "host,branch,running");
  ok(T("1 start: the scenario strip is apart from the product, with chapters"), (await p.$$eval("#scn [data-chapter]", (n) => n.map((x) => x.dataset.chapter).join(","))) === "아침,낮,점심,끝,저녁" && (await count(p, "#app #scn")) === 0);

  // 2-5 four commands to Main: the title bar's Main opens the secondary sidebar first
  await p.click('#title [data-act="mainside"]');
  const made = { "cmd-bug": ["T-201"], "cmd-research": ["T-202", "T-203"], "cmd-report": ["T-204"], "cmd-vague": [] };
  for (const [id, list] of Object.entries(made)) {
    const v = await p.inputValue("#main-in");
    await p.press("#main-in", "Enter");
    ok(T(`${id}: the prefilled command goes to Main`), v.length > 0 && (await stepId(p)) === id);
    for (const t of list) ok(T(`${id}: Main names ${t}`), (await count(p, `#aux .msg-you [data-act=open][data-t="${t}"]`)) === 1);
  }
  ok(T("commands: four Tickets run, Main did not guess a fifth"), (await segText(p, "running")) === "실행 4" && (await count(p, "#aux .msg-you")) === 4);
  await p.click('#act [data-side="sessions"]');
  ok(T("sessions: T-202 and T-203 sit in Recents, T-201 in pivot, T-204 in khu-xai"), (await count(p, '#sb-recents .srow[data-t="T-202"]')) === 1 && (await count(p, '#sb-recents .srow[data-t="T-203"]')) === 1 && (await count(p, '.folder[data-ws="pivot"] .srow[data-t="T-201"]')) === 1 && (await count(p, '.folder[data-ws="khu-xai"] .srow[data-t="T-204"]')) === 1);
  await shot(p, "01-sessions");
  await p.click('#act [data-side="inbox"]');

  // 6 dispatch, 7 main-page, 8 clarify
  await next();
  ok(T("6 dispatch: Main's question is in the Inbox, first; the count is only on the Inbox icon"), (await stepId(p)) === "dispatch" && (await groups(p)) === "main" && (await inbox(p)) === 1 && (await count(p, "#act .badge")) === 1 && (await count(p, '#act [data-side="inbox"] .badge')) === 1 && !/\d/.test(await text(p, "#side .side-h")));
  await shot(p, "02-dispatch");
  await p.click('#aux [data-act="mainpage"]');
  ok(T("7 main-page: Main is a body tab and the secondary sidebar folds (Main in one place)"), (await stepId(p)) === "main-page" && (await activeTab(p)) === "main" && (await visible(p, '[data-view="main"]')) && !(await visible(p, "#aux")));
  await shot(p, "03-main-tab");
  await p.click('[data-view="main"] [data-answer="main:m-dispatch:0"]');
  ok(T("8 clarify: answering in the Main tab clears the Inbox"), (await stepId(p)) === "clarify" && (await inbox(p)) === 0);

  // 9 bug-cause, 10 behalf, 11 open-inbox, 12 pick-3
  await next();
  ok(T("9 bug-cause: T-201's question under Ticket 질문, an excerpt with its options"), (await stepId(p)) === "bug-cause" && (await groups(p)) === "question" && (await count(p, '.ib[data-t="T-201"] [data-answer="T-201:r201q:0"]')) === 1);
  await next();
  ok(T("10 behalf: Main's answer for T-204 shows as a dashed line with Override"), (await stepId(p)) === "behalf" && (await count(p, '[data-view="main"] .behalf[data-behalf="T-204"] [data-act=override]')) === 1);
  await p.click('.ib[data-t="T-201"] .ib-lead');
  ok(T("11 open-inbox: the Inbox item opens T-201 as a tab at that report"), (await stepId(p)) === "open-inbox" && (await activeTab(p)) === "t:T-201" && (await count(p, '.sv .rep[data-entry="r201q"]')) === 1);
  await styleChecks(p, style, T("11 open-inbox"));
  await shot(p, "04-session");
  await p.click('.sv [data-answer="T-201:r201q:0"]');
  ok(T("12 pick-3: answering in the report clears the Inbox"), (await stepId(p)) === "pick-3" && (await inbox(p)) === 0);

  // 13 stall, 14 resume, 15 add-req
  await next();
  ok(T("13 stall: T-202 under 멈춤"), (await stepId(p)) === "stall" && (await groups(p)) === "stall" && (await text(p, '.ib[data-t="T-202"] .tag')) === "멈춤");
  await p.click('.ib[data-t="T-202"] [data-answer="T-202:s202:0"]');
  ok(T("14 resume: answered from the Inbox"), (await stepId(p)) === "resume" && (await inbox(p)) === 0);
  await p.click('#act [data-side="sessions"]');
  await p.click('.srow[data-t="T-203"]');
  ok(T("15 add-req: the composer holds the request for T-203's Executor"), (await p.inputValue('[data-composer="T-203"]')) === "차트에 Tesla 도 넣어 줘");
  await p.press('[data-composer="T-203"]', "Enter");
  ok(T("15 add-req: T-203's Executor acknowledges"), (await stepId(p)) === "add-req" && /Tesla/.test((await lastEntries(p, "T-203", 1))[0]));

  // 16-19 new: browse a workspace with no Ticket, open a file, ask about it
  await p.click('#act [data-side="files"]');
  ok(T("16 files-view: the Files view roots at the focused Ticket's folder"), (await stepId(p)) === "files-view" && (await sideView(p)) === "files" && (await p.inputValue("#files-ws")) === "t:T-203");
  await p.selectOption("#files-ws", "sim-lab");
  ok(T("17 files-ws: sim-lab's main tree, nothing marked (no Ticket there)"), (await stepId(p)) === "files-ws" && (await count(p, '.ft-row[data-path="src/sim/integrator.py"]')) === 1 && (await count(p, "#side .fm")) === 0 && (await count(p, "#side [data-fsec]")) === 0);
  await p.click('.ft-row[data-path="src/sim/integrator.py"]');
  ok(T("18 files-open: a code tab, main and read-only, step() marked"), (await stepId(p)) === "files-open" && (await activeTab(p)) === "f:sim-lab:src/sim/integrator.py" && (await count(p, ".ftab .code .cl.sel")) === 11 && /읽기 전용/.test(await text(p, ".ftab .fbar")));
  ok(T("18 files-open: the ask box waits with the words and the place"), (await p.inputValue('[data-ask="sim-lab"]')) === "이 함수 고쳐 줘" && /step\(\) 14–24행/.test(await text(p, ".askbar .ctx")));
  await shot(p, "05-file-tab");
  await p.press('[data-ask="sim-lab"]', "Enter");
  ok(T("19 files-ask: Main made T-206 in sim-lab, linked under the box"), (await stepId(p)) === "files-ask" && (await count(p, '.ask-sent [data-act=open][data-t="T-206"]')) === 1 && (await segText(p, "running")) === "실행 5");
  await p.click('#act [data-side="sessions"]');
  ok(T("19 files-ask: T-206 sits in the sim-lab folder"), (await count(p, '.folder[data-ws="sim-lab"] .srow[data-t="T-206"]')) === 1);
  await p.click('#act [data-side="inbox"]');

  // 20-22 new: a step only the person can do
  await next();
  ok(T("20 human-block: an Inbox item ‘사람 단계’ under Ticket 질문, T-206 no longer counted as running"), (await stepId(p)) === "human-block" && (await groups(p)) === "question" && (await text(p, '.ib[data-t="T-206"] .tag')) === "사람 단계" && (await segText(p, "running")) === "실행 4");
  await p.click('.ib[data-t="T-206"] .ib-lead');
  ok(T("20 human-block: the session shows the instructions and its status"), (await activeTab(p)) === "t:T-206" && (await count(p, '.sv [data-entry="b206"]')) === 1 && /hf auth login/.test(await text(p, '.sv [data-entry="b206"]')) && (await text(p, ".sv-bar .tag")) === "사람 단계");
  await shot(p, "06-human-step");
  await p.click('.sv [data-act="term"][data-t="T-206"]');
  ok(T("21 human-term: the bottom panel opens node's terminal with the command typed"), (await stepId(p)) === "human-term" && (await visible(p, "#panel .term")) && (await p.inputValue('#panel [data-term="T-206"]')) === "hf auth login" && /node/.test(await text(p, "#panel .term-h")));
  await p.press('#panel [data-term="T-206"]', "Enter");
  ok(T("21 human-term: the person runs it"), /Logged in/.test(await text(p, "#panel .term pre")));
  await p.click('.sv [data-answer="T-206:b206:1"]');
  ok(T("22 human-done: T-206 resumes"), (await stepId(p)) === "human-done" && (await inbox(p)) === 0 && (await text(p, ".sv-bar .tag")) === "실행 중" && (await segText(p, "running")) === "실행 5");

  // 23-31 new: the bench chain
  await p.click('#title [data-act="mainside"]');
  ok(T("23 bench-cmd: the title bar's Main brings the Main tab forward"), (await activeTab(p)) === "main" && (await p.inputValue("#main-in")) === "벤치 A, B, C 순서대로 돌려");
  await p.press("#main-in", "Enter");
  ok(T("23 bench-cmd: three Tickets, a fourth status segment ‘bench 1/3’"), (await stepId(p)) === "bench-cmd" && (await segs(p)) === "host,branch,running,queue" && (await segText(p, "queue")) === "bench 1/3");
  await next();
  ok(T("24 bench-chain: Main reports the chain show-me style"), (await stepId(p)) === "bench-chain" && (await p.$eval('.rep[data-entry="m-bench"]', (n) => [...n.querySelectorAll(".part")].map((x) => x.dataset.part).join(","))) === "how,changed,diagram,next");
  ok(T("24 bench-chain: the queue is not drawn anywhere yet (the panel is closed)"), (await count(p, ".qitem")) === 0);
  await p.click('#status [data-seg="queue"]');
  ok(T("25 bench-queue: the segment opens the bottom panel's Queue: A runs, B after A, C after B"), (await stepId(p)) === "bench-queue" && (await attr(p, '#panel [data-ptab="queue"]', "aria-selected")) === "true" && (await qorder(p)) === "T-207:run,T-208:wait,T-209:wait" && /A 다음/.test(await text(p, '.qitem[data-t="T-208"] .qst')) && /B 다음/.test(await text(p, '.qitem[data-t="T-209"] .qst')));
  ok(T("25 bench-queue: the queue lives only in the bottom panel"), (await count(p, ".qitem")) === (await count(p, "#panel .qitem")) && (await count(p, "#side .qitem, #aux .qitem, #view .qitem")) === 0);
  await shot(p, "07-queue");
  await next();
  ok(T("26 bench-fail: A failed; Main asks first in the Inbox; the chain waits"), (await stepId(p)) === "bench-fail" && (await groups(p)) === "main" && (await qorder(p)) === "T-207:fail,T-208:wait,T-209:wait" && (await segText(p, "queue")) === "bench 1/3 · 멈춤" && (await count(p, '.ib[data-t="main"] [data-answer="main:m-bench-fail:0"]')) === 1);
  await p.click('#panel [data-ptab="checks"]');
  ok(T("26 bench-fail: the Checks tab lists A's failing done check"), (await count(p, '#panel [data-check="T-207"]')) === 1);
  await p.click('#panel [data-ptab="queue"]');
  await shot(p, "08-bench-fail");
  await p.locator('.qitem[data-t="T-209"] .qgrip').dragTo(p.locator('.qitem[data-t="T-208"]'), { targetPosition: { x: 6, y: 10 } });
  ok(T("27 bench-reorder: dragging C before B reorders the waiting Tickets"), (await stepId(p)) === "bench-reorder" && (await qorder(p)) === "T-207:fail,T-209:wait,T-208:wait" && /C 다음/.test(await text(p, '.qitem[data-t="T-208"] .qst')));
  await p.click('.ib[data-t="main"] [data-answer="main:m-bench-fail:0"]');
  ok(T("28 bench-continue: ‘계속’ starts the next in line (C) at once"), (await stepId(p)) === "bench-continue" && (await qorder(p)) === "T-207:fail,T-209:run,T-208:wait" && (await segText(p, "queue")) === "bench 2/3" && (await inbox(p)) === 0);
  await next();
  ok(T("29 bench-next: C passes, B starts by itself; no one waits so the queue segment goes; usage appears"), (await stepId(p)) === "bench-next" && (await qorder(p)) === "T-207:fail,T-209:done,T-208:run" && (await segs(p)) === "host,branch,running,usage" && (await segText(p, "usage")) === "사용량 84%");
  await p.click('#status [data-seg="usage"]');
  ok(T("29 bench-next: the usage segment opens Hosts"), (await sideView(p)) === "hosts" && /84%/.test(await text(p, "#side [data-usage]")));
  await next();
  ok(T("30 bench-done: Main's combined report asks in the Inbox"), (await stepId(p)) === "bench-done" && (await inbox(p)) === 1 && (await count(p, '.rep[data-entry="m-bench-sum"] [data-pic=code]')) === 1);
  await p.click('[data-view="main"] [data-answer="main:m-bench-sum:1"]');
  ok(T("31 bench-accept: accepted; the queue is cleared"), (await stepId(p)) === "bench-accept" && (await inbox(p)) === 0 && (await count(p, "#panel .qitem")) === 0);
  await p.click('#panel [data-act="paneltog"]');
  await p.click('#act [data-side="inbox"]');

  // 32-39: v12's afternoon
  await next();
  ok(T("32 bug-ready: T-201's Ready under Ready · 리뷰"), (await stepId(p)) === "bug-ready" && (await groups(p)) === "ready");
  await p.click('.ib[data-t="T-201"] .ib-lead');
  await p.click('.sv .rep[data-entry="r201r"] [data-act=pane][data-kind=diff]');
  const s1 = await box(p, "#tiles .pane[data-kind=session]"), d1 = await box(p, "#tiles .pane[data-kind=diff]");
  ok(T("33 open-diff: diff tiles beside the session inside T-201's tab"), (await stepId(p)) === "open-diff" && (await count(p, "#tiles .slot")) === 2 && d1.x > s1.x + s1.w - 2 && /MAX_RETRIES = 3/.test(await text(p, "#tiles .pane[data-kind=diff] .hunks")));
  await shot(p, "09-open-diff");
  await p.click('.sv [data-answer="T-201:r201r:0"]');
  ok(T("34 approve: T-201 ends, composer read-only"), (await stepId(p)) === "approve" && (await count(p, ".composer.ended")) === 1);
  await next();
  ok(T("35 research-result: T-203's result in Ready · 리뷰; usage back under the threshold"), (await stepId(p)) === "research-result" && (await text(p, '.ib[data-t="T-203"] .tag')) === "결과" && (await segs(p)) === "host,branch,running");
  await p.click('.ib[data-t="T-203"] .ib-lead');
  ok(T("36 open-result: T-203 opens at its report"), (await stepId(p)) === "open-result" && (await activeTab(p)) === "t:T-203");
  const r203 = '.rep[data-entry="r203r"]';
  await p.click(`${r203} [data-act=openfile][data-file="robotics-structure.md"]`);
  const md = "#tiles .pane[data-kind=md]";
  ok(T("37 open-md: the .md opens rendered beside the session"), (await stepId(p)) === "open-md" && (await count(p, "#tiles .slot")) === 2 && (await count(p, `${md} .mdv h1, ${md} .mdv h2`)) >= 7);
  await p.click(`${md} [data-act=mdmode][data-mode=source]`);
  ok(T("38 md-source: the toggle shows the Markdown source"), (await stepId(p)) === "md-source" && (await count(p, `${md} .mdsrc`)) === 1);
  await p.click(`${r203} [data-act=openfile][data-file="robotics-structure.html"]`);
  const hv = (f) => `#tiles .pane[data-kind=html] iframe.htmlv[title="${f}"]`;
  ok(T("39 open-html: a sandboxed preview, third tile"), (await stepId(p)) === "open-html" && (await count(p, "#tiles .slot")) === 3 && (await attr(p, hv("robotics-structure.html"), "sandbox")) === "");
  await shot(p, "10-open-html");
  await p.press('[data-composer="T-203"]', "Enter");
  ok(T("40 charts-please: the reply answers the report"), (await stepId(p)) === "charts-please" && (await inbox(p)) === 0);

  // 41-46: v12's evening
  await next();
  ok(T("41 evening: 19:30, Inbox 3: Main's question first, then Ready"), (await stepId(p)) === "evening" && (await text(p, "#clock")) === "19:30" && (await inbox(p)) === 3 && (await groups(p)) === "main,ready" && (await p.$eval("#side .ib", (n) => n.dataset.t)) === "main");
  await shot(p, "11-evening");
  await p.click('.ib[data-t="main"] [data-answer="main:m-split:0"]');
  ok(T("42 split: Main creates T-205"), (await stepId(p)) === "split" && (await inbox(p)) === 2);
  await p.click('.ib[data-t="T-203"] .ib-lead');
  ok(T("43 evening-open: the unread divider sits above the charts run"), (await stepId(p)) === "evening-open" && (await count(p, "[data-divider]")) === 1);
  await p.click('.rep[data-entry="r203c"] [data-act=openfile][data-file="charts.html"]');
  ok(T("44 open-charts: charts.html is a tab of the preview pane (still 3 tiles)"), (await stepId(p)) === "open-charts" && (await count(p, hv("charts.html"))) === 1 && (await count(p, "#tiles .slot")) === 3);
  await shot(p, "12-open-charts");
  await p.click('#title [data-act="search"]');
  await p.keyboard.type("visual.html");
  const res = await p.$$eval(".res", (n) => n.map((x) => x.dataset.t).join(","));
  ok(T("45 search: the search tab finds T-188 and T-204"), (await stepId(p)) === "search" && (await activeTab(p)) === "search" && /T-188/.test(res) && /T-204/.test(res), res);
  await p.click('.preview [data-act="open"][data-t="T-188"]');
  ok(T("46 search-open: T-188 read-only at the found report"), (await stepId(p)) === "search-open" && (await count(p, ".composer.ended")) === 1);

  // 47-48 new: a schedule for tomorrow
  await p.click('#title [data-act="mainside"]');
  await p.press("#main-in", "Enter");
  ok(T("47 sched-cmd: a status segment for tomorrow 09:00"), (await stepId(p)) === "sched-cmd" && (await segs(p)) === "host,branch,running,sched" && (await segText(p, "sched")) === "내일 09:00 bench D");
  await p.click('#status [data-seg="sched"]');
  ok(T("48 sched-open: the segment opens Schedule & watches with the new one-time run"), (await stepId(p)) === "sched-open" && (await sideView(p)) === "sched" && (await count(p, '#side [data-sched="s-d"]')) === 1 && (await count(p, "#side [data-sched]")) === 5 && (await p.isDisabled("[data-act=next]")));
  await shot(p, "13-schedule");
  ok(T("no emoji in the product at the end of the day"), (await emoji(p)) === "", await emoji(p));
  ok(T("no page errors while walking"), errors.length === 0, errors.join(" | "));
  await p.close();
}
await walk("pi");
await walk("pivot");

// ================================================================ the style toggle switches in place; emoji over every step
{
  const o = await open(1440, 900, "?step=open-diff&style=pi");
  await o.click(".sv-bar [data-act=style][data-style=pivot]");
  ok("toggle: switching to B redraws the same session in the Pivot style and keeps the step", (await count(o, ".sv .conv.style-pivot")) === 1 && (await stepId(o)) === "open-diff" && /style=pivot/.test(o.url()));
  const ids = await o.evaluate(() => window.PV12.steps.map((s) => s.id));
  await o.close();
  const bad = [];
  for (const style of ["pi", "pivot"]) {
    const e = await open(1440, 900, `?step=start&style=${style}`);
    for (const id of ids) {
      await e.goto(`${BASE}?step=${id}&style=${style}`);
      await e.waitForSelector("#scn [data-step-id]", { state: "attached" });
      const found = await emoji(e);
      if (found || (await stepId(e)) !== id) bad.push(`${style}/${id}:${found}`);
    }
    await e.close();
  }
  ok(`deep links: all ${ids.length} steps load at that step in both styles, with no emoji in the product`, bad.length === 0, bad.join(" "));
}

// ================================================================ phone 390x844: nothing overflows sideways
// The sidebar is an overlay on a phone; for the queue the person folds it to see the bottom panel.
for (const [name, q, fold] of [["home", "?step=evening"], ["session-pi", "?step=open-diff&style=pi"], ["session-pivot", "?step=open-diff&style=pivot"], ["queue", "?step=bench-fail", true]]) {
  const m = await open(390, 844, q);
  if (fold) await m.click('#act [data-side="inbox"]');
  const w = await m.evaluate(() => [document.documentElement.scrollWidth, document.body.scrollWidth]);
  ok(`390px ${name}: no horizontal overflow`, w[0] <= 390 && w[1] <= 390, `scrollWidth ${w[0]}/${w[1]}`);
  if (fold) ok("390px queue: with the sidebar folded the Queue tab is on screen", (await visible(m, "#panel .qline")) && !(await visible(m, "#side")));
  await m.screenshot({ path: `${OUT}/phone-${name}.png` });
  await m.close();
}
ok("no page errors on phone", errors.length === 0, errors.join(" | "));

// ================================================================ guide page: links answer, every deep link loads at its step
{
  const g = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  const res = await g.goto(ROOT);
  ok("guide: answers 200", res.status() === 200);
  await g.waitForSelector("#steps tr[data-step]");
  const links = await g.$$eval('a[href*="console/?step="]', (n) => [...new Set(n.map((a) => a.href))]);
  const rows = await g.$$eval("#steps tr[data-step]", (n) => n.length);
  ok("guide: the step table lists every step with A and B links", rows === 48 && links.length >= 96, `${rows} rows, ${links.length} links`);
  const imgs = await g.$$eval("img", (n) => n.map((i) => i.naturalWidth));
  ok("guide: every screenshot loads", imgs.length > 0 && imgs.every((w) => w > 0), `${imgs.length} images`);
  await g.close();
}

await browser.close();
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
