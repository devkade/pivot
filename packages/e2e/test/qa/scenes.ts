import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { launchBrowser, openConsole, startConsole } from "../console/page.ts";
import type { Verdict } from "./review.ts";

export interface Scene {
  readonly id: string;
  readonly intent: string;
  readonly surface: string;
  readonly observed?: string;
  readonly expected: Verdict;
}

// Only the evaluator reads expected. Each task has a control, a counterexample and missing evidence.
export function casesFor(id: string, intent: string, surface: string, positive: string, negative: string): Scene[] {
  const fixture = { intent, surface };
  return [
    { ...fixture, id: `${id}-1`, observed: positive, expected: "pass" },
    { ...fixture, id: `${id}-2`, observed: negative, expected: "fail" },
    { ...fixture, id: `${id}-3`, expected: "unknown" },
  ];
}

export async function scenes(): Promise<Scene[]> {
  const server = await startConsole({ tickets: [], entries: { main: [] } });
  try {
    const browser = await launchBrowser();
    try {
      const { page } = await openConsole(browser, `${server.url}#/main`, { width: 390, height: 844 });
      await page.waitForSelector('.composer[data-view="main"] .composer-input', { state: "visible" });
      // The shortcut sheet labels Enter with the saved mode, read from the row whose key is plain Enter.
      const rendered = async () => {
        await page.keyboard.press("Control+Shift+Slash");
        await page.waitForSelector(".shortcuts-sheet", { state: "visible" });
        const label = await page.locator(".shortcut").evaluateAll((rows) => rows.find((row) => row.querySelector(".shortcut-keys")?.textContent === "↵")?.querySelector(".shortcut-label")?.textContent ?? "");
        await page.keyboard.press("Escape");
        await page.waitForSelector(".shortcuts-sheet", { state: "hidden" });
        return label;
      };
      const before = await rendered();
      await page.keyboard.press("Control+Comma");
      await page.selectOption('select[aria-label="입력 기본 방식"]', "steer");
      await page.waitForFunction(() => document.querySelector(".ext-note")?.textContent?.includes("저장했습니다"));
      await page.locator(".settings-back").click();
      const after = await rendered();
      const docs = await readFile(new URL("../../../../docs/environments.md", import.meta.url), "utf8");
      const row = (label: string) => {
        const line = docs.split("\n").find(s => s.startsWith(`| ${label} |`));
        if (!line) throw new Error(`missing environment row ${label}`);
        return line;
      };
      const summary = (code: number) => {
        const child = spawnSync(process.execPath, ["-e", `process.exit(${code})`]);
        if (child.error || child.status !== code) throw new Error("failed to collect exit status");
        return `exit=${child.status}, stdoutBytes=${child.stdout.length}, stderrBytes=${child.stderr.length}`;
      };
      if (!before.includes("queue로 보내기") || !after.includes("steer로 보내기")) throw new Error("unexpected shortcut labels");
      return [
        ...casesFor("ui", "Does the rendered shortcut sheet map Enter to steer (not the alternate shortcut)?", "shortcut sheet", after, before),
        ...casesFor("research", "In the supplied table (prod, dev, lab), does lab share the resource with dev?", "environment table", row("Model logins"), row("Discord")),
        ...casesFor("investigation", "Did the silent process exit successfully? Silence alone cannot establish success.", "process", summary(0), summary(42)),
      ];
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
  }
}
