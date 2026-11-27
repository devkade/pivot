// Walks prototype v12's scenario in Chromium at 1440x900 by clicking the real controls, once per session style
// (A = Pi coding agent, B = Pivot renderer), checks the state after each step, then checks Override, the guide
// page and its deep links, and 390 px phones. Screens go to screens/.
// Run against the served prototype:
//   PLAYWRIGHT_DIR=<a dir whose node_modules holds playwright> node check.mjs [url of v12/] [screens dir]
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(`${process.env.PLAYWRIGHT_DIR ?? process.cwd()}/`);
const { chromium } = require("playwright");
const ROOT = process.argv[2] ?? "http://100.79.254.2:8765/v12/";
const BASE = `${ROOT}console/`;
const OUT = process.argv[3] ?? fileURLToPath(new URL("./screens", import.meta.url));
const results = [];
const ok = (name, cond, info = "") => { results.push(!!cond); console.log(cond ? "PASS" : "FAIL", name, info === "" ? "" : `· ${info}`); };
const browser = await chromium.launch();
const errors = [];

async function open(w, h, q = "") {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`${q}: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error") errors.push(`${q}: ${m.text()}`); });
  await p.goto(BASE + q);
  await p.waitForSelector("#scn [data-step-id]", { state: "attached" });
  return p;
}
const count = (p, sel) => p.$$eval(sel, (n) => n.length);
const text = (p, sel) => p.textContent(sel);
const stepId = (p) => p.getAttribute("#scn [data-step-id]", "data-step-id");
const inbox = async (p) => +(await text(p, "[data-count=inbox]"));
const parts = (p, sel) => p.$$eval(`${sel} > .part`, (n) => n.map((x) => x.dataset.part).join(","));
const attr = (p, sel, a) => p.getAttribute(sel, a);
const groups = (p, root) => p.$$eval(`#view ${root} [data-group]`, (n) => n.map((x) => x.dataset.group).join(","));
const topInConv = (p, sel) => p.evaluate((s) => {
  const el = document.querySelector(s);
  const conv = el && el.closest(".conv");
  return el && conv ? Math.round(el.getBoundingClientRect().top - conv.getBoundingClientRect().top) : null;
}, sel);
const box = (p, sel) => p.$eval(sel, (n) => { const r = n.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });
const lastEntries = (p, tid, n) => p.evaluate(([t, k]) => [...document.querySelectorAll(`.sv[data-t="${t}"] .conv-in > [data-entry]`)].slice(-k).map((x) => x.textContent.replace(/\s+/g, " ").trim()), [tid, n]);
const visible = (p, sel) => p.$eval(sel, (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).display !== "none"; }).catch(() => false);

// What each style must draw for an agent turn: tool calls with arguments and output, thinking collapsed, edits as
// diffs, and the show-me report inline. `conv` is the session conversation of the Ticket on screen.
async function styleChecks(p, style, tag) {
  const conv = `.sv .conv.style-${style}`;
  ok(`${tag}: the session is drawn in style ${style}`, (await count(p, conv)) === 1);
  ok(`${tag}: tool calls are drawn (read, bash, edit)`, (await count(p, `${conv} [data-tool=read]`)) > 0 && (await count(p, `${conv} [data-tool=bash]`)) > 0 && (await count(p, `${conv} [data-tool=edit]`)) > 0);
  ok(`${tag}: thinking starts collapsed`, (await count(p, `${conv} [data-thinking]`)) > 0 && (await count(p, `${conv} [data-thinking][data-open="1"]`)) === 0);
  ok(`${tag}: the show-me report is a turn of the same conversation`, (await count(p, `${conv} > .conv-in > .rep[data-entry]`)) >= 1);
  ok(`${tag}: no scenario placeholder is left unfilled`, !/\{(retry|worst|delays)\}/.test(await p.$eval(conv, (n) => n.innerHTML)));
  return conv;
}

