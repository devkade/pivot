// Ticket file resolution: every valid relative path stays inside the Ticket's own directory, canonical root wins a
// collision, and the recorded working directory and workspace worktree are owner-scoped legacy roots only.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TicketWorkspace } from "../src/options.ts";
import { resolveTicketFile, ticketDirectoryOf, worktreeDirectoryOf, type TicketFileRoots } from "../src/ticket-files.ts";

const workspace = { root: "/src/pivot", branch: "pivot/t-1", base: null } as const satisfies TicketWorkspace;

async function fixture(): Promise<{ root: string; ticketDir: string; worktree: string; outside: string; sibling: string; cleanup: () => Promise<void> }> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "pivot-ticket-files-")));
  const ticketDir = join(base, "T1");
  const worktree = join(ticketDir, "pivot");
  const outside = join(base, "outside");
  const sibling = join(base, "T2");
  await mkdir(join(ticketDir, "shots"), { recursive: true });
  await mkdir(join(worktree, ".scratch"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await mkdir(sibling, { recursive: true });
  await writeFile(join(ticketDir, "shots", "canonical.png"), "canonical");
  await writeFile(join(worktree, ".scratch", "legacy.png"), "legacy");
  await writeFile(join(ticketDir, "same.txt"), "ticket-root");
  await writeFile(join(worktree, "same.txt"), "worktree");
  await writeFile(join(worktree, "only-worktree.txt"), "worktree-only");
  await writeFile(join(outside, "secret.png"), "secret");
  await writeFile(join(sibling, "secret.png"), "sibling");
  await symlink(join(outside, "secret.png"), join(ticketDir, "escape.png"));
  await symlink(join(sibling, "secret.png"), join(ticketDir, "sibling.png"));
  await symlink(join(worktree, ".scratch", "legacy.png"), join(ticketDir, "inside-link.png"));
  await symlink(join(outside, "secret.png"), join(worktree, "worktree-escape.txt"));
  return { root: base, ticketDir, worktree, outside, sibling, cleanup: () => rm(base, { recursive: true, force: true }) };
}

test("a git Ticket resolves its own directory first, and legacy worktree paths inside it", async () => {
  const { ticketDir, worktree, cleanup } = await fixture();
  try {
    const roots: TicketFileRoots = { ticketDir, workingDir: worktree, worktreeDir: worktree };
    const canonical = resolveTicketFile(roots, "shots/canonical.png");
    assert.equal(canonical.ok, true);
    assert.equal(canonical.ok && canonical.file, join(ticketDir, "shots", "canonical.png"));
    assert.equal(canonical.ok && canonical.root, ticketDir);

    const legacy = resolveTicketFile(roots, ".scratch/legacy.png");
    assert.equal(legacy.ok, true);
    assert.equal(legacy.ok && legacy.file, join(worktree, ".scratch", "legacy.png"));
    assert.equal(legacy.ok && legacy.root, worktree);

    const worktreeOnly = resolveTicketFile(roots, "only-worktree.txt");
    assert.equal(worktreeOnly.ok, true);
    assert.equal(worktreeOnly.ok && worktreeOnly.file, join(worktree, "only-worktree.txt"));

    const collision = resolveTicketFile(roots, "same.txt");
    assert.equal(collision.ok, true);
    assert.equal(collision.ok && collision.file, join(ticketDir, "same.txt"), "the canonical Ticket directory wins a path collision");
  } finally {
    await cleanup();
  }
});

test("a reverse legacy Ticket whose working folder is the Ticket directory still resolves its worktree", async () => {
  const { ticketDir, worktree, cleanup } = await fixture();
  try {
    const resolved = resolveTicketFile({ ticketDir, workingDir: ticketDir, worktreeDir: worktree }, ".scratch/legacy.png");
    assert.equal(resolved.ok, true);
    assert.equal(resolved.ok && resolved.file, join(worktree, ".scratch", "legacy.png"));
  } finally {
    await cleanup();
  }
});

test("without a Ticket directory the recorded working folder is the boundary, as an older host provides it", async () => {
  const { ticketDir, worktree, cleanup } = await fixture();
  try {
    const resolved = resolveTicketFile({ workingDir: ticketDir }, "shots/canonical.png");
    assert.equal(resolved.ok, true);
    assert.equal(resolved.ok && resolved.file, join(ticketDir, "shots", "canonical.png"));
    const escaped = resolveTicketFile({ workingDir: ticketDir }, "escape.png");
    assert.deepEqual(escaped, { ok: false, code: "forbidden", message: "path may not leave the Ticket's folder" });
    const missing = resolveTicketFile({ workingDir: worktree }, "shots/canonical.png");
    assert.deepEqual(missing, { ok: false, code: "not_found", message: "no file shots/canonical.png in this Ticket's folder" });
  } finally {
    await cleanup();
  }
});

test("missing files, directories, traversal, absolute paths and symlinks outside the Ticket directory are refused", async () => {
  const { root, ticketDir, worktree, outside, cleanup } = await fixture();
  try {
    const roots: TicketFileRoots = { ticketDir, workingDir: worktree, worktreeDir: worktree };
    assert.deepEqual(resolveTicketFile(roots, "missing.png"), { ok: false, code: "not_found", message: "no file missing.png in this Ticket's folder" });
    assert.deepEqual(resolveTicketFile(roots, "shots"), { ok: false, code: "invalid_input", message: "shots is not a file" });
    for (const path of ["../outside/secret.png", "../T2/secret.png", "shots/../../outside/secret.png"]) {
      assert.deepEqual(resolveTicketFile(roots, path), { ok: false, code: "invalid_input", message: "file path must stay inside the Ticket's folder" }, path);
    }
    for (const path of ["/etc/passwd", "C:\\Windows\\x.png"]) {
      assert.deepEqual(resolveTicketFile(roots, path), { ok: false, code: "invalid_input", message: "file path must be relative to the Ticket's folder" }, path);
    }
    assert.deepEqual(resolveTicketFile(roots, "a\0b.png"), { ok: false, code: "invalid_input", message: "file path contains a NUL" });
    assert.deepEqual(resolveTicketFile(roots, ""), { ok: false, code: "invalid_input", message: "file path must not be empty" });
    for (const path of ["escape.png", "sibling.png", "worktree-escape.txt"]) {
      assert.deepEqual(resolveTicketFile(roots, path), { ok: false, code: "forbidden", message: "path may not leave the Ticket's folder" }, path);
    }
    const insideLink = resolveTicketFile(roots, "inside-link.png");
    assert.equal(insideLink.ok, true);
    assert.equal(insideLink.ok && insideLink.file, join(worktree, ".scratch", "legacy.png"), "a symlink to a file inside the Ticket directory is allowed");

    const outsideRoots: TicketFileRoots = { ticketDir, workingDir: outside, worktreeDir: outside };
    assert.equal(resolveTicketFile(outsideRoots, "secret.png").ok, false, "a working folder outside the Ticket directory is never a root");
    assert.equal(resolveTicketFile({ ticketDir: join(root, "gone") }, "x.png").ok, false);
    assert.equal(resolveTicketFile({}, "x.png").ok, false);
  } finally {
    await cleanup();
  }
});

test("Ticket and worktree directories derive from the work root and repository name", () => {
  assert.equal(ticketDirectoryOf("/work", "T1"), join("/work", "T1"));
  assert.equal(worktreeDirectoryOf("/work/T1", workspace), join("/work/T1", "pivot"));
  assert.equal(worktreeDirectoryOf("/work/T1", undefined), undefined);
});
