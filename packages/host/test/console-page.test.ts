// The gate's page swap (console-page.ts): the live directory is replaced only by a whole, complete build.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { discardPage, firstMissing, PAGE_FILES, publishPage } from "../src/console-page.ts";

async function pageIn(dir: string, tag: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const name of PAGE_FILES) await writeFile(join(dir, name), `${tag} ${name}`);
}

test("a staged page replaces the live files and leaves no staging or temporary file", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const next = join(root, ".dist-next");
    await pageIn(live, "old");
    await writeFile(join(live, ".gitkeep"), "");
    await pageIn(next, "new");
    await publishPage(next, live);
    for (const name of PAGE_FILES) assert.equal(await readFile(join(live, name), "utf8"), `new ${name}`);
    assert.deepEqual((await readdir(live)).sort(), [".gitkeep", ...PAGE_FILES].sort());
    assert.deepEqual(await readdir(root), ["dist"], "the staging directory is gone");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a discarded page never touches the live files", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const next = join(root, ".dist-next");
    await pageIn(live, "old");
    await pageIn(next, "new");
    await discardPage(next);
    for (const name of PAGE_FILES) assert.equal(await readFile(join(live, name), "utf8"), `old ${name}`);
    assert.deepEqual(await readdir(root), ["dist"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a page with a file missing or empty is not complete", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    assert.equal(await firstMissing(root), "app.js", "nothing built");
    await pageIn(root, "x");
    assert.equal(await firstMissing(root), undefined);
    await writeFile(join(root, "app.css"), "");
    assert.equal(await firstMissing(root), "app.css", "empty");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a reader of a file being replaced sees one whole version", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const big = (tag: string): string => `${tag}\n`.repeat(200_000);
    await mkdir(live);
    for (const name of PAGE_FILES) await writeFile(join(live, name), big("a"));
    let done = false;
    const seen = new Set<string>();
    const reader = (async () => {
      while (!done) seen.add(new Set((await readFile(join(live, "app.js"), "utf8")).split("\n")).size === 2 ? "whole" : "torn");
    })();
    for (let round = 0; round < 15; round++) {
      const next = join(root, `.dist-next-${round}`);
      await mkdir(next);
      for (const name of PAGE_FILES) await writeFile(join(next, name), big(round % 2 === 0 ? "b" : "a"));
      await publishPage(next, live);
    }
    done = true;
    await reader;
    assert.deepEqual([...seen], ["whole"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a publish that fails on its second replacement puts the first file back, so the live page stays one build", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const next = join(root, ".dist-next");
    await pageIn(live, "old");
    await pageIn(next, "new");
    // app.js is replaced first; a directory where app.css should be makes the second replacement fail.
    await rm(join(live, "app.css"));
    await mkdir(join(live, "app.css"));
    await writeFile(join(live, "app.css", "keep"), "");
    await assert.rejects(publishPage(next, live));
    assert.equal(await readFile(join(live, "app.js"), "utf8"), "old app.js", "the replaced file is restored");
    assert.equal(await readFile(join(live, "index.html"), "utf8"), "old index.html");
    assert.deepEqual((await readdir(live)).sort(), [...PAGE_FILES].sort(), "no temporary or backup file is left");
    assert.deepEqual(await readdir(root), ["dist"], "the staging directory is gone");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a publish whose staged file cannot be copied replaces nothing", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const next = join(root, ".dist-next");
    await pageIn(live, "old");
    await pageIn(next, "new");
    await rm(join(next, "index.html"));
    await assert.rejects(publishPage(next, live));
    for (const name of PAGE_FILES) assert.equal(await readFile(join(live, name), "utf8"), `old ${name}`);
    assert.deepEqual((await readdir(live)).sort(), [...PAGE_FILES].sort());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a first publish that fails part way leaves no half-page behind", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const next = join(root, ".dist-next");
    await pageIn(next, "new");
    await mkdir(join(live, "app.css", "keep"), { recursive: true });
    await assert.rejects(publishPage(next, live));
    assert.deepEqual((await readdir(live)).sort(), ["app.css"], "the first file, which had no prior version, is removed again");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// An earlier publish in this process whose rollback failed left the old file under its `.old` name: the one copy of the
// page that was live before it (#260). The live directory holds that call's new app.js beside the old other files.
async function afterFailedRollback(live: string): Promise<string> {
  await pageIn(live, "old");
  const kept = join(live, `.app.js.${process.pid}.old`);
  await writeFile(kept, "old app.js");
  await writeFile(join(live, "app.js"), "earlier app.js");
  return kept;
}

test("a retry that fails before replacing anything keeps the backup an earlier failed rollback left", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const next = join(root, ".dist-next");
    const kept = await afterFailedRollback(live);
    await pageIn(next, "new");
    await rm(join(next, "index.html"));
    await assert.rejects(publishPage(next, live));
    assert.equal(await readFile(kept, "utf8"), "old app.js", "the earlier call's backup survives the retry");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a retry after a failed rollback puts the earlier backup back first, then publishes whole", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const next = join(root, ".dist-next");
    await afterFailedRollback(live);
    await pageIn(next, "new");
    await publishPage(next, live);
    for (const name of PAGE_FILES) assert.equal(await readFile(join(live, name), "utf8"), `new ${name}`);
    assert.deepEqual((await readdir(live)).sort(), [...PAGE_FILES].sort(), "no temporary or backup file is left");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a retry after a failed rollback that fails itself leaves the page that was live before both", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const next = join(root, ".dist-next");
    await afterFailedRollback(live);
    await pageIn(next, "new");
    await rm(join(live, "app.css"));
    await mkdir(join(live, "app.css"));
    await assert.rejects(publishPage(next, live));
    assert.equal(await readFile(join(live, "app.js"), "utf8"), "old app.js");
    assert.equal(await readFile(join(live, "index.html"), "utf8"), "old index.html");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
