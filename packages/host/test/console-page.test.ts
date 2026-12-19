// The gate's page swap (console-page.ts): the live directory is replaced only by a whole, complete build.
import assert from "node:assert/strict";
import { copyFile, link, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { waitUntil } from "@pivot/extension-api/testing";
import { directWebWatches, discardPage, firstMissing, PAGE_FILES, type PageFs, publishPage, stagePage, viteBin } from "../src/console-page.ts";

test("direct watches report in-place A2UI source and manifest saves without directory events", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-web-"));
  const paths = ["packages/a2ui/src/catalog.ts", "packages/a2ui/package.json"];
  const changed = new Set<string>();
  const direct = directWebWatches(root, (path) => {
    if (direct.observe(path)) changed.add(path);
  }, (_path, error) => { throw error; });
  try {
    await mkdir(join(root, "packages/a2ui/src"), { recursive: true });
    for (const path of paths) {
      await writeFile(join(root, path), "before");
      await utimes(join(root, path), 1, 1);
    }
    await direct.seed();
    assert.equal(changed.size, 0);
    for (const path of paths) await writeFile(join(root, path), "after");
    await waitUntil(() => changed.size === paths.length, "direct A2UI saves", { ms: 3000 });
    assert.deepEqual(changed, new Set(paths));
    for (const path of paths) assert.equal(direct.observe(path), false, "a matching directory event is deduplicated");
  } finally {
    direct.close();
    await rm(root, { recursive: true, force: true });
  }
});

async function pageIn(dir: string, tag: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const name of PAGE_FILES) await writeFile(join(dir, name), `${tag} ${name}`);
}

// The gate runs Vite as a child process, so it needs Vite's own entry point rather than an import of this package;
// `vite` is a devDependency of `@pivot/console`, and where it lands depends on the package manager.
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const VITE_PACKAGE = dirname(createRequire(join(REPO, "packages/console/package.json")).resolve("vite/package.json"));

test("the gate runs the Vite the console package declares", async () => {
  const bin = viteBin(REPO);
  assert.ok((await stat(bin)).isFile(), "an entry point where the console's Vite is installed");
  assert.equal(JSON.parse(await readFile(join(dirname(bin), "..", "package.json"), "utf8")).name, "vite", "Vite's own, not another package's file of that name");
});

test("a checkout whose root node_modules holds no Vite still finds the console's own, as pnpm's layout leaves it", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-repo-"));
  try {
    await mkdir(join(root, "packages/console/node_modules"), { recursive: true });
    await writeFile(join(root, "packages/console/package.json"), JSON.stringify({ name: "@pivot/console", private: true, devDependencies: { vite: "*" } }));
    await symlink(VITE_PACKAGE, join(root, "packages/console/node_modules/vite"), "dir");
    // Nothing at the root to fall back on: a resolution that still reached for `node_modules/vite` would find no file.
    const bin = await realpath(viteBin(root));
    assert.equal(bin, join(await realpath(VITE_PACKAGE), "bin/vite.js"));
    assert.ok((await stat(bin)).isFile());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the gate builds the console package into a whole page", async () => {
  const staged = await stagePage(REPO);
  const { dir } = staged;
  if (dir === undefined) return assert.fail(staged.output);
  try {
    assert.ok(staged.ok, staged.output);
    assert.equal(await firstMissing(dir), undefined, "the build wrote all four page files");
  } finally {
    await discardPage(dir);
  }
});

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

// The page's file operations, failing where `fails` says, as a full disk or a busy file would.
function faulty(fails: (op: string, path: string, to?: string) => boolean): PageFs {
  const check = (op: string, path: string, to?: string): void => {
    if (fails(op, path, to)) throw Object.assign(new Error(`injected ${op} failure on ${path}`), { code: "EIO" });
  };
  return {
    copyFile: async (from, to) => {
      check("copyFile", from, to);
      await copyFile(from, to);
    },
    link: async (from, to) => {
      check("link", from, to);
      await link(from, to);
    },
    mkdir: async (path, options) => {
      check("mkdir", path);
      return mkdir(path, options);
    },
    rename: async (from, to) => {
      check("rename", from, to);
      await rename(from, to);
    },
    rm: async (path, options) => {
      check("rm", path);
      await rm(path, options);
    },
  };
}

