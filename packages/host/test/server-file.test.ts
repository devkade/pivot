// One file a Report names, read through the host's route: inside the Ticket's working folder only, bounded, and never
// followed through a symlink that leaves it.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Models } from "@earendil-works/pi-ai";
import type { ConsoleCore } from "@pivot/core";
import { startHostServer, type HostServer } from "../src/server/index.ts";
import { type Answer, loopback, send } from "./kit.ts";

const noModels = (): Models => ({ getAvailable: async () => [], getModel: () => undefined }) as unknown as Models;

function coreAt(workingDir: string): ConsoleCore {
  return {
    read: async (query: { kind: string; ticketId?: string }) => {
      if (query.kind === "ticket") return query.ticketId === "T1" ? { ticketId: "T1", workingDir } : undefined;
      return undefined;
    },
  } as unknown as ConsoleCore;
}

async function withServer(workingDir: string, body: (server: HostServer) => Promise<void>): Promise<void> {
  await withCore(coreAt(workingDir), workingDir, body);
}

async function withCore(core: ConsoleCore, ticketFileRoot: string, body: (server: HostServer) => Promise<void>): Promise<void> {
  const server = await startHostServer({
    core: () => core,
    ticketFileRoot,
    models: noModels,
    identity: { instance: "test", home: "~", defaultHome: true },
    door: { kind: "loopback", port: 0 },
  });
  try {
    await body(server);
  } finally {
    await server.close();
  }
}

function coreFor(views: Readonly<Record<string, unknown>>): ConsoleCore {
  return {
    read: async (query: { kind: string; ticketId?: string }) => (query.kind === "ticket" && query.ticketId !== undefined ? views[query.ticketId] : undefined),
  } as unknown as ConsoleCore;
}

const filePath = (path: string): string => `/api/tickets/T1/file?path=${encodeURIComponent(path)}`;

