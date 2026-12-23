// #694: which files the work already in flight changes, so two Tickets that change one file find out early. A brief
// names the files its Ticket expects to change; `create_ticket` warns when another open Ticket's branch or an open pull
// request already changes one of them, and an Executor about to merge asks `check_overlap` for the same comparison
// against its own branch. Shared paths and unavailable PR reads are advisory and never block either call.
import { CTX } from "./ctx.ts";
import { TicketRecordDoc } from "./docs.ts";
import type { ChangedFiles, TicketWorkspace } from "./options.ts";
import type { Runtime } from "./runtime-context.ts";
import { allTicketsRead, findTicketRead, inputOf, isEnded } from "./ticket-lookup.ts";

/** One piece of open work in a repository: another Ticket (T-375) or an open pull request (PR #728), and the files it changes. */
export interface InFlight {
  readonly name: string;
  readonly files: readonly string[];
}

/** One file another piece of work changes that this one names too, and the names of the work that changes it. */
export interface SharedFile {
  readonly file: string;
  readonly work: readonly string[];
}

// A token that names a repository path: at least one `/` between path words, or a bare file name with an extension of
// two or more characters (`tools.ts`, `package.json`). Prose, numbers and versions are none of these.
const PATHLIKE = /^[\w.@~+-]+(?:\/[\w.@*~+-]+)+\/?$/u;
const BARE_FILE = /^[\w.@~+-]+\.[A-Za-z][\w]{1,}$/u;

/**
 * The repository paths a brief names, in the order they appear and without repeats: `packages/core/src/tools.ts`,
 * `docs/environments.md`, `extensions/schedule/**`, or a bare file name such as `tools.ts`, which matches a changed file
 * by its last segment. Only a backticked, quoted or plain token is read; prose is not scanned for words that happen to
 * look like files.
 */
