// The page is served from an allowlist (server/assets.ts), so a file the build starts to write (a split chunk, an image)
// and leave off the list would 404 in the browser and nowhere else. Every file the build writes is on the list.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { assetOf } from "../src/server/assets.ts";
import { PAGE_FILES, viteBin } from "../src/console-page.ts";

// The page the gate builds and the page this file builds are the same build, run by the same entry point.
const VITE = viteBin(fileURLToPath(new URL("../../../", import.meta.url)));
const CONSOLE = fileURLToPath(new URL("../../console/", import.meta.url));

test("every file the console build writes is served, at its path below the output", async () => {
  const out = await mkdtemp(join(tmpdir(), "pivot-assets-"));
  try {
    await promisify(execFile)(process.execPath, [VITE, "build", CONSOLE, "--outDir", out, "--emptyOutDir", "--bypass-lock"]);
    const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => relative(out, join(entry.parentPath, entry.name)).split(sep).join("/"));
    assert.deepEqual(files.sort(), [...PAGE_FILES].sort(), "the build and publisher agree, including the lazy diagram chunk");
    assert.deepEqual(
      files.filter((name) => assetOf(name) === undefined),
      [],
      "add these to STATIC_FILES in server/assets.ts, or make the build stop writing them",
    );
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

// #534: fresh-process builds miss the publisher retained by an already-running supervisor.
test("an already-running three-file publisher cannot stage the four-file console", async () => {
  const out = await mkdtemp(join(tmpdir(), "pivot-old-publisher-"));
  const env = { ...process.env };
  delete env.PIVOT_CONSOLE_PUBLISH_FILES;
  try {
    await assert.rejects(
      promisify(execFile)(process.execPath, [VITE, "build", CONSOLE, "--outDir", join(out, ".dist-next-old-publisher"), "--emptyOutDir", "--bypass-lock"], { env }),
      /Restart the Pivot supervisor/,
    );
    assert.deepEqual(await readdir(out), [], "an incompatible gate publishes nothing, leaving the old page intact");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("only the four built files are served: a source path, a parent path and a manifest are not", () => {
  assert.equal(assetOf("diagram.js")?.contentType, "text/javascript; charset=utf-8");
  for (const name of ["server.ts", "../package.json", "src/main.tsx", "app.js.map", "diagram.js.map", "../diagram.js", "chunks/diagram.js", ".gitkeep", "state/store.js"]) assert.equal(assetOf(name), undefined, name);
});
