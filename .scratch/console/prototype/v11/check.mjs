// Walks prototype v11's scenario in Chromium at 1440x900 by clicking the real controls (the Main composer,
// Inbox cards, option buttons, the session composer, the diff button, search), checks the state after each
// step, then checks Override, the guide page and its deep links, and 390 px phones. Screens go to screens/.
// Run against the served prototype:
//   PLAYWRIGHT_DIR=<a node_modules holding playwright> node check.mjs [url of v11/] [screens dir]
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(`${process.env.PLAYWRIGHT_DIR ?? process.cwd()}/`);
const { chromium } = require("playwright");
const ROOT = process.argv[2] ?? "http://100.79.254.2:8765/v11/";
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
const shot = (p, name) => p.screenshot({ path: `${OUT}/${name}.png` });
const count = (p, sel) => p.$$eval(sel, (n) => n.length);
const text = (p, sel) => p.textContent(sel);
const stepId = (p) => p.getAttribute("#scn [data-step-id]", "data-step-id");
const inbox = async (p) => +(await text(p, "[data-count=inbox]"));
const parts = (p, sel) => p.$$eval(`${sel} > .part`, (n) => n.map((x) => x.dataset.part).join(","));
const attr = (p, sel, a) => p.getAttribute(sel, a);
// Where an element sits inside the session conversation's viewport (0 = its top edge).
const topInConv = (p, sel) => p.evaluate((s) => {
  const el = document.querySelector(s);
  const conv = el && el.closest(".conv");
  return el && conv ? Math.round(el.getBoundingClientRect().top - conv.getBoundingClientRect().top) : null;
}, sel);
const box = (p, sel) => p.$eval(sel, (n) => { const r = n.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; });
const lastEntries = (p, tid, n) => p.evaluate(([t, k]) => [...document.querySelectorAll(`.sv[data-t="${t}"] .conv-in > [data-entry]`)].slice(-k).map((x) => x.textContent.replace(/\s+/g, " ").trim()), [tid, n]);

// ================================================================ desktop 1440x900: the scenario, step by step
const p = await open(1440, 900);

// 1 start
ok("1 start: the scenario bar shows step 1/23 at 09:00", (await stepId(p)) === "start" && (await text(p, "#clock")) === "09:00");
ok("1 start: Inbox 0 and no unread dot anywhere", (await inbox(p)) === 0 && (await count(p, '.srow[data-unread="1"]')) === 0);
ok("1 start: workspace folders carry host labels (pivot node, khu-xai central); Recents below", /node/.test(await text(p, '.folder[data-ws="pivot"] .host')) && /central/.test(await text(p, '.folder[data-ws="khu-xai"] .host')) && (await count(p, "#sb-recents .srow")) === 1);
ok("1 start: no separate feed, the Home view is the Inbox", (await count(p, '[data-view="home"] h1')) === 1 && /Inbox/.test(await text(p, '[data-view="home"] h1')));
await shot(p, "01-start");

// 2-5 four commands to Main in a row, through the Main composer
const made = { "cmd-bug": ["T-201"], "cmd-research": ["T-202", "T-203"], "cmd-report": ["T-204"], "cmd-vague": [] };
for (const [id, list] of Object.entries(made)) {
  const v = await p.inputValue("#main-in");
  await p.click("#main-in");
  await p.press("#main-in", "Enter");
  ok(`${id}: the prefilled command (“${v}”) goes to Main and plays the step`, v.length > 0 && (await stepId(p)) === id);
  for (const t of list) ok(`${id}: ${t} appears in the sidebar`, (await count(p, `.srow[data-t="${t}"]`)) === 1);
}
ok("commands: T-201 sits in pivot, T-204 in khu-xai, T-202 and T-203 in Recents", (await count(p, '.folder[data-ws="pivot"] .srow[data-t="T-201"]')) === 1 && (await count(p, '.folder[data-ws="khu-xai"] .srow[data-t="T-204"]')) === 1 && (await count(p, '#sb-recents .srow[data-t="T-202"], #sb-recents .srow[data-t="T-203"]')) === 2);
ok("cmd-vague: Main does not guess (four messages from the person, no fifth Ticket)", (await count(p, "#main .msg-you")) === 4 && (await count(p, ".srow")) === 8);
await shot(p, "02-commands");

