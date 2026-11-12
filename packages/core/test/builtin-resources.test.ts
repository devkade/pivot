import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import type { Message } from "@earendil-works/pi-ai";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { ticketIdOf } from "../src/ids.ts";
import {
  builtinExecutorExtensions,
  CODEMODE_MEMORY_LIMIT_BYTES,
  createBuiltinExecutor,
  SKILLS_SECTION_KEY,
} from "../src/builtin-executor.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, observedTelemetry, say, scripted, type Scripted, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 60_000 };

function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-builtin-resources-"));
  return body(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

const toolNames = (extension: { readonly tools?: readonly { readonly name: string }[] }): string[] => (extension.tools ?? []).map((tool) => tool.name);

test("with codemode off, the built-in Executor's own bundle holds the tools no entry owns, and agent entries come first", () => {
  const extensions = builtinExecutorExtensions({ workRoot: "/w", agentHome: "/h" });
  assert.equal(extensions.length, 1, "only its own extension is installed");
  assert.deepEqual(toolNames(extensions[0]!), ["read", "write", "edit"], "bash is @pivot/tool-bash's, not the core's");
  const profile = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" }).agentProfile?.({ ticketId: "t", brief: "b" } as never);
  assert.deepEqual(profile?.extensions, ["pivot.core.builtin-executor"], "with no agent entry the profile names only its own extension");
  const withEntry = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h", agentExtensions: ["pivot.tool.bash"] }).agentProfile?.({ ticketId: "t", brief: "b" } as never);
  assert.deepEqual(withEntry?.extensions, ["pivot.tool.bash", "pivot.core.builtin-executor"], "an entry's tools keep the order they are declared in");
});

test("the codemode section's inline budget reaches the extension: 0 lists no declarations, 3000 lists them all", async () => {
  const sectionText = async (extension: { readonly sections?: readonly { readonly key: string; render: (input: never, context: never) => unknown }[] }, callable: unknown): Promise<string> => {
    const section = (extension.sections ?? []).find((candidate) => candidate.key === "codemode")!;
    return String(await section.render({ agent: { callable } } as never, {} as never));
  };
  const own = builtinExecutorExtensions({ workRoot: "/w", agentHome: "/h" })[0]!;
  const cheap = builtinExecutorExtensions({ workRoot: "/w", agentHome: "/h", codemode: true, codemodeInlineBudget: 0 })[1]!;
  const full = builtinExecutorExtensions({ workRoot: "/w", agentHome: "/h", codemode: true, codemodeInlineBudget: 3000 })[1]!;
  const cheapText = await sectionText(cheap, own.tools);
  const fullText = await sectionText(full, own.tools);
  assert.ok(cheapText.length < 200, `budget 0 keeps the section to the lead line: ${cheapText.length} chars`);
  assert.ok(fullText.length > 2_000, `budget 3000 lists every tool: ${fullText.length} chars`);
  assert.match(cheapText, /searchTools/);
});

test("with codemode on, a second extension carries the codemode tool and the profile selects it", () => {
  const extensions = builtinExecutorExtensions({ workRoot: "/w", agentHome: "/h", codemode: true });
  assert.equal(extensions.length, 2);
  assert.ok(toolNames(extensions[1]!).includes("codemode"), `the second extension's tools are ${toolNames(extensions[1]!).join(", ")}`);
  assert.ok(CODEMODE_MEMORY_LIMIT_BYTES > 0);
  const profile = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h", codemode: true }).agentProfile?.({ ticketId: "t", brief: "b" } as never);
  assert.deepEqual(profile?.extensions, ["pivot.core.builtin-executor", "codemode"]);
});

test("configured extensions come after the built-in one, and thinking and maxTurns reach the profile", () => {
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h", extensions: ["pivot.test.extra"], thinkingLevel: "high", maxTurns: 12 });
  const profile = executor.agentProfile?.({ ticketId: "t", brief: "b" } as never);
  assert.deepEqual(profile?.extensions, ["pivot.core.builtin-executor", "pivot.test.extra"]);
  assert.equal(profile?.thinkingLevel, "high");
  assert.equal(profile?.maxTurns, 12);
});

test("the skills section is absent without a renderer and is re-rendered on every request with one", async () => {
  const off = builtinExecutorExtensions({ workRoot: "/w", agentHome: "/h" })[0]!;
  assert.equal((off.sections ?? []).some((section) => section.key === SKILLS_SECTION_KEY), false, "no skills section when nothing is configured");

  let rendered = 0;
  const on = builtinExecutorExtensions({ workRoot: "/w", agentHome: "/h", skills: async () => `skills call ${++rendered}` })[0]!;
  const section = (on.sections ?? []).find((candidate) => candidate.key === SKILLS_SECTION_KEY);
  assert.ok(section, "the section is declared");
  const first = await section.render({} as never, {} as never);
  const second = await section.render({} as never, {} as never);
  assert.equal(first, "skills call 1");
  assert.equal(second, "skills call 2", "a skill added while a Ticket runs is in its next request");
});

// The experiment's own acceptance 1 (`.scratch/codemode/issues/01`): a script that calls `bash` runs it with the filtered
// Executor environment, so a nested call cannot see a process secret the Executor's own shell was never given.
test("codemode on: a script's bash call sees the filtered environment, exactly like a direct bash call", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home"), codemode: true };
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
      await withPivot({ main, exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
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
  return { script: { calls: [], factory, whenCalls: async () => {} } as Scripted, requests };
}

test("read hands a large image to the processor: one image in the result, no error text", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const png = join(dir, "screenshot.png");
    writeFileSync(png, largePng(2100, 2100));
    const images = await createNodePhotonImages();
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home"), images };
    const main = mainThatAnswersInText();
    const { script: exec, requests } = recording((index, last) => {
      if (index === 0) return call("read", { path: png });
      if (index === 1) return call("report", { state: "ready", text: "read the image", evidence: last.text || "(image)" });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    await withPivot({ main, exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "read the screenshot"));
      await telemetry.waitEnded("pivot.ticket");
      await probe.mainIdle();
      const toolResult = requests[1]?.findLast((message) => (message.role as string) === "toolResult");
      const parts = (toolResult?.content ?? []) as { type: string; text?: string }[];
      const imageParts = parts.filter((part) => part.type === "image");
      assert.equal(imageParts.length, 1, `the result carries one image, got ${parts.map((part) => part.type).join(",")}`);
      const text = parts.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join(" ");
      assert.doesNotMatch(text, /too large|over the limit|unsupported/i, `no error text: ${text}`);
    });
  });
});
