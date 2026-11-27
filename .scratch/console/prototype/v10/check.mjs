// Drives prototype v10 in Chromium through flows 1-6 at 1440x900 and checks the state after each step,
// then loads three screens at 390x844 and checks nothing overflows sideways. Screenshots go to screens/.
// Run against the served prototype:
//   PLAYWRIGHT_DIR=<a node_modules holding playwright> node check.mjs [url of v10/] [screens dir]
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(`${process.env.PLAYWRIGHT_DIR ?? process.cwd()}/`);
const { chromium } = require("playwright");
const ROOT = process.argv[2] ?? "http://100.79.254.2:8765/v10/";
const BASE = `${ROOT}console/`;
const OUT = process.argv[3] ?? fileURLToPath(new URL("./screens", import.meta.url));
const results = [];
const ok = (name, cond, info = "") => { results.push(cond); console.log(cond ? "PASS" : "FAIL", name, info === "" ? "" : `· ${info}`); };
const browser = await chromium.launch();
const errors = [];

async function open(w, h, q = "") {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`${q}: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error") errors.push(`${q}: ${m.text()}`); });
  await p.goto(BASE + q);
  await p.waitForSelector("#sb .sb-new", { state: "attached" });
  return p;
}
const shot = (p, name) => p.screenshot({ path: `${OUT}/${name}.png` });
const slotOf = (p, kind, ticket) => p.evaluate(([k, t]) => {
  const el = [...document.querySelectorAll(`#tiles .pane[data-kind="${k}"]`)].find((n) => !t || n.querySelector(".bind").textContent.startsWith(t));
  if (!el) return null;
  const r = el.closest(".slot").getBoundingClientRect();
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
}, [kind, ticket]);
const tiles = (p) => p.$eval("#tiles", (n) => { const r = n.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });
const count = (p, sel) => p.$$eval(sel, (n) => n.length);
const text = (p, sel) => p.textContent(sel);
const layoutSig = (p) => p.$$eval("#tiles .slot", (s) => s.map((n) => { const r = n.getBoundingClientRect(); return `${n.querySelector(".pane").dataset.kind}@${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}x${Math.round(r.height)}`; }).join(" "));
const near = (a, b, d = 3) => Math.abs(a - b) <= d;
async function dragHeader(p, fromKind, toKind) {
  const h = await p.$(`#tiles .pane[data-kind="${fromKind}"] .pane-h .bind`);
  const hb = await h.boundingBox();
  const tb = await (await p.$(`#tiles .pane[data-kind="${toKind}"] .pane-b`)).boundingBox();
  await p.mouse.move(hb.x + 10, hb.y + hb.height / 2);
  await p.mouse.down();
  await p.mouse.move(hb.x + 40, hb.y + 30, { steps: 4 });
  await p.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 8 });
  return async () => { await p.mouse.up(); };
}

// ================================================================ desktop 1440x900
const p = await open(1440, 900);

// ---- flow 1: Home -> expand pivot -> T-142 opens auto-tiled
ok("home shows Inbox (3) with three cards", (await text(p, "[data-count=home]")) === "3" && (await count(p, ".card")) === 3);
ok("cards are oldest first: T-157, T-150, T-142", (await p.$$eval(".card", (c) => c.map((n) => n.dataset.card).join())) === "T-157,T-150,T-142");
ok("Main docked on the right with 2 answers on the person's behalf", (await count(p, "#main .behalf")) === 2);
ok("pivot folder starts collapsed", (await count(p, '.folder[data-ws="pivot"] .srow')) === 0);
await shot(p, "01-home");
await p.click('[data-act=fold][data-ws="pivot"]');
ok("expanding pivot lists its sessions most recent first", (await p.$$eval('.folder[data-ws="pivot"] .srow', (r) => r.map((n) => n.dataset.t).join())) === "T-142,T-139,T-131,T-124");
ok("T-142 row carries the Inbox ring", (await p.getAttribute('.srow[data-t="T-142"]', "data-inbox")) === "1");
await p.click('.srow[data-t="T-142"]');
let s1 = await slotOf(p, "session"), tl = await tiles(p);
ok("flow 1: workspace pivot opens with one session pane filling the tiled area", (await count(p, "#tiles .pane")) === 1 && s1 && near(s1.w, tl.w) && near(s1.h, tl.h), JSON.stringify({ s1, tl }));
ok("bar names workspace, ticket, branch, worktree", /pivot.*T-142.*t\/T-142-zod-bump.*\.worktrees\/T-142/.test(await text(p, ".ws-bar")));
ok("T-142 row is selected in the sidebar", await p.$eval('.srow[data-t="T-142"]', (n) => n.classList.contains("on")));
await shot(p, "02-flow1-session");

