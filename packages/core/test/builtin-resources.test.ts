import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import type { Message } from "@earendil-works/pi-ai";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import { ticketIdOf } from "../src/ids.ts";
import { createBuiltinExecutor } from "../src/builtin-executor.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, observedTelemetry, say, scripted, type Scripted, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 60_000 };

function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-builtin-resources-"));
  return body(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("configured extensions come after the built-in one, and thinking and maxTurns reach the profile", () => {
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h", extensions: ["pivot.test.extra"], thinkingLevel: "high", maxTurns: 12 });
  const profile = executor.agentProfile?.({ ticketId: "t", brief: "b" } as never);
  assert.deepEqual(profile?.extensions, ["pivot.core.builtin-executor", "pivot.test.extra"]);
  assert.equal(profile?.thinkingLevel, "high");
  assert.equal(profile?.maxTurns, 12);
});

test("codemode on: a script's bash call sees the filtered environment, exactly like a direct bash call", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const main = mainThatAnswersInText();
    const script = [
      "const result = await tools.bash({ command: 'printf \\'%s|%s\\' \"$HOME\" \"${PIVOT_TEST_SECRET-unset}\"' });",
      "return result;",
    ].join("\n");
    const exec = scripted((last, index) => {
      if (index === 0) return call("codemode", { code: script });
      if (index === 1) return call("report", { state: "ready", text: "probed through codemode", evidence: last.text });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    process.env.PIVOT_TEST_SECRET = "must-not-leak";
    try {
      await withPivot({ main, exec, builtin, codingTools: [{ tool: "codemode" }, { tool: "read" }], env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
        await core.receive(consoleTrigger("m1", "probe the shell through a script"));
        await telemetry.waitEnded("pivot.ticket");
        await probe.mainIdle();
        const evidence = (await core.read({ kind: "ticket", ticketId }))?.outcome?.evidence ?? "";
        assert.ok(evidence.includes(`${builtin.agentHome}|unset`), `the script's shell saw ${JSON.stringify(evidence)}`);
        assert.ok(!evidence.includes("must-not-leak"), "no process secret reached the script's shell");
      });
    } finally {
      delete process.env.PIVOT_TEST_SECRET;
    }
  });
});

test("codemode off: the model's call to codemode is not a known tool", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const main = mainThatAnswersInText();
    const exec = scripted((last, index) => {
      if (index === 0) return call("codemode", { code: "return 1;" });
      if (index === 1) return call("report", { state: "ready", text: "continued", evidence: last.text });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    // No codemode entry: the tool is absent, so the model's call is not a known tool.
    await withPivot({ main, exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "try an undeclared tool"));
      await telemetry.waitEnded("pivot.ticket");
      await probe.mainIdle();
      const evidence = (await core.read({ kind: "ticket", ticketId }))?.outcome?.evidence ?? "";
      assert.match(evidence, /not available|unknown tool/i, `the harness refused the undeclared tool: ${JSON.stringify(evidence)}`);
    });
  });
});


// A PNG big enough that the read tool must hand it to the image processor: 2100 px is over Durable's 2000 px limit.
function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function largePng(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const row = Buffer.alloc(1 + width * 4);
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 4] = x % 256;
    row[1 + x * 4 + 1] = 128;
    row[1 + x * 4 + 2] = 255 - (x % 256);
    row[1 + x * 4 + 3] = 255;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// The model as the harness sees it: every request's messages, so a tool result's image content can be inspected.
function recording(route: (index: number, last: { readonly role: string; readonly text: string }) => ReturnType<typeof say>) {
  const requests: Message[][] = [];
  const factory: Scripted["factory"] = async (context) => {
    requests.push(context.messages);
    const last = context.messages.findLast((message) => (message.role as string) !== "system");
    const content = last?.content as string | { type: string; text?: string }[] | undefined;
    const text = typeof content === "string" ? content : (content ?? []).flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
    return route(requests.length - 1, { role: last?.role ?? "none", text });
  };
  return { script: { calls: [], conversations: [], factory, whenCalls: async () => {} } as Scripted, requests };
}

// The processor `read` uses is the one the host hands every entry (`executors.builtin.images`): a fake one here, so the
// test proves the hand-over and the result, not how fast Photon is on a loaded machine (#298).
test("read hands a large image to the host's processor, and the result carries what it returned", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const png = join(dir, "screenshot.png");
    const bytes = largePng(2100, 2100);
    writeFileSync(png, bytes);
    const calls: { readonly size: number; readonly mimeType: string }[] = [];
    const prepared = { data: Buffer.from("small").toString("base64"), mimeType: "image/jpeg", resized: { from: { width: 2100, height: 2100 }, to: { width: 1000, height: 1000 } }, convertedFrom: "image/png" };
    const images = {
      async prepare(input: Uint8Array, mimeType: string) {
        calls.push({ size: input.byteLength, mimeType });
        return prepared;
      },
    };
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const { script: exec, requests } = recording((index, last) => {
      if (index === 0) return call("read", { path: png });
      if (index === 1) return call("report", { state: "ready", text: "read the image", evidence: last.text || "(image)" });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    await withPivot({ main: mainThatAnswersInText(), exec, builtin, images, codingTools: [{ tool: "codemode" }, { tool: "read" }], env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "read the screenshot"));
      await telemetry.waitEnded("pivot.ticket");
      await probe.mainIdle();
      assert.deepEqual(calls, [{ size: bytes.byteLength, mimeType: "image/png" }], "read handed the file to the host's processor once");
      const toolResult = requests[1]?.findLast((message) => (message.role as string) === "toolResult");
      const parts = (toolResult?.content ?? []) as { type: string; text?: string; data?: string; mimeType?: string }[];
      assert.deepEqual(
        parts.filter((part) => part.type === "image").map((part) => ({ data: part.data, mimeType: part.mimeType })),
        [{ data: prepared.data, mimeType: "image/jpeg" }],
      );
      const text = parts.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join(" ");
      assert.doesNotMatch(text, /too large|over the limit|unsupported/i, `no error text: ${text}`);
    });
  });
});

// Photon itself, on the same 2100x2100 PNG: under the default limits it comes back as one image within them. Measured on
// a 10-core host (#298): 1-3 s at load 11-14, 13-35 s at load 20-35, 41 s at load 44, so the budget is two minutes, not
// the Ticket's 10 s.
test("Photon fits the large PNG within the default limits", { timeout: 120_000 }, async () => {
  const images = await createNodePhotonImages();
  const result = await images.prepare(new Uint8Array(largePng(2100, 2100)), "image/png", DEFAULT_IMAGE_LIMITS);
  assert.ok(result !== undefined, "Photon prepared it");
  assert.deepEqual(result.resized?.from, { width: 2100, height: 2100 });
  assert.ok(result.resized !== undefined && result.resized.to.width <= DEFAULT_IMAGE_LIMITS.maxWidth && result.resized.to.height <= DEFAULT_IMAGE_LIMITS.maxHeight);
  assert.ok(result.data.length <= DEFAULT_IMAGE_LIMITS.maxBytes);
});