// 6 dispatch
await p.click("[data-act=next]");
const disp = '#main .rep[data-entry="m-dispatch"]';
ok("6 dispatch: Main answers the burst with one show-me report", (await stepId(p)) === "dispatch" && (await count(p, disp)) === 1);
ok("6 dispatch: parts in order how, changed, diagram, next", (await parts(p, disp)) === "how,changed,diagram,next", await parts(p, disp));
ok("6 dispatch: the tree runs command → Ticket → Executor for T-201..T-204 and marks ④ held", await p.$eval(`${disp} [data-part=diagram] pre`, (n) => ["T-201", "T-202", "T-203", "T-204", "보류"].every((x) => n.textContent.includes(x)) && (n.textContent.match(/Executor/g) || []).length === 4));
ok("6 dispatch: ④ asks back with 3 options, none with a preview (nothing visible to show)", (await count(p, `${disp} .opt`)) === 3 && (await count(p, `${disp} .pv`)) === 0);
ok("6 dispatch: ends with Divergence: None", (await text(p, `${disp} [data-divergence]`)).trim() === "Divergence: None");
await shot(p, "03-dispatch");

// 7 clarify: the person picks in Main
await p.click('[data-answer="main:m-dispatch:0"]');
ok("7 clarify: picking in Main plays the step and marks the option chosen", (await stepId(p)) === "clarify" && (await count(p, `${disp} .opt.chosen`)) === 1);
ok("7 clarify: Main forwards it to T-204, whose session gets the line (unread dot)", /T-204 에 전했습니다/.test(await text(p, "#main .mlog")) && (await attr(p, '.srow[data-t="T-204"]', "data-unread")) === "1");

// 8 bug-cause
await p.click("[data-act=next]");
const c201 = '.card[data-t="T-201"]';
ok("8 bug-cause: the question lands in the Inbox (1) as an excerpt of T-201's report", (await stepId(p)) === "bug-cause" && (await inbox(p)) === 1 && (await count(p, c201)) === 1 && (await text(p, `${c201} .tag`)) === "질문");
ok("8 bug-cause: the excerpt carries the decision context and two options, each with its diff preview", /재시도 상한/.test(await text(p, `${c201} .asked`)) && (await count(p, `${c201} .opt`)) === 2 && (await count(p, `${c201} .opt .pv [data-pic=diff]`)) === 2);
ok("8 bug-cause: the excerpt is not the whole report (no ① ② ③ parts)", (await count(p, `${c201} .part`)) === 0);
ok("8 bug-cause: T-201's sidebar row has the unread dot and the Inbox ring", (await attr(p, '.srow[data-t="T-201"]', "data-unread")) === "1" && (await count(p, '.srow[data-t="T-201"] .ring')) === 1 && (await count(p, '#sb-inbox .ib[data-t="T-201"]')) === 1);
await shot(p, "04-bug-cause-inbox");

// 9 behalf
await p.click("[data-act=next]");
ok("9 behalf: Main's line for T-204 names the answer and offers Override; the Inbox stays at 1", (await stepId(p)) === "behalf" && (await count(p, '#main .behalf[data-behalf="T-204"] [data-act=override]')) === 1 && /인라인 SVG/.test(await text(p, '#main .behalf[data-behalf="T-204"]')) && (await inbox(p)) === 1);
await shot(p, "05-behalf");

// 10 open-inbox: click the excerpt
await p.click(`${c201} .lead`);
const q201 = '.rep[data-entry="r201q"]';
ok("10 open-inbox: the click plays the step and opens T-201's session", (await stepId(p)) === "open-inbox" && (await attr(p, ".sv", "data-t")) === "T-201");
const tl = await box(p, "#tiles"), sl = await box(p, "#tiles .slot");
ok("10 open-inbox: one session pane, full width, no split", (await count(p, "#tiles .slot")) === 1 && (await count(p, "#tiles .gut")) === 0 && Math.abs(sl.w - tl.w) <= 2, JSON.stringify({ tl, sl }));
const qTop = await topInConv(p, q201);
ok("10 open-inbox: scrolled to the report (its top within 40 px of the conversation's top)", qTop !== null && qTop >= -2 && qTop <= 40, `top ${qTop}`);
ok("10 open-inbox: the report sits inline in the conversation, after the brief and the Executor's lines", await p.$eval(q201, (n) => n.parentElement.classList.contains("conv-in") && !!n.previousElementSibling && n.previousElementSibling.matches(".e-exec")));
ok("10 open-inbox: parts in order how, changed, diagram, next; Divergence: None last", (await parts(p, q201)) === "how,changed,diagram,next" && (await p.$eval(q201, (n) => n.lastElementChild.matches("[data-divergence]") && n.lastElementChild.textContent.trim() === "Divergence: None")));
ok("10 open-inbox: the cause is a sequence diagram; what was run is a command with output", (await count(p, `${q201} [data-part=diagram] svg.seq`)) === 1 && (await count(p, `${q201} [data-part=how] [data-pic=code]`)) === 1 && (await count(p, `${q201} [data-part=changed] [data-pic=files]`)) === 1);
ok("10 open-inbox: both options carry their diff preview", (await count(p, `${q201} .opt .pv`)) === 2);
ok("10 open-inbox: T-201's unread dot is gone once opened", (await attr(p, '.srow[data-t="T-201"]', "data-unread")) === "0");
await shot(p, "06-open-inbox");