// ---- flow 2: diff, editor, terminal by the rule; maximise; resize; swap; close; 5th open
await p.click('#tiles .pane[data-kind=session] [data-act=open][data-kind=diff]');
s1 = await slotOf(p, "session"); let d = await slotOf(p, "diff");
ok("2 panes: session left | diff right", (await count(p, "#tiles .slot")) === 2 && d.x > s1.x + s1.w - 2 && near(d.y, s1.y) && near(d.h, s1.h), JSON.stringify({ s1, d }));
await p.click('#tiles .pane[data-kind=session] [data-act=file][data-file="src/api/schema.ts"]');
s1 = await slotOf(p, "session"); d = await slotOf(p, "diff"); let e = await slotOf(p, "editor");
ok("3 panes: right half splits, editor bottom-right, session keeps full height", (await count(p, "#tiles .slot")) === 3 && near(e.x, d.x) && e.y > d.y + d.h - 2 && near(s1.h, tl.h), JSON.stringify({ s1, d, e }));
await p.click('#tiles .pane[data-kind=session] [data-act=open][data-kind=terminal]');
s1 = await slotOf(p, "session"); d = await slotOf(p, "diff"); e = await slotOf(p, "editor"); let tm = await slotOf(p, "terminal");
ok("4 panes: left half splits, terminal bottom-left; diff and editor did not move", (await count(p, "#tiles .slot")) === 4 && near(tm.x, s1.x) && tm.y > s1.y + s1.h - 2 && near(d.x, e.x) && e.y > d.y, JSON.stringify({ s1, d, e, tm }));
ok("pane numbers follow open order 1-4", (await p.$$eval("#tiles .pane", (n) => n.map((x) => `${x.dataset.kind}:${x.querySelector(".num").textContent}`).sort().join())) === "diff:2,editor:3,session:1,terminal:4");
await shot(p, "03-flow2-four-panes");

await p.click('#tiles .pane[data-kind=diff] [data-act=max]');
d = await slotOf(p, "diff");
ok("maximise: diff fills the tiled area, the others leave the view", (await count(p, "#tiles .slot")) === 1 && near(d.w, tl.w) && near(d.h, tl.h) && /keep their slots/.test(await text(p, ".max-note")));
await shot(p, "04-flow2-maximised");
await p.keyboard.press("Escape");
ok("Esc restores the four slots", (await count(p, "#tiles .slot")) === 4 && (await layoutSig(p)).includes("diff@"));

const before = await slotOf(p, "session");
const g = await (await p.$("#tiles > .split > .gut")).boundingBox();
await p.mouse.move(g.x + g.width / 2, g.y + 200);
await p.mouse.down();
await p.mouse.move(g.x + g.width / 2 + 160, g.y + 200, { steps: 6 });
await p.mouse.up();
const after = await slotOf(p, "session");
ok("dragging the middle gutter 160px right widens the left column", after.w > before.w + 140, `${before.w} -> ${after.w}`);
const pivotLayout = await layoutSig(p);
await shot(p, "05-flow2-resized");

let drop = await dragHeader(p, "diff", "terminal");
ok("dragging a header marks the target pane", (await count(p, "#tiles .slot.drop")) === 1);
await shot(p, "06-flow2-dragging");
await drop();
d = await slotOf(p, "diff"); tm = await slotOf(p, "terminal"); s1 = await slotOf(p, "session");
ok("drop swaps diff and terminal: diff bottom-left, terminal top-right", near(d.x, s1.x) && d.y > s1.y && tm.x > s1.x + s1.w - 2 && near(tm.y, s1.y), JSON.stringify({ d, tm }));
drop = await dragHeader(p, "diff", "terminal");
await drop();
ok("swapping back restores the earlier layout", (await layoutSig(p)) === pivotLayout);

