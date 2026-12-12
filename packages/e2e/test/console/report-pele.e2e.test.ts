// Pele source reaches the built console through the real host. Only the core's entry feed is the console fixture.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, PHONE, launchBrowser, openConsole, startConsole } from "./page.ts";

let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
const AT = 1_790_000_000_000;
const card = '.report-picture[data-picture="pele"]';
const hostile = `---
config:
  themeVariables:
    primaryColor: "url(https://example.invalid/paint)"
---
flowchart LR
  A["<img src=x onerror=alert(1)><script>window.__diagramInjected=1</script>API"] -->|query| B[DB]
  click A "javascript:window.__diagramInjected=1"
  click B "https://example.invalid/click"`;

for (const viewport of [DESKTOP, PHONE]) {
  test(`${viewport.width} wide: Pele source has text, errors, live themes and no executable content`, async () => {
    const sources = [hostile, "this is not a diagram", "sequenceDiagram\nAlice->>Bob: request\nBob-->>Alice: result", "classDiagram\nClient --> Server", "sankey-beta\nA,B,10\nB,C,8"];
    const server = await startConsole({ tickets: [{ ticketId: "T1", title: "Pele source", status: "working", updatedAt: AT }], entries: { T1: [{ id: "start", at: AT - 1, kind: "user", text: "Draw diagrams" }] } });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport, { colorScheme: "light" });
      try {
        const requests: string[] = [];
        page.on("request", (request) => { if (request.url().includes("example.invalid")) requests.push(request.url()); });
        const dialogs: string[] = [];
        page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
        assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").some((entry) => new URL(entry.name).pathname === "/diagram.js")), false, "the renderer is not downloaded before a diagram is shown");
        server.push("T1", sources.map((source, index) => ({ id: `p${index}`, at: AT + index, kind: "report", text: "Diagram", report: { state: "ready", text: `Diagram ${index}`, ticketId: "T1", picture: { type: "pele", source } } })));
        const first = page.locator(card).nth(0);
        await first.locator("svg.pele").waitFor();
        assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").filter((entry) => new URL(entry.name).pathname === "/diagram.js").length), 1, "the renderer loads on demand, once for every diagram kind");
        await page.locator(card).nth(1).locator(".diagram-note").waitFor();
        await page.locator(card).nth(2).locator("svg.pele-sequence").waitFor();
        await page.locator(card).nth(3).locator("svg.pele-class").waitFor();
        const sankey = page.locator(card).nth(4).locator("svg.pele-sankey");
        await sankey.waitFor();
        assert.ok(await sankey.locator('[fill^="url(#"]').count() > 0, "local gradient references with colour fallbacks survive sanitization");
        assert.match(await first.textContent() ?? "", /API/);
        assert.match(await page.locator(card).nth(1).textContent() ?? "", /this is not a diagram/);
        const unsafe = await first.locator("svg.pele").evaluate((svg) => ({
          injected: (window as unknown as { __diagramInjected?: number }).__diagramInjected ?? 0,
          tags: svg.querySelectorAll("script, foreignObject, image, a, use, animate, set").length,
          attributes: [...svg.querySelectorAll("*")].flatMap((node) => [...node.attributes].filter((attribute) => /^on|href/i.test(attribute.name)).map((attribute) => attribute.name)),
        }));
        assert.deepEqual(unsafe, { injected: 0, tags: 0, attributes: [] });
        assert.deepEqual(requests, []);
        assert.deepEqual(dialogs, []);
        const toggle = first.locator(".picture-toggle");
        assert.equal(await toggle.getAttribute("aria-label"), "원문 보기", "the source toggle is the icon button, named once");
        assert.equal(await toggle.textContent(), "", "the source toggle draws an icon, not the `</>` characters");
        assert.deepEqual(
          await toggle.evaluate((button) => {
            const icon = button.querySelector("svg.icon");
            const box = icon?.getBoundingClientRect();
            return { icons: button.querySelectorAll("svg.icon").length, width: Math.round(box?.width ?? 0), height: Math.round(box?.height ?? 0) };
          }),
          { icons: 1, width: 14, height: 14 },
          "one icon from the console's own set, the size of the zoom control's",
        );
        assert.equal(await toggle.getAttribute("aria-pressed"), "false");
        await toggle.click();
        assert.equal(await toggle.getAttribute("aria-pressed"), "true");
        assert.equal(await first.locator("pre").textContent(), hostile);
        assert.equal(await first.locator("svg.pele").count(), 0);
        await toggle.click();
        assert.equal(await toggle.getAttribute("aria-pressed"), "false");
        // Going back to the picture paints the diagram the card already holds, never the source again: a reader who sees
        // the source come back reads the toggle as not working.
        assert.deepEqual(
          await first.evaluate((card) => ({ svg: card.querySelectorAll("svg.pele").length, lines: card.querySelectorAll("pre.picture-lines").length })),
          { svg: 1, lines: 0 },
          "the same click that unpressed the toggle drew the diagram",
        );
        await first.locator("svg.pele").waitFor();
        // Two buttons, one row, one shape, both visible without a hover: the source toggle and the card's zoom control.
        // The colours read after the card's 120 ms transition settles, so the comparison is of the two buttons and not of
        // one of them mid-fade.
        const controlsOf = (card: Element) => {
          const shape = (element: Element) => {
            const style = getComputedStyle(element);
            const box = element.getBoundingClientRect();
            return { width: Math.round(box.width), height: Math.round(box.height), radius: style.borderRadius, border: style.borderColor, background: style.backgroundColor, color: style.color, top: Math.round(box.top), left: Math.round(box.left), opacity: style.opacity };
          };
          return { toggle: shape(card.querySelector(".picture-toggle")!), zoom: shape(card.querySelector(".diagram-open")!) };
        };
        // Away from the card, so neither button is in its hover colour while the two are compared.
        await page.mouse.move(2, 2);
        const measured = await (async () => {
          for (let attempt = 0; attempt < 20; attempt++) {
            const read = await first.evaluate(controlsOf);
            await page.waitForTimeout(60);
            const again = await first.evaluate(controlsOf);
            if (JSON.stringify(read) === JSON.stringify(again)) return again;
          }
          throw new Error("the card's two controls never settled");
        })();
        const { top: toggleTop, left: toggleLeft, ...toggleShape } = measured.toggle;
        const { top: zoomTop, left: zoomLeft, ...zoomShape } = measured.zoom;
        assert.deepEqual(zoomShape, { ...toggleShape, opacity: "1" }, "the zoom control has the source toggle's own UI and is always visible");
        assert.equal(zoomTop, toggleTop, "both controls sit on one row");
        assert.ok(zoomLeft > toggleLeft, "the zoom control follows the source toggle");
        const background = () => first.locator("svg.pele").evaluate((svg) => getComputedStyle(svg).getPropertyValue("--pele-bg").trim());
        const light = await background();
        await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
        assert.notEqual(await background(), light, "an already-rendered SVG follows an in-page theme change");
        await first.locator(".diagramwrap").click();
        await page.locator(".diagram-zoom-art svg").waitFor();
        const large = await page.locator(".diagram-zoom-art svg").evaluate((svg) => getComputedStyle(svg).getPropertyValue("--pele-bg").trim());
        assert.equal(large, await background(), "the expanded portal uses the same theme");
        await page.keyboard.press("Escape");
        await page.locator(".diagram-zoom").waitFor({ state: "detached" });
      } finally { await context.close(); }
    } finally { await server.close(); }
  });
}
