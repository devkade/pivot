// The one owner-scoped resolution of Ticket file paths for Report file pictures and the Console file route. A Ticket's
// own directory (<workRoot>/<ticketId>) is the boundary: the Ticket directory itself, the recorded working directory (a
// git worktree for a git Ticket, the Ticket directory otherwise), and the workspace's worktree are candidate roots
// inside it, in that order. A path never climbs out, follows a symlink outside the Ticket's directory, or reaches a
// parent directory or another Ticket; the fallback is only to the Ticket's own worktree when it is inside that boundary.
import { realpathSync, statSync } from "node:fs";
import { basename, join, sep } from "node:path";
import type { TicketWorkspace } from "./options.ts";

/** The directories a Ticket file path may resolve inside; `ticketDir` is the owning boundary when the caller knows it. */
export interface TicketFileRoots {
  /** The Ticket's own directory (`<workRoot>/<ticketId>`): the boundary and the canonical root. */
  readonly ticketDir?: string;
  /** The directory the newest period recorded as the Executor's cwd (its worktree when it has one). */
  readonly workingDir?: string;
  /** The Ticket's workspace worktree directory, when it has a repository, derived inside `ticketDir`. */
  readonly worktreeDir?: string;
}

/** Where a Ticket file path resolved, or why it was refused: host errors and Report admission read the same answer. */
export type TicketFileResolution =
  | { readonly ok: true; readonly file: string; readonly root: string }
  | { readonly ok: false; readonly code: "invalid_input" | "forbidden" | "not_found"; readonly message: string };

/** The Ticket's own directory under a work root: the one stable folder for Report attachments across git and non-git Tickets. */
export function ticketDirectoryOf(workRoot: string, ticketId: string): string {
  return join(workRoot, ticketId);
}

/** The workspace worktree directory inside `ticketDir`: `<ticketDir>/<repository basename>`, as the host prepares it. */
export function worktreeDirectoryOf(ticketDir: string, workspace: TicketWorkspace | undefined): string | undefined {
  return workspace === undefined ? undefined : join(ticketDir, basename(workspace.root));
}

/** Why a relative path cannot name a file in a Ticket's folder, or `undefined` when its shape is allowed. */
export function relativeTicketPathProblem(path: string): string | undefined {
  if (path.includes("\0")) return "file path contains a NUL";
  if (path === "") return "file path must not be empty";
  if (/^[\\/]/.test(path) || /^[A-Za-z]:[\\/]/.test(path)) return "file path must be relative to the Ticket's folder";
  if (path.split(/[\\/]/).includes("..")) return "file path must stay inside the Ticket's folder";
  return undefined;
}

function inside(root: string, target: string): boolean {
  return target === root || target.startsWith(root + sep);
}

function realOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/**
 * Resolve `path` relative to the Ticket's directories, each confined to the Ticket's own directory. The canonical root
 * wins a path collision, then the recorded working directory, then the workspace worktree; a symlink that leaves the
 * Ticket directory is refused rather than tried in another root.
 */
export function resolveTicketFile(roots: TicketFileRoots, path: string): TicketFileResolution {
  const problem = relativeTicketPathProblem(path);
  if (problem !== undefined) return { ok: false, code: "invalid_input", message: problem };
  const boundaryName = roots.ticketDir ?? roots.workingDir;
  if (boundaryName === undefined) return { ok: false, code: "not_found", message: "the Ticket's working folder is gone" };
  const boundary = realOrUndefined(boundaryName);
  if (boundary === undefined) {
    return { ok: false, code: "not_found", message: roots.ticketDir === undefined ? "the Ticket's working folder is gone" : "the Ticket's folder is gone" };
  }
  const candidates: string[] = [boundary];
  if (roots.ticketDir !== undefined) {
    for (const root of [roots.workingDir, roots.worktreeDir]) {
      if (root === undefined) continue;
      const real = realOrUndefined(root);
      if (real !== undefined && real !== boundary && inside(boundary, real) && !candidates.includes(real)) candidates.push(real);
    }
  } else if (roots.workingDir !== undefined) {
    const real = realOrUndefined(roots.workingDir);
    if (real !== undefined && !candidates.includes(real)) candidates.push(real);
  }
  for (const root of candidates) {
    const target = realOrUndefined(join(root, path));
    if (target === undefined) continue;
    if (!inside(boundary, target)) return { ok: false, code: "forbidden", message: "path may not leave the Ticket's folder" };
    let isFile = false;
    try {
      isFile = statSync(target).isFile();
    } catch {
      continue;
    }
    if (!isFile) return { ok: false, code: "invalid_input", message: `${path} is not a file` };
    return { ok: true, file: target, root };
  }
  return { ok: false, code: "not_found", message: `no file ${path} in this Ticket's folder` };
}