// 11 pick-3 inside the report
await p.click('[data-answer="T-201:r201q:0"]');
ok("11 pick-3: answering in the report clears the Inbox and marks the option chosen", (await stepId(p)) === "pick-3" && (await inbox(p)) === 0 && /재시도 3회/.test(await text(p, `${q201} .opt.chosen`)));
ok("11 pick-3: the answer and the Executor's reply follow in the session", /재시도 3회/.test((await lastEntries(p, "T-201", 2)).join(" ")) && /상한 3회/.test((await lastEntries(p, "T-201", 1))[0]));
await shot(p, "07-pick-3");

// 12 stall
await p.click("[data-act=next]");
const c202 = '.card[data-t="T-202"]';
ok("12 stall: T-202 joins the Inbox as 멈춤 with a 재개 option", (await stepId(p)) === "stall" && (await inbox(p)) === 1 && (await text(p, `${c202} .tag`)) === "멈춤" && /재개/.test(await text(p, '[data-answer="T-202:s202:0"]')));
ok("12 stall: the excerpt quotes the session's system line (40 minutes, last line 10:40)", /40분/.test(await text(p, `${c202} .lead`)) && /10:40/.test(await text(p, `${c202} .lead`)));
ok("12 stall: T-202's sidebar dot shows stalled", (await attr(p, '.srow[data-t="T-202"]', "data-status")) === "stalled");
await shot(p, "08-stall");

// 13 resume from the Inbox
await p.click('[data-answer="T-202:s202:0"]');
ok("13 resume: 재개 from the Inbox clears it and T-202 runs again", (await stepId(p)) === "resume" && (await inbox(p)) === 0 && (await attr(p, '.srow[data-t="T-202"]', "data-status")) === "running");

// 14 add-req: open T-203 from the sidebar, write inside its session
const mainBefore = await count(p, "#main .mlog > *");
await p.click('.srow[data-t="T-203"]');
ok("14 add-req: opening T-203 from the sidebar is not yet the step", (await stepId(p)) === "resume" && (await attr(p, ".sv", "data-t")) === "T-203");
ok("14 add-req: the composer says where it goes (T-203's Executor)", /T-203 의 Executor/.test(await text(p, ".composer .route")) && (await p.inputValue('[data-composer="T-203"]')) === "차트에 Tesla 도 넣어 줘");
await p.press('[data-composer="T-203"]', "Enter");
const e203 = await lastEntries(p, "T-203", 2);
ok("14 add-req: the requirement goes to T-203's Executor, which acknowledges it", (await stepId(p)) === "add-req" && /나 → T-203 Executor/.test(e203[0]) && /Tesla/.test(e203[0]) && /Tesla/.test(e203[1]) && /Executor/.test(e203[1]));
ok("14 add-req: nothing went to Main", (await count(p, "#main .mlog > *")) === mainBefore);
await shot(p, "09-add-req");

// 15 bug-ready
await p.click("[data-act=next]");
ok("15 bug-ready: T-201's Ready is in the Inbox; its options carry no preview", (await stepId(p)) === "bug-ready" && (await inbox(p)) === 1 && (await text(p, `${c201} .tag`)) === "Ready" && (await count(p, `${c201} .pv`)) === 0);
ok("15 bug-ready: meanwhile T-202 ended and Main answered its routine question", (await attr(p, '.srow[data-t="T-202"]', "data-status")) === "ended" && (await count(p, '#main .behalf[data-behalf="T-202"]')) === 1);
await shot(p, "10-bug-ready");