// ================================================================ the scenario, once per style
async function walk(style) {
  const S = style === "pi" ? "A" : "B";
  const shot = (p, name) => p.screenshot({ path: `${OUT}/${style}-${name}.png` });
  const p = await open(1440, 900, `?style=${style}`);
  const T = (n) => `${S} ${n}`;

  // 1 start
  ok(T("1 start: step 1 at 09:00, Inbox 0, no unread dot"), (await stepId(p)) === "start" && (await text(p, "#clock")) === "09:00" && (await inbox(p)) === 0 && (await count(p, '.srow[data-unread="1"]')) === 0);
  ok(T("1 start: a Main entry tops the sidebar"), await p.$eval("#sb", (sb) => { const m = sb.querySelector("[data-act=mainpage]"); const i = sb.querySelector("[data-act=home]"); return !!m && !!i && (m.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING) > 0; }));
  ok(T("1 start: the scenario player is apart from the product (chapters 아침 낮 끝 저녁, a caption)"), (await p.$$eval("#scn [data-chapter]", (n) => n.map((x) => x.dataset.chapter).join(","))) === "아침,낮,끝,저녁" && (await text(p, "#caption")).trim().length > 0);
  await shot(p, "01-start");

  // 2-5 four commands to Main
  const made = { "cmd-bug": ["T-201"], "cmd-research": ["T-202", "T-203"], "cmd-report": ["T-204"], "cmd-vague": [] };
  for (const [id, list] of Object.entries(made)) {
    const v = await p.inputValue("#main-in");
    await p.click("#main-in");
    await p.press("#main-in", "Enter");
    ok(T(`${id}: the prefilled command goes to Main and plays the step`), v.length > 0 && (await stepId(p)) === id);
    for (const t of list) ok(T(`${id}: ${t} appears in the sidebar`), (await count(p, `.srow[data-t="${t}"]`)) === 1);
  }
  ok(T("commands: Main does not guess (four messages, no fifth Ticket)"), (await count(p, "#main .msg-you")) === 4 && (await count(p, ".srow")) === 8);

  // 6 dispatch: Main's question goes to the Inbox, first
  await p.click("[data-act=next]");
  const disp = '.rep[data-entry="m-dispatch"]';
  ok(T("6 dispatch: Main answers with one show-me report"), (await stepId(p)) === "dispatch" && (await count(p, `#main ${disp}`)) === 1 && (await parts(p, `#main ${disp}`)) === "how,changed,diagram,next");
  ok(T("6 dispatch: Main's question is in the Inbox, under “Main 이 묻는 것” at the top"), (await inbox(p)) === 1 && (await groups(p, '[data-view="home"]')) === "main" && (await count(p, '.card[data-t="main"] [data-answer="main:m-dispatch:0"]')) === 1);
  ok(T("6 dispatch: the sidebar's Main entry is marked"), (await count(p, "[data-act=mainpage] .badge, [data-act=mainpage] [data-open-q]")) >= 1);
  await shot(p, "02-dispatch-inbox");

  // 7 main-page: Main as the whole body, the dock collapses
  await p.click("#sb [data-act=mainpage]");
  ok(T("7 main-page: clicking Main plays the step and Main fills the body"), (await stepId(p)) === "main-page" && (await count(p, '#view [data-view="main"]')) === 1 && (await count(p, `#view ${disp}`)) === 1);
  ok(T("7 main-page: the dock collapses; its toggle stays; one Main composer"), !(await visible(p, "#main")) && (await visible(p, "[data-act=dock]")) && (await count(p, "#main-in")) === 1);
  const vb = await box(p, "#view");
  ok(T("7 main-page: the body spans the center and the dock column"), vb.w >= 1440 - 264 - 4, JSON.stringify(vb));
  await shot(p, "03-main-page");

  // 8 clarify on the Main page
  await p.click('[data-answer="main:m-dispatch:0"]');
  ok(T("8 clarify: picking plays the step, clears the Inbox, Main carries on (forwards to T-204)"), (await stepId(p)) === "clarify" && (await inbox(p)) === 0 && /T-204 에 전했습니다/.test(await text(p, '#view [data-view="main"]')) && (await attr(p, '.srow[data-t="T-204"]', "data-unread")) === "1");
  await p.click("[data-act=dock]");
  ok(T("8 clarify: the dock toggle brings Main back to the dock"), (await visible(p, "#main")) && (await count(p, '#view [data-view="main"]')) === 0 && (await count(p, "#main-in")) === 1);

  // 9 bug-cause
  await p.click("[data-act=next]");
  const c201 = '.card[data-t="T-201"]';
  ok(T("9 bug-cause: T-201's question is in the Inbox under Ticket 질문"), (await stepId(p)) === "bug-cause" && (await inbox(p)) === 1 && (await groups(p, '[data-view="home"]')) === "question" && (await count(p, `${c201} .opt .pv [data-pic=diff]`)) === 2 && (await count(p, `${c201} .part`)) === 0);
  await shot(p, "04-bug-cause");

  // 10 behalf
  await p.click("[data-act=next]");
  ok(T("10 behalf: Main answers T-204 with Override; Inbox stays 1"), (await stepId(p)) === "behalf" && (await count(p, '#main .behalf[data-behalf="T-204"] [data-act=override]')) === 1 && (await inbox(p)) === 1);

  // 11 open-inbox: the session, full width, at the report
  await p.click(`${c201} .lead`);
  const q201 = '.rep[data-entry="r201q"]';
  ok(T("11 open-inbox: opens T-201's session, one pane, full width"), (await stepId(p)) === "open-inbox" && (await attr(p, ".sv", "data-t")) === "T-201" && (await count(p, "#tiles .slot")) === 1);
  const qTop = await topInConv(p, q201);
  ok(T("11 open-inbox: scrolled to the report"), qTop !== null && qTop >= -2 && qTop <= 40, `top ${qTop}`);
  ok(T("11 open-inbox: the report keeps the show-me order and ends with Divergence"), (await parts(p, q201)) === "how,changed,diagram,next" && (await p.$eval(q201, (n) => n.lastElementChild.matches("[data-divergence]"))));
  ok(T("11 open-inbox: the report sits in the conversation after the Executor's runs"), await p.$eval(q201, (n) => n.parentElement.classList.contains("conv-in") && !!n.previousElementSibling && n.previousElementSibling.matches(".e-run, .e-exec")));
  const conv = await styleChecks(p, style, T("11 open-inbox"));
  ok(T("11 open-inbox: the failing test run shows its error"), (await count(p, `${conv} [data-tool=bash][data-status=error]`)) >= 1 && /30 sends/.test(await text(p, `${conv} .e-run:has([data-status=error])`)));
  const errRun = `${conv} .e-run:has([data-tool=bash][data-status=error])`;
  if (style === "pivot") {
    ok(T("11 open-inbox: runs start folded to one line; the folded line of the failing run names the error"), (await count(p, `${conv} [data-run][data-fold=lines]`)) === 0 && (await count(p, `${conv} [data-run][data-fold=folded] .run-line`)) >= 3 && /bash/.test(await text(p, `${errRun} .run-line`)) && /오류/.test(await text(p, `${errRun} .run-line`)), await text(p, `${errRun} .run-line`));
    await p.click(`${errRun} .run-line`);
    ok(T("11 open-inbox: a click opens the run to one row per step; the errored card is open and its output visible"), (await count(p, `${conv} [data-run][data-fold=lines]`)) === 1 && (await count(p, `${errRun} [data-tool]`)) >= 2 && (await p.isVisible(`${errRun} [data-tool=bash][data-status=error]`)) && (await p.locator(`${errRun} [data-tool=bash][data-status=error]`).innerText()).includes("30 sends"));
    await p.click(`${errRun} [data-thinking] [data-act=sfold] >> nth=0`);
    ok(T("11 open-inbox: a thought inside the open run opens on its own click"), (await count(p, `${conv} [data-thinking][data-open="1"]`)) === 1);
    await shot(p, "05-session");
    await p.click(`${errRun} .run-line`);
    ok(T("11 open-inbox: a second click on the run line folds it back"), (await count(p, `${conv} [data-run][data-fold=lines]`)) === 0);
  } else {
    ok(T("11 open-inbox: each run is a turn; tool headers carry their arguments; the error output is visible"), (await count(p, `${conv} [data-turn]`)) >= 3 && /upload\.retry/.test(await text(p, `${errRun} [data-tool=bash]`)) && (await p.locator(`${errRun} [data-tool=bash][data-status=error]`).innerText()).includes("30 sends"));
    await p.click(`${errRun} [data-thinking][data-act=sfold] >> nth=0`);
    ok(T("11 open-inbox: a thinking block opens on click"), (await count(p, `${conv} [data-thinking][data-open="1"]`)) === 1);
    await shot(p, "05-session");
  }

  // 12 pick-3
  await p.click('[data-answer="T-201:r201q:0"]');
  ok(T("12 pick-3: answering in the report clears the Inbox"), (await stepId(p)) === "pick-3" && (await inbox(p)) === 0 && /재시도 3회/.test(await text(p, `${q201} .opt.chosen`)));

  // 13 stall, 14 resume
  await p.click("[data-act=next]");
  ok(T("13 stall: T-202 in the Inbox as 멈춤 under its own group"), (await stepId(p)) === "stall" && (await text(p, '.card[data-t="T-202"] .tag')) === "멈춤" && (await groups(p, '[data-view="home"]')) === "stall");
  await p.click('[data-answer="T-202:s202:0"]');
  ok(T("14 resume: T-202 runs again"), (await stepId(p)) === "resume" && (await inbox(p)) === 0 && (await attr(p, '.srow[data-t="T-202"]', "data-status")) === "running");

  // 15 add-req
  const mainBefore = await count(p, "#main .mlog > *");
  await p.click('.srow[data-t="T-203"]');
  ok(T("15 add-req: the composer says it goes to T-203's Executor"), /T-203 의 Executor/.test(await text(p, ".composer .route")) && (await p.inputValue('[data-composer="T-203"]')) === "차트에 Tesla 도 넣어 줘");
  await p.press('[data-composer="T-203"]', "Enter");
  const e203 = await lastEntries(p, "T-203", 2);
  ok(T("15 add-req: T-203's Executor acknowledges; nothing went to Main"), (await stepId(p)) === "add-req" && /Tesla/.test(e203[0]) && /Tesla/.test(e203[1]) && (await count(p, "#main .mlog > *")) === mainBefore);

  // 16 bug-ready
  await p.click("[data-act=next]");
  ok(T("16 bug-ready: T-201's Ready under Ready · 리뷰; T-202 ended by Main's answer"), (await stepId(p)) === "bug-ready" && (await groups(p, '[data-view="home"]')) === "ready" && (await attr(p, '.srow[data-t="T-202"]', "data-status")) === "ended");

  // 17 open-diff
  await p.click(`${c201} .lead`);
  const r201 = '.rep[data-entry="r201r"]';
  ok(T("17 open-diff: Ready keeps how, changed, diagram, verified, next"), (await parts(p, r201)) === "how,changed,diagram,verified,next");
  const fix = `.sv .conv [data-tool=edit] [data-diff]`;
  ok(T("17 open-diff: the fix run shows the retry.ts edit as a diff with + and - rows"), (await count(p, fix)) >= 1 && (await count(p, `${fix} .add`)) > 0 && (await count(p, `${fix} .del`)) > 0);
  ok(T("17 open-diff: the chosen 3 reaches the fix run's edit (no unfilled placeholder)"), /MAX_RETRIES = 3/.test(await p.$$eval(fix, (n) => n.map((x) => x.textContent).join("\n"))) && !/\{(retry|worst|delays)\}/.test(await p.$eval(".sv .conv", (n) => n.innerHTML)));
  await p.click(`${r201} [data-act=pane][data-kind=diff]`);
  const s1 = await box(p, "#tiles .pane[data-kind=session]"), d1 = await box(p, "#tiles .pane[data-kind=diff]");
  ok(T("17 open-diff: diff tiles beside the session"), (await stepId(p)) === "open-diff" && (await count(p, "#tiles .slot")) === 2 && d1.x > s1.x + s1.w - 2 && /MAX_RETRIES = 3/.test(await text(p, "#tiles .pane[data-kind=diff] .hunks")));
  await shot(p, "06-open-diff");

  // 18 approve
  await p.click('[data-answer="T-201:r201r:0"]');
  ok(T("18 approve: T-201 ends, composer read-only"), (await stepId(p)) === "approve" && (await attr(p, '.srow[data-t="T-201"]', "data-status")) === "ended" && (await count(p, ".composer.ended")) === 1);

  // 19 research-result
  await p.click("[data-act=next]");
  const c203 = '.card[data-t="T-203"]';
  ok(T("19 research-result: T-203's result is in the Inbox"), (await stepId(p)) === "research-result" && (await text(p, `${c203} .tag`)) === "결과");

  // 20 open-result, 21 open-md, 22 md-source, 23 open-html
  await p.click(`${c203} .lead`);
  const r203 = '.rep[data-entry="r203r"]';
  ok(T("20 open-result: T-203 opens at its report; the report offers its files"), (await stepId(p)) === "open-result" && (await count(p, `${r203} [data-part=changed] [data-act=openfile][data-file="robotics-structure.md"]`)) === 1 && (await count(p, `${r203} [data-part=changed] [data-act=openfile][data-file="robotics-structure.html"]`)) === 1);
  await p.click(`${r203} [data-act=openfile][data-file="robotics-structure.md"]`);
  const md = '#tiles .pane[data-kind=md]';
  ok(T("21 open-md: the .md opens rendered in a pane beside the session"), (await stepId(p)) === "open-md" && (await count(p, "#tiles .slot")) === 2 && (await count(p, `${md} .mdv h1, ${md} .mdv h2`)) >= 7 && (await count(p, `${md} .mdsrc`)) === 0);
  await shot(p, "07-open-md");
  await p.click(`${md} [data-act=mdmode]`);
  ok(T("22 md-source: the toggle shows the Markdown source"), (await stepId(p)) === "md-source" && (await count(p, `${md} .mdsrc`)) === 1 && /^# /m.test(await text(p, `${md} .mdsrc`)) && (await count(p, `${md} .mdv`)) === 0);
  await p.click(`${md} [data-act=mdmode]`);
  ok(T("22 md-source: and back to rendered"), (await count(p, `${md} .mdv`)) === 1);
  await p.click(`${r203} [data-act=openfile][data-file="robotics-structure.html"]`);
  const hv = (f) => `#tiles .pane[data-kind=html] iframe.htmlv[title="${f}"]`;
  ok(T("23 open-html: the report HTML opens in a sandboxed preview pane (third tile)"), (await stepId(p)) === "open-html" && (await count(p, "#tiles .slot")) === 3 && (await attr(p, hv("robotics-structure.html"), "sandbox")) === "");
  const fr = await (await p.$(hv("robotics-structure.html"))).contentFrame();
  ok(T("23 open-html: the preview loaded the document"), /로봇/.test(await fr.textContent("body")));
  await shot(p, "08-open-html");

  // 24 charts-please
  await p.press('[data-composer="T-203"]', "Enter");
  ok(T("24 charts-please: the reply answers the report and T-203 continues"), (await stepId(p)) === "charts-please" && (await inbox(p)) === 0 && /글이 너무 많아/.test(await text(p, `${r203} .replied`)));

  // 25 evening: Main's split question first
  await p.click('[data-act="home"] >> nth=0');
  await p.click("[data-act=next]");
  ok(T("25 evening: 19:30, Inbox 3 in order Main 질문 → Ready"), (await stepId(p)) === "evening" && (await text(p, "#clock")) === "19:30" && (await inbox(p)) === 3 && (await groups(p, '[data-view="home"]')) === "main,ready");
  ok(T("25 evening: the first card is Main's split question"), (await p.$eval('[data-view="home"] .card', (n) => n.dataset.t)) === "main" && (await count(p, '.card[data-t="main"] [data-answer="main:m-split:0"]')) === 1);
  ok(T("25 evening: the sidebar Inbox lists Main first too"), (await p.$eval("#sb-inbox .ib", (n) => n.dataset.t)) === "main");
  await shot(p, "09-evening");

  // 26 split: Main creates T-205
  await p.click('[data-answer="main:m-split:0"]');
  ok(T("26 split: picking lets Main create T-205 in khu-xai"), (await stepId(p)) === "split" && (await count(p, '.folder[data-ws="khu-xai"] .srow[data-t="T-205"]')) === 1 && /T-205/.test(await text(p, "#main .mlog")) && (await inbox(p)) === 2);
  await shot(p, "10-split");

  // 27 evening-open
  await p.click('.srow[data-t="T-203"]');
  ok(T("27 evening-open: the divider sits above the first unread entry (the 16:30 charts run), the charts report after it"), (await stepId(p)) === "evening-open" && (await p.$eval("[data-divider]", (n) => n.nextElementSibling.dataset.entry)) === "x203-charts" && (await p.$eval("[data-divider]", (n) => { let x = n.nextElementSibling; while (x) { if (x.dataset.entry === "r203c") return true; x = x.nextElementSibling; } return false; })));
  const dTop = await topInConv(p, "[data-divider]");
  ok(T("27 evening-open: opens scrolled to the divider"), dTop !== null && dTop >= -2 && dTop <= 40, `top ${dTop}`);

  // 28 open-charts
  await p.click('.rep[data-entry="r203c"] [data-act=openfile][data-file="charts.html"]');
  ok(T("28 open-charts: charts.html opens as a tab of the existing preview pane (still 3 tiles)"), (await stepId(p)) === "open-charts" && (await count(p, hv("charts.html"))) === 1 && (await count(p, "#tiles .slot")) === 3 && (await count(p, "#tiles .pane[data-kind=html] [data-act=ftab]")) === 2);
  const fc = await (await p.$(hv("charts.html"))).contentFrame();
  ok(T("28 open-charts: five inline SVG charts, no script"), (await fc.$$eval("svg", (n) => n.length)) === 5 && (await fc.$$eval("script", (n) => n.length)) === 0);
  await shot(p, "11-open-charts");

  // 29 search, 30 search-open
  await p.click('[data-act="search"]');
  await p.keyboard.type("visual.html");
  const res = await p.$$eval(".res", (n) => n.map((x) => x.dataset.t).sort().join(","));
  ok(T("29 search: “visual.html” finds T-188 and T-204 (and T-205)"), (await stepId(p)) === "search" && /T-188/.test(res) && /T-204/.test(res), res);
  await p.click('.preview [data-act="open"][data-t="T-188"]');
  ok(T("30 search-open: T-188 read-only at the found report; last step"), (await stepId(p)) === "search-open" && (await count(p, ".composer.ended")) === 1 && (await p.isDisabled("[data-act=next]")));
  await shot(p, "12-search-open");
  ok(T("no page errors while walking"), errors.length === 0, errors.join(" | "));
  await p.close();
}
await walk("pi");
await walk("pivot");

// ================================================================ the style toggle switches in place and keeps the step
{
  const o = await open(1440, 900, "?step=open-diff&style=pi");
  await o.click(".sv-bar [data-act=style][data-style=pivot]");
  ok("toggle: switching to B redraws the same session in the Pivot style and keeps the step", (await count(o, ".sv .conv.style-pivot")) === 1 && (await stepId(o)) === "open-diff" && /style=pivot/.test(o.url()));
  await o.screenshot({ path: `${OUT}/toggle-pivot.png` });
  await o.close();
}

// ================================================================ Override returns Main's answer to the Inbox
{
  const o = await open(1440, 900, "?step=behalf");
  await o.click('#main .behalf[data-behalf="T-204"] [data-act=override]');
  const c = '.card[data-t="T-204"]';
  ok("override: Main's answer for T-204 is back in the Inbox", (await inbox(o)) === 2 && (await text(o, `${c} .tag`)) === "Main 답 되돌림");
  await o.click(`${c} [data-answer^="T-204:"][data-answer$=":1"]`);
  ok("override: picking the other option answers it as the person", (await inbox(o)) === 1 && (await attr(o, '.srow[data-t="T-204"]', "data-status")) === "running");
  await o.close();
}

// ================================================================ phone 390x844: nothing overflows sideways
for (const [name, q] of [["home", "?step=evening"], ["main-page", "?step=main-page"], ["session-pi", "?step=open-diff&style=pi"], ["session-pivot", "?step=open-diff&style=pivot"], ["session-md", "?step=open-md"]]) {
  const m = await open(390, 844, q);
  const w = await m.evaluate(() => [document.documentElement.scrollWidth, document.body.scrollWidth]);
  ok(`390px ${name}: no horizontal overflow`, w[0] <= 390 && w[1] <= 390, `scrollWidth ${w[0]}/${w[1]}`);
  await m.screenshot({ path: `${OUT}/phone-${name}.png` });
  await m.close();
}
ok("no page errors on phone", errors.length === 0, errors.join(" | "));

// ================================================================ guide page: links answer, every step's deep link loads at that step
{
  const g = await (await browser.newContext()).newPage();
  const r = await g.goto(ROOT);
  ok("guide page answers 200", r.status() === 200);
  const urls = await g.$$eval("a[href], img[src]", (n) => [...new Set(n.map((x) => x.href || x.src).filter((u) => u.startsWith("http")))]);
  const bad = [];
  for (const u of urls) { const x = await g.request.get(u); if (x.status() !== 200) bad.push(`${x.status()} ${u}`); }
  ok(`all ${urls.length} links and screenshots on the guide answer 200`, bad.length === 0, bad.join(" | "));
  const deep = urls.filter((u) => u.includes("/console/?step="));
  const before = errors.length;
  const wrong = [];
  for (const u of deep) {
    const d = await open(1440, 900, u.slice(BASE.length));
    const want = new URL(u).searchParams.get("step");
    if ((await stepId(d)) !== want) wrong.push(want);
    await d.close();
  }
  const nSteps = await (async () => { const d = await open(1440, 900, ""); const n = await d.$$eval("#stepsel option", (o) => o.length); await d.close(); return n; })();
  const ids = new Set(deep.map((u) => new URL(u).searchParams.get("step")));
  ok(`every step (${nSteps}) has a deep link on the guide that loads at its step without page errors`, ids.size === nSteps && wrong.length === 0 && errors.length === before, `${ids.size} ids · ${wrong.join(",")} ${errors.slice(before).join(" | ")}`);
}

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
