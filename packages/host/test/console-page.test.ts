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