export function pathsIn(text: string): readonly string[] {
  const found: string[] = [];
  for (const raw of text.split(/[\s,;()[\]{}"'`<>]+/u)) {
    const token = raw.replace(/[.,:;!?]+$/u, "").replace(/#.*$/u, "");
    if (token === "" || token.includes("://") || token.startsWith("/") || token.startsWith("-") || !/[A-Za-z_]/u.test(token)) continue;
    if (!PATHLIKE.test(token) && !BARE_FILE.test(token)) continue;
    if (!found.includes(token)) found.push(token);
  }
  return found;
}

// A declared path or prefix, without the leading `./`, the trailing `/` or a trailing `/**` that only says "under it".
function clean(path: string): string {
  return path.replace(/^\.\//, "").replace(/\/+$/, "").replace(/\/\*\*$/, "");
}

function escaped(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function segment(pattern: string, text: string): boolean {
  const source = pattern.split(/(\*|\?)/).map((piece) => (piece === "*" ? ".*" : piece === "?" ? "." : escaped(piece))).join("");
  return new RegExp(`^${source}$`, "u").test(text);
}

// `**` spans whole path segments, `*` and `?` stay inside one, the way `.gitignore` and a shell read them.
function globbed(pattern: string, path: string): boolean {
  const parts = pattern.split("/");
  const fileParts = path.split("/");
  const walk = (i: number, j: number): boolean => {
    if (i === parts.length) return j === fileParts.length;
    const part = parts[i] ?? "";
    if (part === "**") return walk(i + 1, j) || (j < fileParts.length && walk(i, j + 1));
    const name = fileParts[j];
    return name !== undefined && segment(part, name) && walk(i + 1, j + 1);
  };
  return walk(0, 0);
}

/** Whether a path a brief or a branch names covers `file`: the same path, a directory holding it, a glob, or (for a bare file name) any changed file with that last segment. */
export function matches(declared: string, file: string): boolean {
  const want = clean(declared);
  if (want === "" || file === "") return false;
  if (!want.includes("/")) return file === want || file.endsWith(`/${want}`);
  if (/[*?]/u.test(want)) return globbed(want, file);
  return file === want || file.startsWith(`${want}/`);
}

function workOrder(name: string): readonly [number, number] {
  const ticket = /^T-(\d+)$/u.exec(name);
  if (ticket !== null) return [0, Number(ticket[1])];
  const pull = /^PR #(\d+)$/u.exec(name);
  if (pull !== null) return [1, Number(pull[1])];
  return [2, 0];
}

const compareWork = (a: string, b: string): number => {
  const [aRank, aNumber] = workOrder(a);
  const [bRank, bNumber] = workOrder(b);
  return aRank - bRank || aNumber - bNumber || a.localeCompare(b);
};

/**
 * The files the other work changes that `mine` names too, one entry per file in path order. `mine` holds exact paths (a
 * branch's own files) or the paths, directories and globs a brief declares (`pathsIn`); `others` is what a check read
 * from the repository.
 */
export function sharedFiles(mine: readonly string[], others: readonly InFlight[]): readonly SharedFile[] {
  const shared = new Map<string, Set<string>>();
  for (const other of others) {
    for (const file of other.files) {
      if (!mine.some((path) => matches(path, file))) continue;
      const work = shared.get(file) ?? new Set<string>();
      work.add(other.name);
      shared.set(file, work);
    }
  }
  return [...shared]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, work]) => ({ file, work: [...work].sort(compareWork) }));
}

const listOf = (shared: readonly SharedFile[]): string => shared.map(({ file, work }) => `${file} (${work.join(", ")})`).join("; ");

// The files of `workspace`'s branch: its committed ones against its base plus the uncommitted ones in its worktree,
// which the host reads from git (cached per branch head there, so an unchanged branch is diffed once). Undefined: the
// branch has no commit yet, or no host git to ask.
async function changedFilesOf(rt: Runtime, workspace: TicketWorkspace, worktree: string | undefined): Promise<readonly string[] | undefined> {
  const changedFiles = rt.options.workspaces?.changedFiles;
  if (changedFiles === undefined) return undefined;
  let answer: ChangedFiles | null;
  try {
    answer = await changedFiles.call(rt.options.workspaces, { ...workspace, ...(worktree === undefined ? {} : { worktree }) });
  } catch {
    return undefined;
  }
  if (answer === null || answer.head === "") return undefined;
  return [...new Set([...answer.committed, ...answer.uncommitted])].sort();
}

// Every other piece of open work in `root` that has files: the open Tickets whose branch is of this repository, and the
// open pull requests of it. Prefer the Ticket for paths seen locally, but its PR can be ahead of the checkout.
async function inFlight(rt: Runtime, root: string, except: { readonly ticketId?: string; readonly branch?: string }): Promise<{ work: InFlight[]; warning: string }> {
  const workspaces = rt.options.workspaces;
  const found: InFlight[] = [];
  const localByBranch = new Map<string, Set<string>>();
  for (const { record } of await allTicketsRead(rt.harness)) {
    if (isEnded(record)) continue;
    const input = inputOf(record);
    if (input.ticketId === except.ticketId) continue;
    const workspace = input.workspace;
    if (workspace === undefined || workspace.root !== root) continue;
    const doc = await rt.harness.snapshot(TicketRecordDoc, input.ticketId, CTX);
    const files = await changedFilesOf(rt, workspace, doc?.workingDir);
    if (files === undefined || files.length === 0) continue;
    const local = localByBranch.get(workspace.branch) ?? new Set<string>();
    for (const file of files) local.add(file);
    localByBranch.set(workspace.branch, local);
    found.push({ name: doc?.number === undefined ? input.ticketId : `T-${doc.number}`, files });
  }
  const pulls = await workspaces?.openPulls?.({ root }).catch(() => null);
  if (pulls == null) return { work: found, warning: "warning: open pull requests could not be checked. Retry check_overlap before merging." };
  for (const pull of pulls) {
    if (pull.branch === except.branch) continue;
    const local = localByBranch.get(pull.branch);
    const files = pull.files.filter((file) => !local?.has(file));
    if (files.length === 0) continue;
    found.push({ name: `PR #${pull.number}`, files });
  }
  return { work: found, warning: "" };
}

/** Advisory warnings for the files named in a new Ticket's brief. */
export async function briefOverlap(rt: Runtime, asked: { readonly ticketId: string; readonly branch?: string; readonly root: string; readonly brief: string }): Promise<string> {
  const declared = pathsIn(asked.brief);
  if (declared.length === 0) return "";
  const { work, warning } = await inFlight(rt, asked.root, { ticketId: asked.ticketId, ...(asked.branch === undefined ? {} : { branch: asked.branch }) });
  const shared = sharedFiles(declared, work);
  if (shared.length === 0) return warning;
  return [`warning: other open work already changes files this brief names: ${listOf(shared)}. A shared file is a warning, not a conflict; check with the other Ticket or pull request before editing.`, warning].filter(Boolean).join("\n");
}

/** What `check_overlap` answers for one Ticket: the files its branch changes that another open Ticket or open pull request changes too, read fresh from the repository (each other branch by its head commit, uncommitted work included). */
export async function overlapCheck(rt: Runtime, ticketId: string): Promise<string> {
  const record = await findTicketRead(rt.harness, ticketId);
  const workspace = record === undefined ? undefined : inputOf(record).workspace;
  if (workspace === undefined) return "no workspace: this Ticket changes no repository files, so nothing can overlap";
  if (rt.options.workspaces?.changedFiles === undefined) return "no host git: this Pivot reads no changed files, so nothing can be compared";
  const doc = await rt.harness.snapshot(TicketRecordDoc, ticketId, CTX);
  const mine = await changedFilesOf(rt, workspace, doc?.workingDir);
  if (mine === undefined || mine.length === 0) return "no files changed on this Ticket's branch yet";
  const { work, warning } = await inFlight(rt, workspace.root, { ticketId, branch: workspace.branch });
  const shared = sharedFiles(mine, work);
  if (shared.length === 0) return warning || `no shared files: this Ticket changes ${mine.length} file(s), none of them changed by another open Ticket or pull request`;
  return [`warning: other open work changes files this Ticket also changes: ${listOf(shared)}. A shared file is a warning, not a conflict; review the other change before merging.`, warning].filter(Boolean).join("\n");
}
