// The pnpm store this tree's install came from. pnpm keeps one content-addressed store per user and records the one it
// used in `node_modules/.modules.yaml`; a store the tree was not installed from is one pnpm rebuilds the tree into, and
// with no terminal to confirm the rebuild that aborts (ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY). An Executor's HOME
// is the agent home, so left to itself pnpm answers with a second store under it: the recorded store is read here, at
// the boundary, and handed to the shells as a plain path (`HostServices.pnpmStoreDir`, which
// `@pivot/coding-tools`' `shellEnv` turns into `pnpm_config_store_dir`).
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const MANIFEST = join("node_modules", ".modules.yaml");

// pnpm 11.8.0 writes this manifest as JSON, under a `.yaml` name; a YAML document would name the same key on its own
// line. Both forms are read: a form this cannot parse would name no store, leave pnpm on its own default, and bring back
// the failure silently, with every test that only checks the environment still green.
function storeDirIn(text: string): unknown {
  try {
    const manifest: unknown = JSON.parse(text);
    return typeof manifest === "object" && manifest !== null ? (manifest as { storeDir?: unknown }).storeDir : undefined;
  } catch {
    return /^storeDir:[ \t]*(.+)$/m.exec(text)?.[1]?.trim().replace(/^["']|["']$/g, "");
  }
}

// A tree installed by another manager has no manifest, and a relative storeDir would resolve against the worktree a
// shell runs in rather than name a store: both return nothing, and pnpm resolves its own, as every shell did before this
// existed.
export function pnpmStoreDirOf(root: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(join(root, MANIFEST), "utf8");
  } catch {
    return undefined;
  }
  const dir = storeDirIn(text);
  return typeof dir === "string" && isAbsolute(dir) ? dir : undefined;
}