await p.click('#tiles .pane[data-kind=editor] [data-act=close]');
d = await slotOf(p, "diff");
ok("close editor: its sibling diff grows back to the full right height", (await count(p, "#tiles .slot")) === 3 && near(d.h, tl.h), JSON.stringify(d));
await shot(p, "07-flow2-closed-editor");
await p.click('#tiles .pane[data-kind=session] [data-act=file][data-file="src/api/routes.ts"]');
e = await slotOf(p, "editor"); d = await slotOf(p, "diff");
ok("reopening the editor puts it bottom-right again", (await count(p, "#tiles .slot")) === 4 && near(e.x, d.x) && e.y > d.y);
ok("ratio survived the close (left column stays wide)", (await slotOf(p, "session")).w === after.w);
const pivotLayout4 = await layoutSig(p);

await p.click('.srow[data-t="T-139"]');
ok("5th open becomes a tab in the focused slot: still 4 slots, 5 panes", (await count(p, "#tiles .slot")) === 4 && (await count(p, "#tiles .slot .tabs button")) === 2);
await shot(p, "08-flow2-fifth-as-tab");
await p.keyboard.press("Alt+KeyW");
ok("Alt+W closes the tab; the slot shows its earlier pane", (await count(p, "#tiles .tabs")) === 0 && (await layoutSig(p)) === pivotLayout4);

// keyboard: Alt+X command entry
await p.keyboard.press("Alt+KeyX");
ok("Alt+X opens the command entry", await p.isVisible("#cmd-in"));
await p.keyboard.type("maximise");
await p.keyboard.press("Enter");
ok("command 'maximise' maximises the focused pane", (await count(p, "#tiles .slot")) === 1);
await p.keyboard.press("Escape");
ok("Esc restores after the command", (await layoutSig(p)) === pivotLayout4);

// ---- flow 5: each workspace keeps its own layout
await p.click('[data-act=fold][data-ws="cataly"]');
await p.click('.srow[data-t="T-150"]');
ok("Cataly opens with its own single session pane", (await count(p, "#tiles .slot")) === 1 && /Cataly/.test(await text(p, ".ws-bar")));
await p.click('#tiles .pane[data-kind=session] [data-act=open][data-kind=diff]');
const catalyLayout = await layoutSig(p);
await shot(p, "09-flow5-cataly");
await p.click('.fname[data-ws="khu-xai"]');
ok("khu-xai has no sessions: empty tiled area with a hint", (await count(p, "#tiles .slot")) === 0 && /no sessions yet/.test(await text(p, "#tiles")));
await p.click('.srow[data-t="T-157"]');
ok("a Recents session opens on its own, labelled no workspace", (await count(p, "#tiles .slot")) === 1 && /Recents.*no workspace/.test(await text(p, ".ws-bar")));
await shot(p, "10-flow5-recents");
await p.click('.fname[data-ws="pivot"]');
ok("back to pivot: four panes with the resized ratio, as left", (await layoutSig(p)) === pivotLayout4, await layoutSig(p));
await p.click('.fname[data-ws="cataly"]');
ok("back to Cataly: its two panes, as left", (await layoutSig(p)) === catalyLayout);
await p.click('.fname[data-ws="pivot"]');

