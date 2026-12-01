#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { contentLines, uncarriedLinesMoved } from "./changelog.ts";

const tagPattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const heading = /^## (.+)$/gm;
const versionHeading = /^(\d+\.\d+\.\d+)(?: — \d{4}-\d{2}-\d{2})?$/;

function sections(text) {
  const headings = [...text.matchAll(heading)];
  const keys = headings.map((match) => match[1] === "Unreleased" ? "Unreleased" : versionHeading.exec(match[1])?.[1]);
  if (keys[0] !== "Unreleased" || keys.includes(undefined) || new Set(keys).size !== keys.length) {
    throw new Error("expected one Unreleased heading followed by unique version headings");
  }
  const map = new Map(headings.map((match, index) => [keys[index], text.slice(match.index + match[0].length, headings[index + 1]?.index).trim()]));
  return { map, preamble: text.slice(0, headings[0].index), history: text.slice(headings[1]?.index ?? text.length) };
}

function compareHistory(previous, current, previousVersion, nextVersion, base, previousText) {
  const history = new Map(previous.map);
  // Versions whose reference is a section recorded after its tag, on the base branch: those may still give up lines
  // the tag never carried, moved to Unreleased or the release being prepared (`uncarriedLinesMoved`).
  const recordedAfterTag = new Set();
  if (!history.get(previousVersion) && base?.map.get(previousVersion)) {
    // The previous tag shipped its notes under Unreleased and the base recorded its section afterwards (v0.2.0, #96):
    // the base's record is the one the base branch already holds (`check-changelog.ts --base`), redactions included.
    history.set(previousVersion, base.map.get(previousVersion));
    recordedAfterTag.add(previousVersion);
  } else if (!history.get(previousVersion) && history.get("Unreleased")) {
    // Older tags shipped notes under Unreleased; allow those exact notes under the previous version now.
    history.set(previousVersion, history.get("Unreleased"));
  }
  const carried = new Set(contentLines(previousText));
  const landed = new Set([...contentLines(current.map.get("Unreleased") ?? ""), ...contentLines(current.map.get(nextVersion) ?? "")]);
  for (const [version, body] of current.map) {
    if (version === "Unreleased" || version === nextVersion || body === history.get(version)) continue;
    if (recordedAfterTag.has(version) && uncarriedLinesMoved(history.get(version), body, carried, landed)) continue;
    const recorded = history.get(version);
    const oldLines = new Set((recorded ?? "").split("\n").map((line) => line.trim()));
    const added = body.split("\n").map((line) => line.trim()).filter((line) => line && !oldLines.has(line));
    throw new Error(`historical section ${version} differs from the previous tag; move new entries to Unreleased and restore the published notes${added.length ? `:\n${added.join("\n")}` : ""}`);
  }
  for (const version of history.keys()) {
    if (version === "Unreleased") continue;
    if (!current.map.has(version)) throw new Error(`missing historical section ${version}; restore the published notes`);
  }
}

function checkPrepared(current, version) {
  if (current.map.get("Unreleased") || [...current.map.keys()][1] !== version || !current.map.get(version)) {
    throw new Error(`expected empty Unreleased followed by a non-empty ${version} section`);
  }
}

function main(argv) {
  const baseAt = argv.indexOf("--base");
  const baseRef = baseAt >= 0 ? argv[baseAt + 1] : undefined;
  const [mode, previousTag, nextTag, date, ...rest] = baseAt >= 0 ? argv.filter((_, index) => index !== baseAt && index !== baseAt + 1) : argv;
  if ((baseAt >= 0 && !baseRef) || !["prepare", "check"].includes(mode) || !tagPattern.test(previousTag) || !tagPattern.test(nextTag) || rest.length ||
      (mode === "prepare" ? !/^\d{4}-\d{2}-\d{2}$/.test(date) : date !== undefined)) {
    console.error("usage: node scripts/release-changelog.mjs prepare <previous-tag> <new-tag> <YYYY-MM-DD> [--base <ref>]\n       node scripts/release-changelog.mjs check <previous-tag> <new-tag> [--base <ref>]");
    return 2;
  }
  const previousVersion = previousTag.slice(1);
  const version = nextTag.slice(1);
  if (version.localeCompare(previousVersion, "en", { numeric: true }) <= 0) throw new Error("new release must be newer than previous tag");
  const previousText = execFileSync("git", ["show", `refs/tags/${previousTag}:CHANGELOG.md`], { encoding: "utf8" });
  const previous = sections(previousText);
  const base = baseRef === undefined ? undefined : sections(execFileSync("git", ["show", `${baseRef}:CHANGELOG.md`], { encoding: "utf8" }));
  const current = sections(readFileSync("CHANGELOG.md", "utf8"));
  compareHistory(previous, current, previousVersion, version, base, previousText);
  if (mode === "check" || current.map.has(version)) {
    checkPrepared(current, version);
    console.log(`CHANGELOG.md ready for ${nextTag}`);
    return 0;
  }
  const notes = current.map.get("Unreleased");
  if (!notes) throw new Error("Unreleased contains no release notes");
  writeFileSync("CHANGELOG.md", `${current.preamble}## Unreleased\n\n## ${version} — ${date}\n\n${notes}\n\n${current.history}`);
  console.log(`Moved Unreleased into ${nextTag}; review and commit CHANGELOG.md`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`release changelog: ${error.message}`);
  process.exitCode = 1;
}
