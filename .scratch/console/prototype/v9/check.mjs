// Drives prototype v9 in Chromium: scenes, clicks, the Main resize drag, collapse, visibility levels, the phone sheet,
// and every link on the index page. Run against the served prototype:
//   PLAYWRIGHT_DIR=<a node_modules holding playwright> node check.mjs [url of v9/] [screens dir]
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(`${process.env.PLAYWRIGHT_DIR ?? process.cwd()}/`);
const { chromium } = require("playwright");
const ROOT = process.argv[2] ?? "http://100.79.254.2:8765/v9/";
const BASE = `${ROOT}console/`;
const OUT = process.argv[3] ?? fileURLToPath(new URL("./screens", import.meta.url));
const results = [];
const ok = (name, cond, info = "") => { results.push([cond ? "PASS" : "FAIL", name, info]); console.log(cond ? "PASS" : "FAIL", name, info); };
const browser = await chromium.launch();
const errors = [];

async function page(w, h, q) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: w < 720 });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`${q}: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error") errors.push(`${q}: ${m.text()}`); });
  await p.goto(BASE + q);
  await p.waitForTimeout(400);
  return p;
}
const shot = (p, name) => p.screenshot({ path: `${OUT}/${name}.png` });
const width = (p, sel) => p.$eval(sel, (n) => Math.round(n.getBoundingClientRect().width));
const cls = (p) => p.evaluate(() => document.body.className);

// ---------------- desktop
{
  const p = await page(1440, 900, "?at=8&pause=1");
  await p.evaluate(() => localStorage.clear());
  await p.reload(); await p.waitForTimeout(400);
  const cards = await p.$$eval("#needsv .blk", (n) => n.map((x) => x.className));
  ok("needs view shows 3 cards, review first", cards.length === 3 && /blk-review/.test(cards[0]) && /blk-ask/.test(cards[1]) && /blk-fail/.test(cards[2]), cards.join(" | "));
  const rows = await p.$$eval(".s-needs .irow", (n) => n.map((x) => x.textContent));
  ok("inbox Needs you rows in priority order", rows.length === 3 && /Review/.test(rows[0]) && /Input/.test(rows[1]) && /Failed/.test(rows[2]), rows.join(" | "));
  ok("health line shows node trouble only", /disk 97% full/.test(await p.textContent(".health")) && !/central[^n]*disk/.test(await p.textContent(".health")), await p.textContent(".health"));
  ok("no toasts element", (await p.$("#toasts")) === null);
  ok("no shortcut footer", (await p.$("#foot")) === null);
  ok("working folded by default", (await p.$$(".s-working .irow")).length === 0);
  ok("Main default width 440", (await width(p, "#side")) === 440, String(await width(p, "#side")));
  await shot(p, "desk-01-needs-0908");

  // resize: drag the border 200px left
  const g = await p.$("#grip"); const b = await g.boundingBox();
  await p.mouse.move(b.x + 0.5, 400); await p.mouse.down(); await p.mouse.move(b.x - 100, 400, { steps: 5 });
  await shot(p, "desk-02-dragging");
  await p.mouse.move(b.x - 200, 400, { steps: 5 }); await p.mouse.up(); await p.waitForTimeout(100);
  const w2 = await width(p, "#side");
  ok("drag widens Main up to the board minimum", w2 === Math.min(640, 1440 - 264 - 640), `width ${w2}, max ${1440 - 264 - 640}`);
  ok("center keeps 640px", (await width(p, "#center")) >= 639, String(await width(p, "#center")));
  ok("width saved per board", (await p.evaluate(() => localStorage.getItem("pivot.v9.main.needs"))).includes(String(w2)));
  await shot(p, "desk-03-main-wide");
  // double-click resets
  const b2 = await (await p.$("#grip")).boundingBox();
  await p.mouse.dblclick(b2.x + 0.5, 300); await p.waitForTimeout(100);
  ok("double-click resets to 440", (await width(p, "#side")) === 440, String(await width(p, "#side")));
  // drag right past the minimum collapses to the strip
  const b3 = await (await p.$("#grip")).boundingBox();
  await p.mouse.move(b3.x + 0.5, 400); await p.mouse.down(); await p.mouse.move(b3.x + 110, 400, { steps: 4 });
  ok("drag stops at the 360 minimum", (await width(p, "#side")) === 360, String(await width(p, "#side")));
  await p.mouse.move(b3.x + 300, 400, { steps: 6 });
  ok("past 60% of the minimum, release-to-collapse shows", /will-collapse/.test(await cls(p)));
  await shot(p, "desk-04-release-to-collapse");
  await p.mouse.up(); await p.waitForTimeout(100);
  ok("released: Main collapsed to a strip", /main-collapsed/.test(await cls(p)) && await p.isVisible("#mainstrip"));
  ok("strip shows the needs count 3", (await p.textContent("#mainstrip")).includes("3"), await p.textContent("#mainstrip"));
  await shot(p, "desk-05-main-collapsed");
  await p.click("#mainstrip"); await p.waitForTimeout(100);
  ok("strip click expands Main at its saved width", !/main-collapsed/.test(await cls(p)) && (await width(p, "#side")) === 440);
  // keyboard toggle
  await p.keyboard.press("`"); await p.keyboard.press("m"); await p.waitForTimeout(80);
  ok("` m collapses", /main-collapsed/.test(await cls(p)));
  await p.keyboard.press("`"); await p.keyboard.press("m"); await p.waitForTimeout(80);
  ok("` m expands", !/main-collapsed/.test(await cls(p)));

  // Main: the self-answer is one line, opened on click
  const selfs = await p.$$(".selfl");
  ok("Main shows Main's answers for you as one line each", selfs.length >= 2, String(selfs.length));
  await p.click(".selfl .tl-h"); await p.waitForTimeout(80);
  ok("one click opens the evidence", (await p.$$(".selfl.open .qa")).length === 1);
  ok("no model names in Main", !/claude|opus|sonnet/.test(await p.textContent("#side .mbody")));
  ok("attention lines above Main composer", (await p.$$(".attn .attn-l")).length === 3);
  await shot(p, "desk-06-main-self-answer-open");

  // T-102: question drawer above the Executor composer
  await p.click(".s-needs .irow:has-text('T-102') .ir-b"); await p.waitForTimeout(200);
  ok("T-102 opens on its session with the question drawer", await p.isVisible(".pane-session .qdrawer"));
  ok("the transcript holds one line at the question's place", (await p.$$(".pane-session .dln.dl-ask.open")).length === 1);
  ok("the composer placeholder says typing answers", (await p.getAttribute(".pane-session textarea", "placeholder")).includes("answer"));
  ok("per-board width: the ticket board starts at the default", (await width(p, "#side")) === 440);
  await shot(p, "desk-07-t102-question-drawer");
  await p.click(".pane-session .qd-o:nth-child(2)"); await p.waitForTimeout(150);
  ok("answering closes it everywhere", (await p.$$(".s-needs .irow")).length === 2 && !(await p.$(".pane-session .qdrawer")));
  ok("settled decision is one line with undo", (await p.$$(".pane-session .dln.settled")).length === 1);
  await shot(p, "desk-08-t102-answered");

  // T-110: failure line with retry/drop, error line open
  await p.click(".s-needs .irow:has-text('T-110') .ir-b"); await p.waitForTimeout(200);
  ok("T-110 shows its failed step open outside the fold", await p.isVisible(".pane-session .conv > .tl-error .tl-out"));
  ok("T-110 failure line has Retry and Drop", (await p.$$(".pane-session .dln.dl-fail.open .dlb")).length === 2);
  await shot(p, "desk-09-t110-failed");
  for (const [lvl, name] of [["zen", "Zen"], ["none", "Hide all"], ["failed", "Hide successful"]]) {
    await p.click("#side .vmenu summary"); await p.click(`.vm-i[data-vis=${lvl}]`); await p.waitForTimeout(100);
    ok(`level ${name}: the failed step and the failure line stay`, await p.isVisible(".pane-session .conv > .tl-error") && await p.isVisible(".pane-session .dln.dl-fail.open"));
  }
  await p.click("#side .vmenu summary"); await p.click(".vm-i[data-vis=all]"); await p.waitForTimeout(100);
  await p.click(".pane-session .dl-fail .dlb.pri"); await p.waitForTimeout(150);
  ok("retry clears the host trouble", !/disk/.test(await p.textContent(".health")), await p.textContent(".health"));

  // T-101: review opens on its criteria; the session's turns fold
  await p.click(".s-needs .irow:has-text('T-101') .ir-b"); await p.waitForTimeout(200);
  ok("T-101 opens on the Review tab", await p.isVisible(".pane-review"));
  await shot(p, "desk-10-t101-review");
  await p.click(".tvtab:has-text('Session')"); await p.waitForTimeout(150);
  const worked = await p.$$eval(".pane-session .wk-t", (n) => n.map((x) => x.textContent));
  ok("T-101 session: one Worked-for line per turn", worked.length >= 1 && worked.every((t) => /^Worked for \d/.test(t)), worked.join(" | "));
  ok("review as one line with its answers under the work", (await p.$$(".pane-session .dln.dl-review.open .dlb")).length === 2);
  ok("no model names in the session", !/claude|sonnet/.test(await p.textContent(".pane-session .pb")));
  await shot(p, "desk-11-t101-session-folded");
  await p.click(".pane-session .wk-h"); await p.waitForTimeout(100);
  const lines = await p.$$eval(".pane-session .fold-b > .tl .tl-t", (n) => n.map((x) => x.textContent));
  ok("open fold: thought line and count sentences", lines.includes("Thought") && lines.some((t) => /^Read 2 files/.test(t)), lines.join(" | "));
  await p.click(".pane-session .fold-b .grp .tl-h"); await p.waitForTimeout(80);
  await shot(p, "desk-12-t101-fold-open-all");
  for (const [lvl, check] of [["failed", (l) => !l.some((t) => /^Read/.test(t))], ["none", (l) => l.includes("Thought") && !l.some((t) => /Read|Ran|Edited/.test(t))]]) {
    await p.click("#side .vmenu summary"); await p.click(`.vm-i[data-vis=${lvl}]`); await p.waitForTimeout(100);
    const l = await p.$$eval(".pane-session .fold-b .tl-t", (n) => n.map((x) => x.textContent));
    ok(`level ${lvl}: fold content`, check(l), l.join(" | "));
    await shot(p, `desk-13-level-${lvl}`);
  }
  await p.click("#side .vmenu summary"); await p.click(".vm-i[data-vis=zen]"); await p.waitForTimeout(100);
  ok("level zen: no Worked-for lines, the review line stays", (await p.$$(".pane-session .wk-h")).length === 0 && (await p.$$(".pane-session .dln.dl-review.open")).length === 1);
  ok("level zen: Main keeps what needs you above its composer, and the settled T-102 line", (await p.$$("#side .attn .attn-l")).length >= 1 && (await p.$$("#side .nl")).length >= 1);
  await shot(p, "desk-14-level-zen");
  await p.click("#side .vmenu summary"); await p.click(".vm-i[data-vis=all]"); await p.waitForTimeout(100);

  // Working folded group, then opened: one line per running Ticket
  await p.click(".s-working .is-h"); await p.waitForTimeout(100);
  const wr = await p.$$eval(".s-working .irow", (n) => n.map((x) => x.textContent));
  ok("Working opens to one-line cards (state, step, elapsed)", wr.length >= 1 && wr.every((t) => /\d+m$|\d\d:\d\d$/.test(t.trim())), wr.join(" | "));
  await shot(p, "desk-15-working-open");
  // maximize Main
  await p.click("#side .mbtn:has-text('⤢')"); await p.waitForTimeout(100);
  ok("maximize: Main fills, board hidden", /main-max/.test(await cls(p)) && !(await p.isVisible("#center")));
  const colw = await p.$eval("#side .conv", (n) => Math.round(n.getBoundingClientRect().width));
  ok("maximized: the conversation keeps 46rem", colw <= 736, String(colw));
  await shot(p, "desk-16-main-max");
  await p.keyboard.press("Escape"); await p.waitForTimeout(80);
  // ⌘K holds the shortcuts
  await p.keyboard.press("Meta+k"); await p.waitForTimeout(80);
  await p.fill("#pal-q", "main"); await p.waitForTimeout(80);
  const pal = await p.$$eval(".pal-i", (n) => n.map((x) => x.textContent));
  ok("⌘K lists Main commands with their keys", pal.some((t) => /show or hide Main` m/.test(t)), pal.slice(0, 5).join(" | "));
  await shot(p, "desk-17-palette");
  await p.keyboard.press("Escape");
  // per-board width memory
  await p.evaluate(() => { localStorage.setItem("pivot.v9.main.needs", JSON.stringify({ w: 500 })); });
  await p.click("#tvbar .tv-back"); await p.waitForTimeout(100);
  ok("back on Needs you: its saved width returns", (await width(p, "#side")) === 500, String(await width(p, "#side")));
  await p.evaluate(() => localStorage.clear());
  await p.close();
}
// a running Ticket and what came back done
{
  const p = await page(1440, 900, "?at=7&pause=1&tv=T-108&item=session/T-108");
  const wk = await p.textContent(".pane-session .worked.live .wk-t");
  ok("running turn: one Working-for line and the current step", /^Working for \d/.test(wk) && (await p.isVisible(".pane-session .wk-now")), `${wk} · ${await p.textContent(".pane-session .wk-now")}`);
  ok("running turn: only the working dot pulses in the inbox", (await p.$$eval(".st-ic", (n) => n.filter((x) => getComputedStyle(x).animationName === "pulse").map((x) => x.className))).every((c) => /st-running/.test(c)));
  await shot(p, "desk-19-t108-working");
  await p.goto(BASE + "?at=12&pause=1"); await p.waitForTimeout(300);
  const done = await p.$$eval(".s-done .irow", (n) => n.map((x) => x.textContent));
  ok("done comes back to the inbox, unread", done.some((t) => /T-105.*Done/.test(t)), done.join(" | "));
  await shot(p, "desk-20-done-unread");
  await p.hover(".s-done .irow"); await p.click(".s-done .ir-settle");  await p.waitForTimeout(80);
  ok("settle moves it to Settled", (await p.textContent(".s-settled .is-n")) === "1");
  await p.close();
}
// narrow desktop: Main cannot sit beside a 640px board, so it starts collapsed and opens over the board
{
  const p = await page(1000, 800, "?at=8&pause=1");
  ok("1000px: Main starts collapsed", /main-collapsed/.test(await cls(p)));
  await p.click("#mainstrip"); await p.waitForTimeout(100);
  ok("1000px: Main opens over the board", /main-over/.test(await cls(p)));
  await shot(p, "desk-18-1000px-main-over");
  await p.close();
}
// ---------------- phone
{
  const p = await page(390, 844, "?at=8&pause=1");
  ok("phone: mobile layout", /mobile/.test(await cls(p)));
  ok("phone: decisions as cards on top", (await p.$$(".s-needs .blk")).length === 3);
  ok("phone: Main is a 56px sheet", (await p.$eval("#side", (n) => Math.round(n.getBoundingClientRect().height))) === 56);
  await shot(p, "phone-01-inbox-0908");
  // drag the sheet up
  const box = await (await p.$("#side .mh")).boundingBox();
  await p.mouse.move(box.x + 200, box.y + 20); await p.mouse.down(); await p.mouse.move(box.x + 200, box.y - 300, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(150);
  ok("phone: dragging the sheet up opens it", /sheet-open/.test(await cls(p)), String(await p.$eval("#side", (n) => n.getBoundingClientRect().height)));
  await shot(p, "phone-02-main-sheet-open");
  const box2 = await (await p.$("#side .mh")).boundingBox();
  await p.mouse.move(box2.x + 200, box2.y + 20); await p.mouse.down(); await p.mouse.move(box2.x + 200, box2.y + 600, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(150);
  ok("phone: dragging it down returns to the peek", !/sheet-open/.test(await cls(p)));
  await p.click(".health"); await p.waitForTimeout(100);
  ok("phone: hosts line opens the Dashboard", await p.isVisible("#dash .dtable"));
  await shot(p, "phone-03-dashboard");
  await p.click("#dash .tv-back"); await p.waitForTimeout(100);
  await p.click(".s-needs .blk-ask .plink:has-text('Open T-102')"); await p.waitForTimeout(200);
  ok("phone: T-102 full screen with the drawer", await p.isVisible(".pane-session .qdrawer"));
  await shot(p, "phone-04-t102-drawer");
  await p.click("#tvbar .tv-back"); await p.waitForTimeout(100);
  await p.click(".s-needs .blk-fail .plink:has-text('Open T-110')"); await p.waitForTimeout(200);
  await shot(p, "phone-05-t110-failed");
  await p.click("#side .mh .mbtn"); await p.waitForTimeout(100);
  ok("phone: the ▴ button opens the sheet", /sheet-open/.test(await cls(p)));
  await shot(p, "phone-06-sheet-over-ticket");
  await p.click("#side .vmenu summary"); await p.waitForTimeout(80);
  ok("phone: the view menu opens inside the screen", await p.isVisible(".vm-i[data-vis=zen]") && (await p.$eval(".vm-l", (n) => { const r = n.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })));
  await shot(p, "phone-07-view-menu");
  await p.click(".vm-i[data-vis=zen]"); await p.waitForTimeout(80);
  ok("phone: Zen applies", (await p.textContent("#side .vmenu summary")).includes("Zen"));
  await p.close();
}
// ---------------- every link on the index page answers, and every console link draws without an error
{
  const p = await page(1440, 900, "?pause=1");
  await p.goto(ROOT); await p.waitForTimeout(200);
  const hrefs = [...new Set(await p.$$eval("a[href]", (n) => n.map((a) => a.href)))];
  const bad = [];
  for (const href of hrefs) { const r = await fetch(href); if (r.status !== 200) bad.push(`${r.status} ${href}`); }
  ok(`index: all ${hrefs.length} links answer 200`, hrefs.length > 20 && !bad.length, bad.join(" | "));
  const before = errors.length;
  let drawn = 0;
  for (const href of hrefs.filter((x) => x.includes("/console/"))) {
    await p.goto(href); await p.waitForTimeout(250);
    if (await p.$("#side .mbody .conv")) drawn++;
    const tv = new URL(href).searchParams.get("tv");
    if (tv && !(await p.isVisible("#tv .pane"))) bad.push(`no pane ${href}`);
  }
  ok("index: every console link draws Main and its Ticket's pane, without page errors", errors.length === before && !bad.length && drawn > 10, `${drawn} drawn · ${bad.join(" | ")}`);
  await p.goto(`${BASE}?at=8&pause=1&vis=zen`); await p.waitForTimeout(150);
  ok("a link's vis= does not change the saved level", (await p.evaluate(() => localStorage.getItem("pivot.v9.visibility"))) !== "zen");
  await p.close();
}
await browser.close();
ok("no page errors", errors.length === 0, errors.join(" || "));

console.log(`${results.filter((r) => r[0] === "PASS").length}/${results.length} passed`);