// ---- flow 3: Inbox approve, reply, open ticket, Alt+digit
await p.click("[data-act=home] >> nth=0");
await p.click('.card[data-card="T-142"] [data-act=approve]');
ok("Approve removes the card: Inbox (2)", (await text(p, "[data-count=home]")) === "2" && (await count(p, '.card[data-card="T-142"]')) === 0);
ok("T-142's Inbox ring is cleared in the sidebar; it runs again", (await p.getAttribute('.srow[data-t="T-142"]', "data-inbox")) === "0" && (await p.getAttribute('.srow[data-t="T-142"]', "data-status")) === "running");
ok("sidebar Inbox group and Alerts badge read 2", (await count(p, "#sb-inbox .ib")) === 2 && (await text(p, "[data-count=inbox]")) === "2");
await p.click('.card[data-card="T-150"] [data-act=reply]');
await p.keyboard.type("3 retries, and log the third failure");
await shot(p, "11-flow3-reply");
await p.click('.card[data-card="T-150"] [data-act=send]');
ok("Reply… + Send removes the card: Inbox (1)", (await text(p, "[data-count=home]")) === "1" && (await p.getAttribute('.srow[data-t="T-150"]', "data-inbox")) === "0");
await shot(p, "12-flow3-one-left");
await p.click('.card[data-card="T-157"] [data-act=ticket]');
ok("Open ticket jumps to T-157's session (Recents)", (await text(p, ".ws-bar")).includes("T-157") && (await count(p, '#tiles .pane[data-kind=session]')) === 1);
await p.click("[data-act=home] >> nth=0");
await p.keyboard.press("Alt+Digit2");
ok("Alt+2 picks option 2 (Hold) on the focused card: Inbox empty", (await text(p, "[data-count=home]")) === "0" && /T-157 answered · Hold/.test(await text(p, "#flash")), await text(p, "#flash"));
await shot(p, "13-flow3-empty");

// ---- flow 4: session search
await p.click("[data-act=search]");
await p.keyboard.type("zod");
const groups = await p.$$eval(".results h3", (h) => h.map((n) => n.textContent.split(" ·")[0]));
ok("results grouped by workspace: PIVOT, CATALY, RECENTS", groups.join("|") === "PIVOT|CATALY|RECENTS", groups.join("|"));
ok("5 sessions match zod", /^5 sessions/.test(await text(p, "[data-count=search]")), await text(p, "[data-count=search]"));
ok("snippets highlight the hit", (await count(p, ".res .snip mark")) === 5);
ok("ended T-131 is selected and previewed read-only at match 1 of 3", (await p.getAttribute(".preview", "data-preview")) === "T-131" && /READ-ONLY/.test(await text(p, ".preview .ph")) && (await text(p, "[data-match]")) === "1" && /of 3/.test(await text(p, ".preview .nav")));
await shot(p, "14-flow4-search");
await p.click("[data-act=mnext]");
ok("↓ moves to match 2 of 3", (await text(p, "[data-match]")) === "2" && /zod/.test(await text(p, ".preview li.hit")));
await p.click('[data-act=openmatch]');
const hitInPane = await p.$('#tiles .pane[data-kind=session] li.hit');
ok("Open in workspace: T-131 session in pivot, read-only, at the match", /pivot/.test(await text(p, ".ws-bar")) && hitInPane !== null && /READ-ONLY/.test(await p.$eval("#tiles .slot.focus .pane-h", (n) => n.textContent)) && /zod/.test(await hitInPane.textContent()));
ok("pivot had four slots, so T-131 opened as a tab in the focused slot", (await count(p, "#tiles .slot")) === 4 && (await count(p, "#tiles .tabs")) === 1);
await shot(p, "15-flow4-open-ended");
await p.keyboard.press("Alt+KeyW");

