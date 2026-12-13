// Interpret manifest values and changelog additions without reading files or running git.
const STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Only canonical vX.Y.Z tags identify stable releases. */
export function stableTag(tag: unknown): tag is string {
  return typeof tag === "string" && STABLE_TAG.test(tag);
}

/** Normalize the shared fields of installed manifests and launcher answers. */
export function releaseVersion(value: unknown) {
  if (!value || typeof value !== "object" || !("tag" in value) || !stableTag(value.tag)) return undefined;
  const commit = "commit" in value && typeof value.commit === "string" ? value.commit : undefined;
  return { version: value.tag.slice(1), tag: value.tag, ...(commit !== undefined && { commit }) };
}

/** Read a checkout version without requiring a release tag. */
export function packageVersion(value: unknown): string | undefined {
  return value && typeof value === "object" && "version" in value && typeof value.version === "string" ? value.version : undefined;
}

/** Compare stable versions without losing precision on large components. */
export function newerRelease(tag: string, installed: string): boolean {
  const local = installed.slice(1).split(".");
  for (const [index, part] of tag.slice(1).split(".").entries()) {
    const other = local[index];
    if (other !== undefined && part !== other) return BigInt(part) > BigInt(other);
  }
  return false;
}

/** Added CHANGELOG bullets in a zero-context git diff, with added continuation lines joined. */
export function addedBullets(diff: string, limit = 5): readonly string[] {
  const bullets: string[] = [];
  let current: string[] | undefined;
  for (const line of diff.split("\n")) {
    const bullet = /^\+- (.*)$/.exec(line)?.[1];
    if (bullet !== undefined) {
      if (current !== undefined) bullets.push(current.join(" "));
      current = [bullet.trim()];
      continue;
    }
    const continuation = /^\+\s{2,}(\S.*)$/.exec(line)?.[1];
    if (current !== undefined && continuation !== undefined) {
      current.push(continuation.trim());
    } else {
      if (current !== undefined) bullets.push(current.join(" "));
      current = undefined;
    }
  }
  if (current !== undefined) bullets.push(current.join(" "));
  return bullets.filter((bullet) => bullet !== "").slice(0, limit);
}
