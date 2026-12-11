import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { EntryRecord, Storage, StorageWrite } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Message } from "@earendil-works/pi-ai";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import type { Trigger, TriggerImage } from "@pivot/extension-api";
import { ATTACHMENT_DOC_KIND } from "../src/docs.ts";
import { CoreError, type ConversationEntry } from "../src/index.ts";
import { relayText } from "../src/receive.ts";
import { CONSOLE_SOURCE, consoleTrigger, say, scripted, withPivot, type Scripted } from "./kit.ts";
import { profileExecutor } from "./recovery-kit.ts";

const OPTIONS = { timeout: 60_000 };

// No Ticket is ever started here, so the Executor entry only has to exist for the core to open.
const executor = () => profileExecutor({ submit: false }).extension;

// A PNG header that declares its own size, then filler. The core reads the type, the size and the key from the bytes and
// never decodes an image, so this is what a prepared screenshot looks like to it.
function pngOf(width: number, height: number, filler = 0): string {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return Buffer.concat([header, Buffer.alloc(filler, 7)]).toString("base64");
}

// Over a megabyte of base64 behind a PNG header: enough that a routing record holding the bytes would be noticed.
const BIG = pngOf(1200, 800, 1_000_000);
const SMALL = pngOf(1, 1, 40);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");
const JPEG_LS = Buffer.from([0xff, 0xd8, 0xff, 0xf7, 0x00, 0x10]).toString("base64");

/** A PNG chunk as the format writes one: a length, its type, its body and a CRC the core never reads. */
const chunk = (type: string, body: Buffer): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "ascii");
  return Buffer.concat([head, body, Buffer.alloc(4)]);
};

// An animated PNG: a real image whose first frame alone is not what a provider receives.
function apngOf(): string {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("acTL", Buffer.alloc(8))]).toString("base64");
}

const refOf = (data: string): string => createHash("sha256").update(Buffer.from(data, "base64")).digest("base64url");

const image = (data: string, extra: Partial<{ mimeType: string; ref: string }> = {}): TriggerImage => ({ data, mimeType: "image/png", ...extra });

const withImages = (trigger: Trigger, images: readonly TriggerImage[]): Trigger => ({ ...trigger, images });

// Main's own provider calls, with the raw messages it was sent: the only place a message's images are visible whole.
function watching(): { readonly script: Scripted; readonly contexts: Message[][] } {
  const base = scripted(() => say("ok"));
  const contexts: Message[][] = [];
  return {
    contexts,
    script: {
      ...base,
      factory: async (context, options, state, model) => {
        contexts.push([...context.messages]);
        return base.factory(context, options, state, model);
      },
    },
  };
}