test("Main reads absolute ticket-tree paths with the same confinement and byte limits as Reports", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-main-file-"));
  const tickets = join(root, "tickets");
  const shot = join(tickets, "T1", "shots", "shot.png");
  await mkdir(join(tickets, "T1", "shots"), { recursive: true });
  await writeFile(shot, "image bytes");
  await writeFile(join(root, "outside.png"), "secret");
  await symlink(join(root, "outside.png"), join(tickets, "escape.png"));
  await writeFile(join(tickets, "large.png"), Buffer.alloc(4 * 1024 * 1024 + 1));
  await writeFile(join(tickets, "large.md"), Buffer.alloc(512 * 1024 + 1));
  try {
    await withServer(tickets, async (server) => {
      const call = (path: string): Promise<Answer> => send(server.port, `/api/main/file?path=${encodeURIComponent(path)}`, { headers: loopback(server) });
      const image = await call(shot);
      assert.equal(image.status, 200);
      assert.equal(bodyOf(image).kind, "image");
      assert.equal(Buffer.from(bodyOf(image).data!, "base64").toString(), "image bytes");
      for (const [path, status] of [
        ["relative.png", 400], [join(root, "outside.png"), 403],
        [`${tickets}/../outside.png`, 400], [`${tickets}-other/shot.png`, 403],
        [join(tickets, "escape.png"), 403], [join(tickets, "missing.png"), 404],
        [join(tickets, "large.png"), 400], [join(tickets, "large.md"), 400],
        [join(tickets, "T1"), 400],
      ] as const) assert.equal((await call(path)).status, status, path);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

type FileBody = { readonly path: string; readonly kind: string; readonly mime: string; readonly text?: string; readonly data?: string };

const bodyOf = (answer: Answer): FileBody => answer.json() as FileBody;
const messageOf = (answer: Answer): string => (answer.json() as { readonly message: string }).message;

test("a file reads by its kind; an image comes back as base64; a missing one says so", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-file-"));
  const ticket = join(root, "ticket");
  await mkdir(ticket);
  await writeFile(join(ticket, "report.html"), "<h1>report</h1>");
  await writeFile(join(ticket, "notes.md"), "# notes");
  await writeFile(join(ticket, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  try {
    await withServer(ticket, async (server) => {
      const call = (path: string): Promise<Answer> => send(server.port, path, { headers: loopback(server) });
      const html = await call(filePath("report.html"));
      assert.equal(html.status, 200);
      assert.deepEqual(bodyOf(html), { path: "report.html", kind: "html", mime: "text/html; charset=utf-8", text: "<h1>report</h1>" });

      const markdown = await call(filePath("notes.md"));
      assert.equal(bodyOf(markdown).kind, "markdown");

      const image = await call(filePath("shot.png"));
      const imageBody = bodyOf(image);
      assert.equal(imageBody.kind, "image");
      assert.equal(imageBody.mime, "image/png");
      assert.equal(Buffer.from(imageBody.data ?? "", "base64").toString("hex"), "89504e47");

      const missing = await call(filePath("absent.html"));
      assert.equal(missing.status, 404);
      assert.match(messageOf(missing), /no file absent\.html/);

      const unknown = await call("/api/tickets/T2/file?path=report.html");
      assert.equal(unknown.status, 404);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("video files are bounded, sniffed and returned as fixed-MIME base64, never as text", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-video-"));
  const mp4 = Buffer.from("000000186674797069736f6d0000000069736f6d6d703432", "hex");
  const webm = Buffer.from("1a45dfa3874282847765626d", "hex");
  const cap = 4 * 1024 * 1024;
  await mkdir(join(root, ".scratch"));
  for (const [path, bytes] of [
    [".scratch/clip.mp4", mp4], ["clip.WEBM", webm],
    ["limit.mp4", Buffer.concat([mp4, Buffer.alloc(cap - mp4.length)])],
    ["over.mp4", Buffer.concat([mp4, Buffer.alloc(cap + 1 - mp4.length)])],
    ["wrong.mp4", webm], ["wrong.webm", mp4], ["text.mp4", Buffer.from("not a movie")],
    ["quicktime.mp4", Buffer.from("0000001466747970717420200000000071742020", "hex")],
    ["avif.mp4", Buffer.from("0000001466747970617669660000000061766966", "hex")],
    ["truncated.mp4", mp4.subarray(0, 16)],
    ["truncated.webm", webm.subarray(0, 10)],
    ["matroska.webm", Buffer.from("1a45dfa38b4282886d6174726f736b61", "hex")],
    ["fake.webm", Buffer.from("1a45dfa3874285847765626d", "hex")],
    ...["mov", "mkv", "avi", "m4v"].map((ext) => [`clip.${ext}`, mp4] as const),
  ] as const) await writeFile(join(root, path), bytes);
  await symlink(join(root, "clip.mov"), join(root, "disguised.mp4"));
  try {
    await withServer(root, async (server) => {
      const call = (path: string): Promise<Answer> => send(server.port, filePath(path), { headers: loopback(server) });
      for (const [path, mime, bytes] of [[".scratch/clip.mp4", "video/mp4", mp4], ["clip.WEBM", "video/webm", webm]] as const) {
        const answer = await call(path);
        assert.equal(answer.status, 200);
        assert.deepEqual(bodyOf(answer), { path, kind: "video", mime, data: bytes.toString("base64") });
      }
      const limit = await call("limit.mp4");
      assert.equal(limit.status, 200, "exactly 4 MiB is accepted");
      assert.equal(Buffer.from(bodyOf(limit).data!, "base64").length, cap);
      const over = await call("over.mp4");
      assert.equal(over.status, 400, "4 MiB plus one byte is refused");
      assert.match(messageOf(over), /4194304 bytes/);
      for (const path of ["wrong.mp4", "wrong.webm", "text.mp4", "quicktime.mp4", "avif.mp4", "truncated.mp4", "truncated.webm", "matroska.webm", "fake.webm"]) {
        const answer = await call(path);
        assert.equal(answer.status, 400, path);
        assert.match(messageOf(answer), /does not match/);
      }
      for (const ext of ["mov", "mkv", "avi", "m4v"]) {
        const answer = await call(`clip.${ext}`);
        assert.equal(answer.status, 400);
        assert.match(messageOf(answer), /unsupported video format/);
      }
      const main = (path: string): Promise<Answer> => send(server.port, `/api/main/file?path=${encodeURIComponent(join(root, path))}`, { headers: loopback(server) });
      assert.deepEqual(bodyOf(await main(".scratch/clip.mp4")), { path: ".scratch/clip.mp4", kind: "video", mime: "video/mp4", data: mp4.toString("base64") });
      assert.equal((await main("clip.mov")).status, 400, "Main's file reader shares the format boundary");
      assert.equal((await call("disguised.mp4")).status, 400, "real target determines the format");
      assert.equal((await call("missing.mp4")).status, 404);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a path that climbs out, is absolute, or follows a symlink outside the folder is refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-file-"));
  const ticket = join(root, "ticket");
  await mkdir(ticket);
  const outside = join(root, "outside.txt");
  await writeFile(outside, "secret");
  await symlink(outside, join(ticket, "escape.txt"));
  try {
    await withServer(ticket, async (server) => {
      const call = (path: string): Promise<Answer> => send(server.port, path, { headers: loopback(server) });
      const climbing = await call(`/api/tickets/T1/file?path=${encodeURIComponent("../outside.txt")}`);
      assert.equal(climbing.status, 400);
      assert.match(messageOf(climbing), /inside/);

      const absolute = await call(`/api/tickets/T1/file?path=${encodeURIComponent(outside)}`);
      assert.equal(absolute.status, 400);

      const escaped = await call(filePath("escape.txt"));
      assert.equal(escaped.status, 403);
      assert.match(messageOf(escaped), /leave/);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a git Ticket reads its own directory and worktree, never its parent files or another Ticket", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-git-file-"));
  const ticketDir = join(root, "T1");
  const worktree = join(ticketDir, "pivot");
  const reverseDir = join(root, "T2");
  const reverseWorktree = join(reverseDir, "pivot");
  await mkdir(join(ticketDir, "shots"), { recursive: true });
  await mkdir(join(worktree, ".scratch"), { recursive: true });
  await mkdir(join(reverseDir, "pivot", ".scratch"), { recursive: true });
  await mkdir(join(root, "T3"), { recursive: true });
  await writeFile(join(ticketDir, "shots", "shot.png"), "ticket root bytes");
  await writeFile(join(worktree, ".scratch", "legacy.png"), "worktree bytes");
  await writeFile(join(ticketDir, "same.txt"), "ticket root wins");
  await writeFile(join(worktree, "same.txt"), "worktree loses");
  await writeFile(join(reverseDir, "pivot", ".scratch", "reverse.png"), "reverse bytes");
  await writeFile(join(root, "parent-secret.png"), "parent secret");
  await writeFile(join(root, "T3", "secret.png"), "other ticket secret");
  await symlink(join(root, "parent-secret.png"), join(ticketDir, "escape.png"));
  await symlink(join(root, "T3", "secret.png"), join(ticketDir, "sibling.png"));
  await symlink(join(worktree, ".scratch", "legacy.png"), join(ticketDir, "inside-link.png"));
  await symlink(join(root, "parent-secret.png"), join(worktree, "worktree-escape.txt"));
  const views = {
    T1: { ticketId: "T1", workingDir: worktree, ticketDir, worktreeDir: worktree },
    T2: { ticketId: "T2", workingDir: reverseDir, ticketDir: reverseDir, worktreeDir: reverseWorktree },
  };
  try {
    await withCore(coreFor(views), root, async (server) => {
      const call = (ticketId: string, path: string): Promise<Answer> => send(server.port, `/api/tickets/${ticketId}/file?path=${encodeURIComponent(path)}`, { headers: loopback(server) });
      const shot = await call("T1", "shots/shot.png");
      assert.equal(shot.status, 200);
      assert.equal(Buffer.from(bodyOf(shot).data ?? "", "base64").toString(), "ticket root bytes");
      const legacy = await call("T1", ".scratch/legacy.png");
      assert.equal(legacy.status, 200);
      assert.equal(Buffer.from(bodyOf(legacy).data ?? "", "base64").toString(), "worktree bytes");
      const reverse = await call("T2", ".scratch/reverse.png");
      assert.equal(reverse.status, 200);
      assert.equal(Buffer.from(bodyOf(reverse).data ?? "", "base64").toString(), "reverse bytes");
      assert.equal(bodyOf(await call("T1", "same.txt")).text, "ticket root wins", "the canonical Ticket directory wins a path collision");
      const link = await call("T1", "inside-link.png");
      assert.equal(link.status, 200, "a symlink to a file inside the Ticket directory resolves");
      assert.equal(Buffer.from(bodyOf(link).data ?? "", "base64").toString(), "worktree bytes");
      const missing = await call("T1", "shots/missing.png");
      assert.equal(missing.status, 404);
      assert.match(messageOf(missing), /no file shots\/missing\.png/);
      for (const path of ["../parent-secret.png", "../T3/secret.png", join(root, "parent-secret.png")]) {
        const refused = await call("T1", path);
        assert.equal(refused.status, 400, path);
        assert.match(messageOf(refused), /inside|relative/, path);
      }
      for (const path of ["escape.png", "sibling.png", "worktree-escape.txt"]) {
        const refused = await call("T1", path);
        assert.equal(refused.status, 403, path);
        assert.match(messageOf(refused), /leave the Ticket's folder/, path);
      }
      assert.equal((await call("T3", "secret.png")).status, 404, "another Ticket's view is not reachable from T1");
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the access read names this instance's ticket file root, so the page can tell a Ticket's path in prose apart", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-work-root-"));
  try {
    await withServer(root, async (server) => {
      const answer = await send(server.port, "/api/access", { headers: loopback(server) });
      assert.equal(answer.status, 200);
      assert.equal((answer.json() as { readonly workRoot?: string }).workRoot, root);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