const temp = (name: string): string => `.${name}.${process.pid}.tmp`;
const backup = (live: string, name: string): string => join(live, `.${name}.${process.pid}.old`);

// Fails removing `kept` once the publish has linked it: the cleanup of the backup that call made.
function failsCleanupOf(kept: string): (op: string, path: string, to?: string) => boolean {
  let linked = false;
  return (op, path, to) => {
    if (op === "link" && to === kept) linked = true;
    return linked && op === "rm" && path === kept;
  };
}

// An earlier publish in this process whose rollback could not put app.js back left the old file under its `.old` name:
// the one copy of the page that was live before it (#260). The live directory holds that call's app.js beside the old
// other files.
async function afterFailedRollback(root: string, live: string): Promise<string> {
  await pageIn(live, "old");
  const earlier = join(root, ".dist-earlier");
  await pageIn(earlier, "earlier");
  const kept = backup(live, "app.js");
  let swapped = false;
  const fs = faulty((op, path) => {
    if (op !== "rename") return false;
    if (path.endsWith(temp("app.js"))) swapped = true;
    return path.endsWith(temp("app.css")) || (swapped && path === kept);
  });
  await assert.rejects(publishPage(earlier, live, fs));
  assert.equal(await readFile(join(live, "app.js"), "utf8"), "earlier app.js", "the rollback could not put app.js back");
  assert.equal(await readFile(kept, "utf8"), "old app.js");
  return kept;
}

test("a retry after a publish whose backup cleanup failed keeps that publish's page when the retry fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const middle = join(root, ".dist-middle");
    const next = join(root, ".dist-next");
    await pageIn(live, "old");
    await pageIn(middle, "middle");
    const kept = backup(live, "app.js");
    await publishPage(middle, live, faulty(failsCleanupOf(kept)));
    assert.equal(await readFile(kept, "utf8"), "old app.js", "the successful publish left its backup behind");
    await pageIn(next, "new");
    await assert.rejects(publishPage(next, live, faulty((op, path) => op === "rename" && path.endsWith(temp("app.css")))));
    for (const name of PAGE_FILES) assert.equal(await readFile(join(live, name), "utf8"), `middle ${name}`, `${name} is the last whole page`);
    assert.deepEqual((await readdir(live)).sort(), [...PAGE_FILES].sort(), "the leftover backup is gone");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a retry after a swap whose backup, still the live file, could not be removed publishes whole, and so does the next", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const middle = join(root, ".dist-middle");
    await pageIn(live, "old");
    await pageIn(middle, "middle");
    const kept = backup(live, "app.js");
    const cleanup = failsCleanupOf(kept);
    const fs = faulty((op, path, to) => cleanup(op, path, to) || (op === "rename" && path.endsWith(temp("app.js"))));
    await assert.rejects(publishPage(middle, live, fs));
    assert.equal((await stat(kept)).ino, (await stat(join(live, "app.js"))).ino, "the backup name still links the live file");
    for (const tag of ["new", "newer"]) {
      const next = join(root, `.dist-${tag}`);
      await pageIn(next, tag);
      await publishPage(next, live);
      for (const name of PAGE_FILES) assert.equal(await readFile(join(live, name), "utf8"), `${tag} ${name}`);
      assert.deepEqual((await readdir(live)).sort(), [...PAGE_FILES].sort(), "no temporary or backup file is left");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a retry that fails before replacing anything keeps the backup an earlier failed rollback left", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-page-"));
  try {
    const live = join(root, "dist");
    const next = join(root, ".dist-next");
    const kept = await afterFailedRollback(root, live);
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
    await afterFailedRollback(root, live);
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
    await afterFailedRollback(root, live);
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
