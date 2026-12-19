// Small H.264/VP9 color-pattern fixtures exercise decoding without requiring a transcoder on the test runner.
// The page, file route and Ticket folder are real; only the console's core is the shared fake.
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole } from "./page.ts";

const AT = 1_790_000_000_000;
const TICKET = ".conv[data-view='ticket:T1']";

for (const viewport of [DESKTOP, PHONE]) {
  test(`${viewport.width} wide: Report videos play and seek without autoplay; media errors stay in their own card`, async () => {
    const workingDir = await mkdtemp(join(tmpdir(), "pivot-report-video-"));
    const browser = await launchBrowser();
    await mkdir(join(workingDir, ".scratch"));
    await copyFile(new URL("./fixtures/report-clip.webm", import.meta.url), join(workingDir, ".scratch/clip.webm"));
    const mp4 = await readFile(new URL("./fixtures/report-clip.mp4", import.meta.url));
    await writeFile(join(workingDir, ".scratch/clip.mp4"), Buffer.concat([mp4, Buffer.alloc(4 * 1024 * 1024 - mp4.length)]));
    await writeFile(join(workingDir, "broken.mp4"), mp4.subarray(0, mp4.readUInt32BE(0)));
    await writeFile(join(workingDir, "large.mp4"), Buffer.alloc(4 * 1024 * 1024 + 1));
    await writeFile(join(workingDir, "clip.mov"), mp4);
    const server = await startConsole({
      tickets: [{ ticketId: "T1", title: "Video evidence", status: "working", updatedAt: AT, workingDir }],
      entries: { T1: [{ id: "start", at: AT - 1, kind: "user", text: "Show video evidence" }] },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
      try {
        const reads: string[] = [];
        page.on("request", (request) => { if (request.url().includes("/file?path=")) reads.push(request.url()); });
        const paths = [".scratch/clip.mp4", ".scratch/clip.webm", "broken.mp4", "large.mp4", "clip.mov", "missing.mp4"];
        server.push("T1", [{
          id: "videos", at: AT, kind: "report", text: "Report: video evidence.",
          report: { state: "ready", text: "Video evidence", ticketId: "T1", surface: { messages: [
            { version: "1.0", createSurface: { surfaceId: "report:T1:1", catalogId: "https://example.org/pivot/catalogs/report/v1" } },
            { version: "1.0", updateComponents: { surfaceId: "report:T1:1", components: [
              { id: "root", component: "Report", children: paths.map((_, index) => `video${index}`) },
              ...paths.map((_, index) => ({ id: `video${index}`, component: "Picture", picture: { "@path": `/clips/${index}` } })),
            ] } },
            { version: "1.0", updateDataModel: { surfaceId: "report:T1:1", path: "/", value: { clips: paths.map((path) => ({ type: "file", path, kind: "video" })) } } },
          ] } },
        }]);
        const cards = page.locator(`${TICKET} .file-picture-video`);
        for (let index = 0; index < 2; index++) {
          const selector = `${TICKET} video[aria-label="${paths[index]}"]`;
          const video = page.locator(selector);
          await video.waitFor();
          await page.waitForFunction((selector) => {
            const video = document.querySelector<HTMLVideoElement>(selector);
            return video !== null && video.readyState >= 1;
          }, selector);
          const initial = await video.evaluate((element: HTMLVideoElement) => ({
            paused: element.paused, time: element.currentTime, controls: element.controls, autoplay: element.autoplay,
            muted: element.muted, loop: element.loop, inline: element.playsInline, preload: element.preload,
          }));
          assert.deepEqual(initial, { paused: true, time: 0, controls: true, autoplay: false, muted: false, loop: false, inline: true, preload: "metadata" });
          assert.ok(await video.evaluate((element: HTMLVideoElement) => element.duration) >= 2.9);
          await video.evaluate((element: HTMLVideoElement) => element.play());
          await page.waitForFunction((selector) => {
            const video = document.querySelector<HTMLVideoElement>(selector);
            return video !== null && !video.paused && video.currentTime > 0;
          }, selector);
          await video.evaluate((element: HTMLVideoElement) => { element.pause(); element.currentTime = 1.5; });
          await page.waitForFunction((selector) => {
            const video = document.querySelector<HTMLVideoElement>(selector);
            return video !== null && !video.seeking && Math.abs(video.currentTime - 1.5) < 0.1;
          }, selector);
          assert.equal(await cards.nth(index).locator("button").count(), 0, "no unsupported full-window action");
          const size = await video.boundingBox();
          assert.ok(size !== null && size.width <= viewport.width, "the video fits a phone as well as a desktop");
        }
        for (const [index, message] of [[2, /동영상을 재생할 수 없습니다/], [3, /4194304 bytes/], [4, /unsupported video format/], [5, /no file missing\.mp4/]] as const) {
          const error = cards.nth(index).locator(".file-missing");
          await error.waitFor();
          assert.match(await error.textContent() ?? "", message);
          assert.equal(await error.getByRole("button").count(), 0, "a permanent file or playback error offers no retry");
        }
        assert.equal(await cards.locator("video").count(), 2, "broken media does not remove working siblings");
        assert.equal(reads.length, paths.length, "media events do not refetch base64 files");
        const dir = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
        if (dir !== undefined) {
          await mkdir(dir, { recursive: true });
          await cards.first().scrollIntoViewIfNeeded();
          await cards.first().locator("video").evaluate((element: HTMLVideoElement) => element.play());
          await page.screenshot({ path: join(dir, `report-video-${viewport.width}.png`), animations: "disabled" });
        }
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
      await browser.close();
      await rm(workingDir, { recursive: true, force: true });
    }
  });
}