// What one run stored, read from the writes themselves: a document family cannot be scanned, and the interesting
// question is what was written, not what a reader later makes of it.
function collecting(base: Storage) {
  const created: string[] = [];
  const documents: { readonly kind: string; readonly value: unknown }[] = [];
  const entries: EntryRecord[] = [];
  const storage = new Proxy(base, {
    get(target, property) {
      if (property === "commit") {
        return (batches: readonly (readonly StorageWrite[])[], receive: never, context: never) => {
          for (const write of batches.flat()) {
            if (write.type === "document.create") {
              if (write.record.kind === ATTACHMENT_DOC_KIND) created.push(write.record.key ?? "");
              if (write.content.kind === "base") documents.push({ kind: write.record.kind, value: write.content.value });
            }
            if (write.type === "entry") entries.push(write.value);
          }
          return target.commit(batches as never, receive, context);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Storage;
  return { storage, created, documents, entries };
}

const ofKind = <T extends { readonly kind: string }>(items: readonly T[], kind: string): T[] => items.filter((item) => item.kind === kind);

const triggerEntry = (items: readonly ConversationEntry[]): ConversationEntry | undefined => items.find((entry) => entry.kind === "trigger");

test("IMG1: an image reaches Main as an image, and one screenshot sent twice is stored once", OPTIONS, async () => {
  const main = watching();
  const counted = collecting(new MemoryStorage());
  const ref = refOf(BIG);
  await withPivot({ main: main.script, messengerless: true, executor: executor(), storage: counted.storage }, async ({ core, probe }) => {
    await core.receive(withImages(consoleTrigger("m1", "what is wrong in this screenshot?"), [image(BIG)]));
    await core.receive(withImages(consoleTrigger("m2", "and this once more"), [image(BIG)]));
    await probe.mainIdle();

    // The one copy of the bytes, keyed by their own hash.
    assert.deepEqual(counted.created, [ref], "the same bytes made one document, whatever message carried them");
    const stored = await probe.attachment(ref);
    assert.equal(stored?.data, BIG, "the stored copy is the prepared bytes themselves");
    assert.equal(stored?.mimeType, "image/png");
    assert.deepEqual([stored?.width, stored?.height], [1200, 800], "the size comes from the image's own header");

    const items = (await core.entries({ conversation: "main", limit: 50 })).items;
    const sent = items.filter((entry) => entry.kind === "trigger");
    assert.deepEqual(sent.map((entry) => entry.images?.map((one) => one.ref)), [[ref], [ref]], "both messages point at the same stored bytes");
    // Newest first: the second message, then the one that asked about the screenshot.
    assert.deepEqual(sent[0]?.images?.[0], { ref, mimeType: "image/png", base64Length: BIG.length, width: 1200, height: 800 });
    assert.equal(sent[1]?.text, "what is wrong in this screenshot?", "the person's own words are still the entry's text");

    // What the model was sent: the image itself, before the text that says what it is.
    const first = main.contexts[0]?.find((message) => message.role === "user");
    const parts = first?.content as ({ type: string; text?: string; data?: string; mimeType?: string })[] | string;
    assert.ok(Array.isArray(parts), "the message carries parts, not a string");
    assert.deepEqual(parts[0], { type: "image", data: BIG, mimeType: "image/png" });
    assert.equal(parts[1]?.type, "text");
    assert.ok(parts[1]?.text?.includes("[image 1: 1200×800 png]"), parts[1]?.text);
    assert.ok(parts[1]?.text?.includes("what is wrong in this screenshot?"), "the person's words follow the image");
  });
});

test("IMG1b: several images keep their order, and four is the most one message may carry", OPTIONS, async () => {
  const main = watching();
  const counted = collecting(new MemoryStorage());
  const four = [pngOf(2, 2, 40), pngOf(3, 3, 40), pngOf(4, 4, 40), pngOf(5, 5, 40)];
  await withPivot({ main: main.script, messengerless: true, executor: executor(), storage: counted.storage }, async ({ core, probe }) => {
    await core.receive(withImages(consoleTrigger("m1", "four of them"), four.map((one) => image(one))));
    await probe.mainIdle();
    assert.deepEqual(counted.created, four.map(refOf), "one document per image, in the order they were sent");

    const entry = triggerEntry((await core.entries({ conversation: "main", limit: 50 })).items);
    assert.deepEqual(entry?.images?.map((one) => [one.width, one.height]), [[2, 2], [3, 3], [4, 4], [5, 5]]);
    const parts = main.contexts[0]?.find((message) => message.role === "user")?.content as { type: string; text?: string }[];
    const text = parts.find((part) => part.type === "text")?.text ?? "";
    for (const [index, size] of ["2×2", "3×3", "4×4", "5×5"].entries()) {
      assert.ok(text.includes(`[image ${index + 1}: ${size} png]`), `note ${index + 1} names its own image: ${text}`);
    }
  });
});

test("IMG1c: the same image twice in one message is still one document", OPTIONS, async () => {
  const main = watching();
  const counted = collecting(new MemoryStorage());
  await withPivot({ main: main.script, messengerless: true, executor: executor(), storage: counted.storage }, async ({ core, probe }) => {
    await core.receive(withImages(consoleTrigger("m1", "this and this"), [image(BIG), image(BIG)]));
    await probe.mainIdle();
    assert.deepEqual(counted.created, [refOf(BIG)], "one copy for both mentions");
    const parts = main.contexts[0]?.find((message) => message.role === "user")?.content as { type: string; data?: string }[];
    assert.equal(parts.filter((part) => part.type === "image").length, 2, "the person sent it twice, and Main sees it twice");
  });
});

test("IMG2: the records carry the ref, and only the entry's model carries the bytes", OPTIONS, async () => {
  const main = watching();
  const counted = collecting(new MemoryStorage());
  const ref = refOf(BIG);
  await withPivot({ main: main.script, messengerless: true, executor: executor(), storage: counted.storage }, async ({ core, probe }) => {
    await core.receive(withImages(consoleTrigger("m1", "look"), [image(BIG)]));
    await probe.mainIdle();

    // A routing document: the Trigger's own record.
    const triggerDoc = ofKind(counted.documents, "pivot.trigger")[0];
    assert.ok(triggerDoc !== undefined, "the Trigger was recorded");
    const record = JSON.stringify(triggerDoc.value);
    assert.equal(record.includes(BIG), false, "no base64 in the Trigger's record");
    assert.ok(record.length < 4096, `the Trigger's record stays small: ${record.length} bytes`);

    // Main's entry: its data names the image, its model is what the model reads.
    const stored = ofKind(counted.entries, "pivot.trigger")[0];
    assert.ok(stored !== undefined, "the entry was stored");
    assert.equal(JSON.stringify(stored.data).includes(BIG), false, "no base64 in the entry's data");
    assert.ok(JSON.stringify(stored.data).length < 1024, `the entry's data stays small: ${JSON.stringify(stored.data).length} bytes`);
    assert.equal(JSON.stringify(stored.model).includes(BIG), true, "the entry's model is where the bytes live");

    // What an extension reading the Trigger back is handed, and what the page is served.
    const rebuilt = await probe.trigger(`${CONSOLE_SOURCE.entry}:m1`);
    assert.deepEqual(rebuilt?.images, [{ ref, mimeType: "image/png", base64Length: BIG.length, width: 1200, height: 800 }], "a routing record keeps refs alone");
    const entry = triggerEntry((await core.entries({ conversation: "main", limit: 50 })).items);
    assert.ok(entry !== undefined);
    assert.ok(JSON.stringify(entry).length < 4096, `the served entry stays small: ${JSON.stringify(entry).length} bytes`);
  });
});

test("IMG3: an image the core cannot vouch for is refused before anything is stored", OPTIONS, async () => {
  const main = watching();
  const counted = collecting(new MemoryStorage());
  const oversized = `${"A".repeat(2 * 1024 * 1024)}AAAA`;
  const refused: readonly { readonly what: string; readonly images: readonly TriggerImage[]; readonly says: RegExp }[] = [
    { what: "an SVG", images: [image(SVG, { mimeType: "image/svg+xml" })], says: /SVG/ },
    { what: "text called a png", images: [image(Buffer.from("hello").toString("base64"))], says: /png, jpeg, gif, webp/ },
    { what: "a JPEG in its lossless form", images: [image(JPEG_LS, { mimeType: "image/jpeg" })], says: /png, jpeg, gif, webp/ },
    { what: "an animated PNG", images: [image(apngOf())], says: /png, jpeg, gif, webp/ },
    { what: "a PNG with no IHDR", images: [image(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64"))], says: /png, jpeg, gif, webp/ },
    { what: "5 images", images: Array.from({ length: 5 }, () => image(SMALL)), says: /at most 4 images/ },
    { what: "a ref that is not the hash of its bytes", images: [image(SMALL, { ref: refOf(BIG) })], says: /hash/ },
    { what: "more base64 than one prepared image may take", images: [image(oversized)], says: /larger/ },
    { what: "base64 spelled loosely", images: [image("not base64!")], says: /standard base64/ },
    { what: "an edge over the limit", images: [image(pngOf(4000, 100, 40))], says: /no edge over 1568/ },
    { what: "a field that is not a list at all", images: "nope" as unknown as readonly TriggerImage[], says: /malformed/ },
  ];
  await withPivot({ main: main.script, messengerless: true, executor: executor(), storage: counted.storage }, async ({ core }) => {
    for (const { what, images, says } of refused) {
      await assert.rejects(
        core.receive(withImages(consoleTrigger("m1", "look"), images)),
        (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && says.test(error.message),
        what,
      );
    }
    assert.deepEqual(counted.created, [], "a refused image stores nothing");
    assert.deepEqual((await core.entries({ conversation: "main", limit: 10 })).items, [], "and reaches Main as nothing");
  });
});

test("IMG3b: a Trigger nobody is meant to read stores no image", OPTIONS, async () => {
  const main = watching();
  const counted = collecting(new MemoryStorage());
  await withPivot({ main: main.script, messengerless: true, executor: executor(), storage: counted.storage }, async ({ core }) => {
    // Unaddressed, in a Thread with no Ticket: the core files the Trigger and relays nothing, so its picture is not read.
    await core.receive(withImages({ ...consoleTrigger("m1", "just look at this"), addressed: false }, [image(SMALL)]));
    assert.deepEqual(counted.created, [], "a filtered Trigger's images are not stored");
    assert.deepEqual(main.contexts, [], "and Main is not woken");
  });
});

test("IMG3c: `/clear` discards the message, so its image is not stored either", OPTIONS, async () => {
  const main = watching();
  const counted = collecting(new MemoryStorage());
  await withPivot({ main: main.script, messengerless: true, executor: executor(), storage: counted.storage }, async ({ core }) => {
    const result = await core.receive(withImages(consoleTrigger("m1", "/clear"), [image(SMALL)]));
    assert.equal(result.disposition.kind, "cleared");
    assert.deepEqual(counted.created, [], "a command's images are not kept");
  });
});

test("IMG3d: a repeated Trigger is a duplicate, and stores nothing again", OPTIONS, async () => {
  const main = watching();
  const counted = collecting(new MemoryStorage());
  const trigger = withImages(consoleTrigger("m1", "look"), [image(BIG)]);
  await withPivot({ main: main.script, messengerless: true, executor: executor(), storage: counted.storage }, async ({ core, probe }) => {
    await core.receive(trigger);
    await probe.mainIdle();
    const again = await core.receive(trigger);
    assert.equal(again.result, "duplicate");
    assert.deepEqual(counted.created, [refOf(BIG)], "one document for one image, however often the Trigger arrives");
    assert.equal(ofKind(counted.entries, "pivot.trigger").length, 1, "and one entry");
  });
});

test("IMG3e: an image cannot be handed straight to a Ticket's Executor", OPTIONS, async () => {
  const main = watching();
  await withPivot({ main: main.script, messengerless: true, executor: executor() }, async ({ core }) => {
    // Until the handoff carries images (PR 4), accepting one here would store it and let it vanish silently.
    await assert.rejects(
      core.receive(withImages(consoleTrigger("m1", "look"), [image(SMALL)]), { deliverTo: "0123456789abcdef" }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && /Ticket's Executor/.test(error.message),
    );
  });
});

test("IMG4: a Trigger without images is sent exactly the text it always was", OPTIONS, async () => {
  const main = watching();
  await withPivot({ main: main.script, messengerless: true, executor: executor() }, async ({ core, probe }) => {
    const trigger = consoleTrigger("m1", "just words");
    await core.receive(trigger);
    await probe.mainIdle();

    const entry = triggerEntry((await core.entries({ conversation: "main", limit: 50 })).items);
    assert.ok(entry !== undefined);
    assert.equal("images" in entry, false, "no images field appears on a message that carries none");
    assert.equal(entry.text, "just words");

    // The whole relayed text, unchanged: one string, no parts, no note. `attachableOf` with no Channel is true.
    const content = main.contexts[0]?.find((message) => message.role === "user")?.content;
    assert.equal(content, relayText(trigger, [], true, false, undefined));
    assert.equal((content as string).includes("[image"), false, "and no image line");
  });
});

test("IMG5: a text-only model is told the image is there instead of failing", OPTIONS, async () => {
  const main = watching();
  await withPivot({ main: main.script, messengerless: true, executor: executor() }, async ({ core, probe, mainFaux }) => {
    await core.receive(withImages(consoleTrigger("m1", "what is this"), [image(SMALL)]));
    await probe.mainIdle();

    const context = (main.contexts[0] ?? []) as Message[];
    const vision = mainFaux.getModel("main-1");
    assert.ok(vision !== undefined, "the kit's faux Main model");
    assert.deepEqual(transformMessages(context, vision), context, "a model that takes images gets them as they are");

    const textOnly = { ...vision, input: ["text" as const] };
    const downgraded = transformMessages(context, textOnly as typeof vision);
    const user = downgraded.find((message) => message.role === "user");
    const parts = user?.content as ({ type: string; text?: string })[] | string;
    assert.ok(Array.isArray(parts));
    assert.equal(parts.some((part) => part.type === "image"), false, "no image is sent to a model that declares it cannot take one");
    assert.ok(parts.some((part) => part.type === "text" && part.text === "(image omitted: model does not support images)"));
    assert.ok(parts.some((part) => part.type === "text" && part.text?.includes("[image 1: 1×1 png]")), "the note still says an image was sent");
    // The stored copy is untouched: the same conversation read by a vision model later still has the image.
    assert.equal((await probe.attachment(refOf(SMALL)))?.data, SMALL);
  });
});
