// The one heading shape a release writes, and the reader every release gate shares.
//
//   ## Unreleased                  work that has no tag yet; never compared
//   ## 0.3.0 — 2026-12-01          one released version, newest first (em dash, U+2014, one space either side)
//
// The shape is one shape because a machine reads it: `scripts/check-changelog.ts` compares a released section with the
// same section in the newest release tag, `scripts/check-release.ts` requires the tag's own section, and
// `scripts/release-notes.ts` prints one to announce a release. A second dash character, a bracket, or a different
// separator is a heading no gate can see, so the checks quote this line back when a document uses another one.
//
// Why this form and not `## [0.3.0] - 2026-12-01` (the form pi's CHANGELOG uses): `0.1.0` was released under
// `## 0.1.0 — 2026-11-17`, and that text is inside the `v0.2.0` tag. A released section is fixed (that is what the
// gate exists to hold), so adopting the bracket form would mean either rewriting a tag or making the gate blind to
// the very heading it was written for. The dash is the shape already released; it stays the one shape.

export interface Section {
  /** The heading line, whitespace-trimmed: `## 0.1.0 — 2026-11-17`. */
  readonly heading: string;
  /** `0.1.0` for a released section; undefined for `## Unreleased`. */
  readonly version?: string;
  /** `2026-11-17` for a released section. */
  readonly date?: string;
  /**
   * The section as the gate compares it: the heading, then every line that says something, in order, with trailing
   * whitespace trimmed. A blank line is layout — a merge that adds or drops one is not an edit to what the release said
   * — and every word of the release is still compared character for character.
   */
  readonly text: string;
  /** The heading and its body as written, for printing: a release announcement keeps its blank lines. */
  readonly body: string;
  /** 1-based line of the heading, for a message a person can act on. */
  readonly line: number;
}

/** A released heading: the version, the em dash (U+2014) and an ISO date, and nothing else on the line. */
export const RELEASE_HEADING = /^## (\d+\.\d+\.\d+) — (\d{4}-\d{2}-\d{2})$/;
export const UNRELEASED_HEADING = /^## Unreleased$/;
/** What a release writes, quoted in every message that refuses another shape. */
export const RELEASE_HEADING_FORM = "## <x.y.z> — <YYYY-MM-DD> (em dash U+2014, one space either side)";

const ANY_HEADING = /^## /;



/** The `## ` sections of a changelog, in file order. `### ` subsections stay inside their section. */
export function parseSections(text: string): readonly Section[] {
  const lines = text.split("\n");
  const sections: Section[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!ANY_HEADING.test(line)) continue;
    let end = index + 1;
    while (end < lines.length && !ANY_HEADING.test(lines[end] ?? "")) end += 1;
    const body = lines.slice(index, end).join("\n");
    const text = [line.trimEnd(), ...lines.slice(index + 1, end).map((entry) => entry.trimEnd()).filter((entry) => entry !== "")].join("\n");
    const version = RELEASE_HEADING.exec(line);
    sections.push({
      heading: line.trimEnd(),
      ...(version !== null ? { version: version[1]!, date: version[2]! } : {}),
      text,
      body,
      line: index + 1,
    });
    index = end - 1;
  }
  return sections;
}

/** The released sections, newest first as the file has them. `## Unreleased` is not one. */
export function releasedSections(text: string): readonly Section[] {
  return parseSections(text).filter((section) => section.version !== undefined);
}

/** One released section, by version. */
export function sectionFor(text: string, version: string): Section | undefined {
  return releasedSections(text).find((section) => section.version === version);
}

/** `0.10.0` after `0.9.0`, which a string sort gets wrong. */
export function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * The problems a released section of `tag` has in `current`: it is gone, its text changed, the released order changed,
 * or a version appears twice. Empty means every section the tag released is in the file, character for character.
 *
 * A section the tag does not have is not a problem here: it is the release being prepared, or a section recorded after
 * its tag. The second kind is held by comparing with the base branch as well (`check-changelog.ts --base`). What the gate protects is the
 * text of a release that already exists, and that is compared as it stands — only the blank lines between sections are
 * ignored, because they are layout rather than content.
 */
