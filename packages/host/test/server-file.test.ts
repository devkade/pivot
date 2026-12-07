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
  const server = await startHostServer({
    core: () => coreAt(workingDir),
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

const filePath = (path: string): string => `/api/tickets/T1/file?path=${encodeURIComponent(path)}`;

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