// 16 open-diff: open the excerpt, then the diff button inside the report
await p.click(`${c201} .lead`);
const r201 = '.rep[data-entry="r201r"]';
const rTop = await topInConv(p, r201);
ok("16 open-diff: the Ready opens full width at the report", (await count(p, "#tiles .slot")) === 1 && rTop !== null && rTop >= -2 && rTop <= 40, `top ${rTop}`);
ok("16 open-diff: Ready keeps the order how, changed, diagram, verified, next", (await parts(p, r201)) === "how,changed,diagram,verified,next", await parts(p, r201));
ok("16 open-diff: changed is a file-tree diff, diagram a call-tree diff, verified commands with output", (await count(p, `${r201} [data-part=changed] [data-pic=files]`)) === 1 && (await count(p, `${r201} [data-part=diagram] [data-pic=calltree]`)) === 1 && /\$ npm test[\s\S]*3 passed/.test(await text(p, `${r201} [data-part=verified] pre`)));
ok("16 open-diff: the chosen 3 flows into the report; Divergence: None; no option previews", /3회/.test(await text(p, `${r201} .lead`)) && (await text(p, `${r201} [data-divergence]`)).trim() === "Divergence: None" && (await count(p, `${r201} .pv`)) === 0);
await p.click(`${r201} [data-act=pane][data-kind=diff]`);
const s1 = await box(p, '#tiles .pane[data-kind=session]'), d1 = await box(p, '#tiles .pane[data-kind=diff]');
ok("16 open-diff: the diff pane tiles beside the session (session left | diff right)", (await stepId(p)) === "open-diff" && (await count(p, "#tiles .slot")) === 2 && d1.x > s1.x + s1.w - 2, JSON.stringify({ s1, d1 }));
ok("16 open-diff: the diff shows retry.ts with MAX_RETRIES = 3", /MAX_RETRIES = 3/.test(await text(p, "#tiles .pane[data-kind=diff] .hunks")));
await shot(p, "11-open-diff");

// 17 approve inside the report
await p.click('[data-answer="T-201:r201r:0"]');
ok("17 approve: approving in the report clears the Inbox and ends T-201", (await stepId(p)) === "approve" && (await inbox(p)) === 0 && (await attr(p, '.srow[data-t="T-201"]', "data-status")) === "ended");
ok("17 approve: a system line says what happens next; the composer turns read-only", /머지를 기다림/.test((await lastEntries(p, "T-201", 1))[0]) && (await count(p, ".composer.ended")) === 1);
await shot(p, "12-approve");

// 18 research-result
await p.click("[data-act=next]");
const c203 = '.card[data-t="T-203"]';
ok("18 research-result: T-203's result is in the Inbox", (await stepId(p)) === "research-result" && (await inbox(p)) === 1 && (await text(p, `${c203} .tag`)) === "결과");
ok("18 research-result: a preview only where the result is visible (the document, not the reply option)", (await count(p, `${c203} .opt[data-opt="0"] .pv [data-pic=shot]`)) === 1 && (await count(p, `${c203} .opt[data-opt="1"] .pv`)) === 0);
await shot(p, "13-research-result");

// 19 charts-please: reply inside the session
await p.click(`${c203} .lead`);
ok("19 charts-please: the composer is prefilled with the person's reply", (await p.inputValue('[data-composer="T-203"]')) === "글이 너무 많아, 차트로 바꿔 줘");
await p.press('[data-composer="T-203"]', "Enter");
ok("19 charts-please: the reply answers the report (Inbox 0) and T-203 continues", (await stepId(p)) === "charts-please" && (await inbox(p)) === 0 && /글이 너무 많아/.test(await text(p, '.rep[data-entry="r203r"] .replied')) && (await attr(p, '.srow[data-t="T-203"]', "data-status")) === "running" && /차트/.test((await lastEntries(p, "T-203", 1))[0]));
await shot(p, "14-charts-please");

// 20 evening
await p.click('[data-act="home"] >> nth=0');
await p.click("[data-act=next]");
const unreadRows = await p.$$eval('.srow[data-unread="1"]', (n) => n.map((x) => x.dataset.t).sort().join(","));
ok("20 evening: 19:30, unread dots on T-202, T-203, T-204 (not on T-201, read before it ended)", (await stepId(p)) === "evening" && (await text(p, "#clock")) === "19:30" && unreadRows === "T-202,T-203,T-204", unreadRows);
ok("20 evening: two Ready reports wait in the Inbox (T-203 charts, T-204 report)", (await inbox(p)) === 2 && (await count(p, c203)) === 1 && (await count(p, '.card[data-t="T-204"]')) === 1);
await shot(p, "15-evening");