export function releasedProblems(tag: string, tagged: string, current: string, skip?: ReadonlySet<string>): readonly string[] {
  // `skip` names versions another comparison already held, so a second reference reports only what it adds.
  const before = releasedSections(tagged).filter((section) => skip?.has(section.version!) !== true);
  const after = releasedSections(current);
  const problems: string[] = [];
  const seen = new Map<string, number>();
  for (const section of after) {
    seen.set(section.version!, (seen.get(section.version!) ?? 0) + 1);
  }
  for (const [version, count] of seen) {
    if (count > 1 && skip === undefined) problems.push(`${version} has ${count} released sections; a version is recorded once`);
  }
  const now = new Map(after.map((section) => [section.version!, section]));
  for (const section of before) {
    const kept = now.get(section.version!);
    if (kept === undefined) {
      problems.push(`the released section "${section.heading}" is gone from CHANGELOG.md (line ${section.line} in ${tag})`);
      continue;
    }
    if (kept.text === section.text) continue;
    const version = section.version!;
    const changed = changedLines(section.text, kept.text, version);
    problems.push(`the ${version} section differs from ${tag}:`, ...changed);
  }
  // Order is part of the record: newest first, as each release added its section above the last. A missing section is
  // already reported as missing, so the order is only worth saying when every one of them is still there.
  const taggedVersions = before.map((section) => section.version!);
  const keptVersions = after.map((section) => section.version!);
  const keptInTaggedOrder = keptVersions.filter((version) => taggedVersions.includes(version));
  if (taggedVersions.every((version) => keptVersions.includes(version)) && keptInTaggedOrder.join(",") !== taggedVersions.join(",")) {
    problems.push(`the released sections are out of order: ${tag} has ${taggedVersions.join(" ")}, CHANGELOG.md has ${keptInTaggedOrder.join(" ")}`);
  }
  return problems;
}

/** A section's lines that say something, trimmed: how a correction is compared, whatever its indentation or blank lines. */
export function contentLines(text: string): readonly string[] {
  return text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

/**
 * The one change a section recorded after its tag may still take: moving out lines its tag never carried. `## 0.2.0`
 * was recorded on `main` after `v0.2.0` (#96), and two later fixes (#66, #67) landed their lines under it although no
 * 0.2.0 release ever shipped them. Holding that record fixed would make the next release's notes say 0.2.0 shipped
 * them; letting the section change freely would drop the guard the base comparison exists for.
 *
 * So `after` passes when it is `before` with lines removed and nothing added or reordered, every removed line is absent
 * from `carried` (the tag's own CHANGELOG.md: what the release did publish stays), and every removed line is in
 * `landed` (Unreleased or the release being prepared: a correction moves a line, it does not delete it). Returns the
 * removed lines, or undefined when the change is anything else.
 */
export function uncarriedLinesMoved(
  before: string,
  after: string,
  carried: ReadonlySet<string>,
  landed: ReadonlySet<string>,
): readonly string[] | undefined {
  const was = contentLines(before);
  const now = contentLines(after);
  const removed: string[] = [];
  let kept = 0;
  for (const line of was) {
    if (kept < now.length && now[kept] === line) {
      kept += 1;
      continue;
    }
    if (carried.has(line) || !landed.has(line)) return undefined;
    removed.push(line);
  }
  return kept === now.length && removed.length > 0 ? removed : undefined;
}

/** The lines only one side has, `+` for added and `-` for removed, each indented under the section it is in. */
export function changedLines(before: string, after: string, version: string, limit = 40): readonly string[] {
  const counts = new Map<string, number>();
  for (const line of before.split("\n")) counts.set(line, (counts.get(line) ?? 0) + 1);
  const lines: string[] = [];
  for (const line of after.split("\n")) {
    const count = counts.get(line) ?? 0;
    if (count > 0) counts.set(line, count - 1);
    else lines.push(`    + ${version}: ${line}`);
  }
  for (const [line, count] of counts) {
    for (let index = 0; index < count; index += 1) lines.push(`    - ${version}: ${line}`);
  }
  if (lines.length <= limit) return lines;
  return [...lines.slice(0, limit), `    … and ${lines.length - limit} more changed line(s)`];
}

/** The body of one released section, its heading dropped: what a release announcement reads. */
export function notesFor(text: string, version: string): string | undefined {
  const section = sectionFor(text, version);
  if (section === undefined) return undefined;
  return section.body.split("\n").slice(1).join("\n").trim();
}

/**
 * Every `## ` heading that is neither `## Unreleased` nor the release form. A heading a gate cannot read is a section no
 * gate protects and no release-notes extraction finds, so it is an error as soon as it is written rather than at the
 * next release, when `scripts/check-release.ts` would find the tag's section missing.
 */
export function headingProblems(text: string): readonly string[] {
  const problems: string[] = [];
  for (const section of parseSections(text)) {
    if (section.version !== undefined) continue;
    if (UNRELEASED_HEADING.test(section.heading)) continue;
    problems.push(`line ${section.line}: "${section.heading}" is not a heading a gate can read; a release is ${RELEASE_HEADING_FORM}, and work in progress is ## Unreleased`);
  }
  return problems;
}
