#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [tag, output, ...rest] = process.argv.slice(2);
if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag) || !output || rest.length) {
  console.error("usage: node scripts/build-release.mjs <vX.Y.Z> <new-output-directory>");
  process.exit(2);
}

const ref = `refs/tags/${tag}`;
const oid = execFileSync("git", ["rev-parse", "--verify", ref], { encoding: "utf8" }).trim();
const commit = execFileSync("git", ["rev-parse", "--verify", `${oid}^{commit}`], { encoding: "utf8" }).trim();
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const dir = resolve(output);
mkdirSync(dir, { mode: 0o700 });
const archive = join(dir, "pivot-runtime.tar.gz");

// Keep all workspace manifests for npm ci, but not tests, history, or contributor tooling.
execFileSync("git", ["archive", "--format=tar.gz", `--output=${archive}`, commit, "--",
  "package.json", "package-lock.json", "packages", "extensions", "scripts/deploy.sh",
  ":(exclude,glob)**/test/**", ":(exclude)packages/e2e/live"], { cwd: root, stdio: "inherit" });
const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
writeFileSync(join(dir, "pivot-release.json"), `${JSON.stringify({ format: 1, tag, oid, commit, sha256 }, null, 2)}\n`, { flag: "wx" });
console.log(`${tag} (${commit}): ${dir}`);