// 21 evening-open: the unread divider
await p.click('.srow[data-t="T-203"]');
ok("21 evening-open: the divider sits right above the first unread entry, the charts report", (await stepId(p)) === "evening-open" && (await p.$eval("[data-divider]", (n) => n.nextElementSibling.dataset.entry)) === "r203c");
const dTop = await topInConv(p, "[data-divider]");
ok("21 evening-open: the session opens scrolled to the divider", dTop !== null && dTop >= -2 && dTop <= 40, `top ${dTop}`);
ok("21 evening-open: what was read stays above it (the 15:35 reply and its answer)", await p.$eval("[data-divider]", (n) => /차트로 바꿔/.test(n.previousElementSibling.previousElementSibling.textContent) || /차트로 바꿔/.test(n.previousElementSibling.textContent)));
ok("21 evening-open: the charts report shows its UI result as a screenshot; T-203's dot is gone", (await count(p, '.rep[data-entry="r203c"] [data-part=changed] [data-pic=shot]')) === 1 && (await attr(p, '.srow[data-t="T-203"]', "data-unread")) === "0");
await shot(p, "16-evening-open");

// 22 search
await p.click('[data-act="search"]');
await p.keyboard.type("visual.html");
const res = await p.$$eval(".res", (n) => n.map((x) => x.dataset.t).join(","));
ok("22 search: “visual.html” plays the step and finds T-204 (today) and T-188 (yesterday)", (await stepId(p)) === "search" && res.split(",").sort().join(",") === "T-188,T-204", res);
ok("22 search: snippets and the preview highlight the hit; T-188 previewed read-only", (await count(p, ".res .snip mark")) === 2 && (await count(p, ".preview mark")) > 0 && (await attr(p, ".preview", "data-preview")) === "T-188" && /읽기 전용/.test(await text(p, ".preview .ph")));
await shot(p, "17-search");

// 23 search-open
await p.click('.preview [data-act="open"][data-t="T-188"]');
const hTop = await topInConv(p, '.rep[data-entry="r188"]');
ok("23 search-open: T-188's session opens at the found report, read-only", (await stepId(p)) === "search-open" && (await attr(p, ".sv", "data-t")) === "T-188" && hTop !== null && hTop >= -2 && hTop <= 40 && (await count(p, ".composer.ended")) === 1, `top ${hTop}`);
ok("23 search-open: the scenario is at its last step", (await p.isDisabled("[data-act=next]")));
await shot(p, "18-search-open");
ok("no page errors while walking the scenario", errors.length === 0, errors.join(" | "));

// ================================================================ Override returns Main's answer to the Inbox
{
  const o = await open(1440, 900, "?step=behalf");
  await o.click('#main .behalf[data-behalf="T-204"] [data-act=override]');
  const c = '.card[data-t="T-204"]';
  ok("override: Main's answer for T-204 is back in the Inbox beside T-201's question", (await inbox(o)) === 2 && (await count(o, c)) === 1 && (await text(o, `${c} .tag`)) === "Main 답 되돌림" && (await count(o, `${c} .opt`)) === 2);
  ok("override: Main's line says it was overridden; T-204 waits", /되돌림/.test(await text(o, '#main .behalf[data-behalf="T-204"]')) && (await attr(o, '.srow[data-t="T-204"]', "data-status")) === "waiting");
  await shot(o, "19-override");
  await o.click(`${c} [data-answer^="T-204:"][data-answer$=":1"]`);
  ok("override: picking the other option from the Inbox answers it as the person; T-204 runs on", (await inbox(o)) === 1 && (await count(o, c)) === 0 && (await attr(o, '.srow[data-t="T-204"]', "data-status")) === "running");
  await o.close();
}

// ================================================================ a change outside the brief is marked inside the picture
{
  const o = await open(1440, 900, "?step=evening");
  await o.click('.card[data-t="T-204"] .lead');
  const r = '.rep[data-entry="r204"]';
  ok("outside the brief: T-204's file tree marks the notebook line, and Divergence names it", (await o.$eval(`${r} [data-part=changed] [data-pic=files]`, (n) => /road_leak\.ipynb.*<- outside the brief/.test(n.querySelector(".ln.outside").textContent))) && /road_leak\.ipynb/.test(await text(o, `${r} [data-divergence]`)));
  await shot(o, "20-outside-the-brief");
  await o.close();
}

// ================================================================ phone 390x844: nothing overflows sideways
for (const [name, q] of [["home", "?step=evening"], ["session", "?step=open-diff"], ["session-divider", "?step=evening-open"]]) {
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
  ok(`all ${deep.length} step deep links on the guide load at their step without page errors`, deep.length === 23 && wrong.length === 0 && errors.length === before, `${wrong.join(",")} ${errors.slice(before).join(" | ")}`);
}

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