// ---- flow 6: the fake clock
await p.click("[data-act=reset]");
ok("reset: 11:21, Inbox 3 again", (await text(p, "#clock")) === "11:21" && (await text(p, "[data-count=inbox]")) === "3");
await p.click("[data-act=home] >> nth=0");
await p.click('.card[data-card="T-142"] [data-act=approve]');
const behalf0 = await count(p, "#main .behalf");
for (let i = 0; i < 4; i++) await p.click("[data-act=tick]");
ok("11:25: Main shows a line for what it answered on the person's behalf (T-139)", (await text(p, "#clock")) === "11:25" && (await count(p, "#main .behalf")) === behalf0 + 1 && (await p.$$eval("#main .behalf", (n) => n.at(-1).dataset.behalf)) === "T-139");
ok("T-142 ran after the approval and ended 3 minutes later", (await p.getAttribute('.srow[data-t="T-142"]', "data-status")) === "ended");
await p.click("[data-act=tick]"); await p.click("[data-act=tick]");
ok("11:27: T-139 asks; it joins the Inbox and its row gets the ring", (await text(p, "[data-count=home]")) === "3" && (await p.getAttribute('.srow[data-t="T-139"]', "data-inbox")) === "1" && (await p.getAttribute('.srow[data-t="T-139"]', "data-status")) === "waiting");
ok("11:27: Cataly's host is still unreachable (hollow dot)", await p.$eval('.folder[data-ws="cataly"] .host', (n) => n.classList.contains("off")));
await shot(p, "16-flow6-1127");
await p.click('[data-act=speed][data-speed="4"]');
await p.click("[data-act=play]");
await p.waitForFunction(() => document.querySelector("#clock").textContent >= "11:35", null, { timeout: 15000 });
await p.click("[data-act=play]");
ok("playing at 4x: T-158 started in khu-xai and asked; Inbox has 4", (await count(p, '.folder[data-ws="khu-xai"] .srow[data-t="T-158"]')) === 1 && (await text(p, "[data-count=home]")) === "4");
ok("Cataly host is reachable again", !(await p.$eval('.folder[data-ws="cataly"] .host', (n) => n.classList.contains("off"))));
ok("Main answered a second question on the person's behalf (T-158)", (await p.$$eval("#main .behalf", (b) => b.map((n) => n.dataset.behalf))).includes("T-158"));
await shot(p, "17-flow6-playing");
await p.click('#main .behalf[data-behalf="T-158"] [data-act=override]');
ok("Override puts Main's answer back in the Inbox beside T-158's own ask", (await count(p, '.card[data-card="T-158"]')) === 2 && (await text(p, "[data-count=home]")) === "5" && /overridden/.test(await text(p, '#main .behalf[data-behalf="T-158"]')));

// Alt+M and a canned reply from Main
await p.keyboard.press("Alt+KeyM");
await p.keyboard.type("what about T-139?");
await p.keyboard.press("Enter");
ok("Alt+M asks Main; Main replies about T-139", /T-139/.test(await p.$$eval("#main .msg-main", (n) => n.at(-1).textContent)));

// editor and terminal take input
await p.click('.fname[data-ws="pivot"]');
await p.click('#tiles .pane[data-kind=terminal] input');
await p.keyboard.type("git status");
await p.keyboard.press("Enter");
ok("terminal answers git status in the worktree", /M src\/api\/routes\.ts/.test(await text(p, "#tiles .pane[data-kind=terminal] pre")));
await shot(p, "18-pivot-end");
ok("no page errors on desktop", errors.length === 0, errors.join(" | "));

// ================================================================ guide page: every link and image answers, every deep link loads clean
{
  const g = await (await browser.newContext()).newPage();
  const res = await g.goto(ROOT);
  ok("guide page answers 200", res.status() === 200);
  const urls = await g.$$eval("a[href], img[src]", (n) => [...new Set(n.map((x) => x.href || x.src))]);
  const bad = [];
  for (const u of urls) { const r = await g.request.get(u); if (r.status() !== 200) bad.push(`${r.status()} ${u}`); }
  ok(`all ${urls.length} links and screenshots on the guide answer 200`, bad.length === 0, bad.join(" | "));
  const deep = [...new Set(urls.filter((u) => u.includes("/console/")))];
  const before = errors.length;
  for (const u of deep) { const d = await open(1440, 900, u.slice(BASE.length)); await d.close(); }
  ok(`all ${deep.length} deep links load without page errors`, errors.length === before, errors.slice(before).join(" | "));
}

// ================================================================ phone 390x844: nothing overflows
for (const [name, q] of [["home", ""], ["workspace", "?t=T-142&panes=session,diff,editor,terminal"], ["search", "?q=zod"]]) {
  const m = await open(390, 844, q);
  const w = await m.evaluate(() => [document.documentElement.scrollWidth, document.body.scrollWidth, Math.max(...[...document.querySelectorAll("body *")].map((n) => n.getBoundingClientRect().right))]);
  ok(`390px ${name}: no horizontal overflow`, w[0] <= 390 && w[1] <= 390, `scrollWidth ${w[0]}/${w[1]}, rightmost box ${Math.round(w[2])}`);
  await m.screenshot({ path: `${OUT}/phone-${name}.png` });
}
ok("no page errors on phone", errors.length === 0, errors.join(" | "));

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
