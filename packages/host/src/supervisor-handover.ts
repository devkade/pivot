// The supervisor's recovery copy, handover journal and loopback verification.
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { appendFile, cp, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { join } from "node:path";
import { ACTIVE_PAGE, digest, matchesPage } from "./console-page.ts";
import type { SupervisorDeps } from "./supervisor.ts";

async function request(port: number, host: number, generation: number, path: string): Promise<{ body: Buffer; api: number }> {
  return new Promise((resolve, reject) => {
    const req = get({ host: "127.0.0.1", port, path, agent: false, headers: { host: `127.0.0.1:${host}` }, signal: AbortSignal.timeout(5000) }, (response) => {
      const chunks: Buffer[] = [];
      response.on("error", reject);
      response.on("data", (data) => chunks.push(data));
      response.on("end", () => {
        if (response.statusCode !== 200 || response.headers["x-pivot-generation"] !== String(generation)) reject(new Error(`wrong generation or status for ${path}`));
        else resolve({ body: Buffer.concat(chunks), api: Number(response.headers["x-pivot-contract"]) });
      });
    });
    req.on("error", reject);
  });
}

/** Check a generation's API and the exact Console it serves through either listener. */
export async function probeGeneration(endpoint: number, port: number, generation: number, root: string) {
  const [{ body: health }, { body: asset }, expected] = await Promise.all([
    request(endpoint, port, generation, "/api/health"),
    request(endpoint, port, generation, "/app.js"),
    readFile(join(root, "packages/console/dist/app.js")),
  ]);
  if (!Array.isArray(JSON.parse(health.toString()).entries)) throw new Error("invalid health reply");
  if (!asset.length || !asset.equals(expected)) throw new Error("wrong Console bundle");
}

// Keep a private executable before the watcher can observe the next edit. Relative
// workspace and pnpm links must continue to resolve inside this copy.
async function preserve(repo: string, parent: string, version: string, previous?: string) {
  const root = await mkdtemp(join(parent, "generation-"));
  try {
    const manifests = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"];
    // The private pnpm store stays with the rollback copy until activation. Only
    // transfer it when both installations and their workspace inputs agree.
    const reuse = !!previous && (await Promise.all([...manifests, "node_modules/.pnpm/lock.yaml"].map(async (file) => {
      const [before, after] = await Promise.all([previous, repo].map((dir) => readFile(join(dir, file)).catch(() => undefined)));
      return before && after && before.equals(after);
    }))).every(Boolean);
    const inputs = ["packages", "extensions", ...manifests];
    if (!reuse) inputs.push("node_modules");
    const flags = process.platform === "darwin" ? ["-cR"] : ["-R", "--reflink=auto"];
    await promisify(execFile)("cp", [...flags, ...inputs, root], { cwd: repo });
    await writeFile(join(root, "generation.json"), JSON.stringify({ version }), { flag: "wx" });
    return { root, version, reuse, extensionVersion: await extensionDigest(root) };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

async function extensionDigest(root: string) {
  const sources: string[] = [];
  for (const name of await readdir(join(root, "extensions"))) {
    const dir = join(root, "extensions", name, "src");
    const files = await readdir(dir, { recursive: true, withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      return [];
    });
    for (const file of files) if (file.isFile()) sources.push(join(file.parentPath, file.name));
  }
  const hashes = await Promise.all(sources.sort().map(async (file) => [file.slice(root.length), digest(await readFile(file))]));
  return digest(JSON.stringify(hashes));
}

/** Preserve the current executable and verify both paths before another generation takes work. */
export async function handoverFiles(repo: string, parent: string, version: string, port: number | undefined, checkout = repo, onJournalError?: (line: string) => void) {
  let previous = await preserve(repo, parent, version);
  let source = repo;
  let live = repo;
  let requestId = "";
  // When this swap's first phase was recorded: each journal line's `elapsedMs` is measured from it.
  let startedAt = Date.now();
  let saved: typeof previous | undefined;
  let keep = false;
  let preparing: { copy: Promise<typeof previous>; taken: boolean } | undefined;
  const ui = async (root: string) => port === undefined ? null : digest(await readFile(join(root, "packages/console/dist/app.js")));
  const handover: NonNullable<SupervisorDeps["handover"]> & { close(): Promise<void>; stage(target: string): () => Promise<void> } = {
    stage(target) {
      const copy = preserve(checkout, parent, target, previous.root);
      const entry = { copy, taken: false };
      preparing = entry;
      // The gate can still fail. Join the copy at drain or retire it on discard.
      void copy.catch(() => undefined);
      return async () => {
        if (entry.taken) return;
        if (preparing === entry) preparing = undefined;
        const unused = await copy.catch(() => undefined);
        if (unused) await rm(unused.root, { recursive: true, force: true });
      };
    },
    async close() {
      if (!keep) await rm(previous.root, { recursive: true, force: true });
    },
    get backup() { return previous.root; },
    get version() { return previous.version; },
    async refresh(extensions, from = live) {
      for (const dir of ["extensions", "packages/console/dist"]) {
        if (dir === "extensions" ? !extensions : port === undefined) continue;
        const path = join(previous.root, dir);
        const temp = await mkdtemp(join(previous.root, ".refresh-"));
        await cp(join(dir === "extensions" ? from : live, dir), temp, { recursive: true, verbatimSymlinks: true });
        await rename(path, `${temp}.old`);
        await rename(temp, path);
        await rm(`${temp}.old`, { recursive: true, force: true });
      }
      if (extensions) previous.extensionVersion = await extensionDigest(previous.root);
    },
    async record(stage, generation, gate, failure) {
      keep = stage !== "active" && stage !== "cancelled";
      if (stage === "preparing") {
        requestId = gate.requestId ?? randomUUID();
        source = gate.source ?? checkout;
        startedAt = Date.now();
      }
      const target = gate.target ?? previous.version;
      if (stage === "draining") {
        if (preparing) {
          const entry = preparing;
          preparing = undefined;
          saved = await entry.copy;
          entry.taken = true;
        } else saved = await preserve(source, parent, target, previous.root);
        if (saved.version !== target) throw new Error("rollback copy target changed");
      }
      if (stage === "routing" && saved && port !== undefined) {
        const assets = "packages/console/dist";
        const destination = join(saved.root, assets);
        if (!gate.pageHashes || !await matchesPage(destination, gate.pageHashes)) await cp(join(source, assets), destination, { recursive: true });
      }
      const candidate = stage === "routing" || stage === "active";
      const active = candidate && saved ? saved : previous;
      const record = {
        requestId, target, time: Date.now(), stage, previousRoot: previous.root, candidateRoot: source,
        generation, uiDigest: await ui(active.root), extensionVersion: active.extensionVersion,
        uiVersion: port === undefined ? null : await readFile(join(active.root, "packages/console/dist", ACTIVE_PAGE), "utf8").catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        }),
        failure: failure ?? null,
      };
      const temp = join(parent, `${randomUUID()}.tmp`);
      await writeFile(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
      await rename(temp, join(parent, "handover.json"));
      // #695: handover.json holds only the newest stage, so a stalled swap had to be rebuilt from log lines. Every stage
      // also goes to an append-only journal: the swap it belongs to, when it landed, how long after the swap started,
      // which generations it moved between and why it stopped when it did. Ids, durations and a bounded failure line.
      const line = {
        swap: requestId,
        stage,
        at: record.time,
        elapsedMs: record.time - startedAt,
        generation,
        candidate: target,
        previous: previous.version,
        ...(failure === undefined ? {} : { failure: failure.slice(0, 300) }),
      };
      // #731: the journal is diagnostic. Its append is reported on its own and the stage record stands, so a full disk
      // or a bad journal path never turns a recorded handover into a failed one or stops the rotation below.
      try {
        await appendFile(join(parent, "handover-journal.jsonl"), `${JSON.stringify(line)}\n`, { mode: 0o600 });
      } catch (error) {
        onJournalError?.(`pivot-supervisor: handover journal append failed at ${stage}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (saved && (stage === "active" || stage === "restored" || stage === "cancelled")) {
        const retired = candidate ? previous : saved;
        if (candidate && saved.reuse) await rename(join(retired.root, "node_modules"), join(saved.root, "node_modules"));
        if (candidate) live = source;
        else if (stage === "restored") live = previous.root;
        previous = active;
        saved = undefined;
        await rm(retired.root, { recursive: true, force: true });
      }
    },
    async compatible(privatePort, generation, [min]) {
      if (port === undefined) return true;
      if (!privatePort) return false;
      const { api } = await request(privatePort, port, generation, "/app.js");
      return min <= api;
    },
    async probe(privatePort, publicPath, recovery, generation) {
      if (privatePort === null && port === undefined) return;
      if (!privatePort || !port) throw new Error("candidate server configuration changed");
      const endpoint = publicPath ? port : privatePort;
      const expected = recovery ? previous.root : saved ? (publicPath ? saved.root : source) : live;
      await probeGeneration(endpoint, port, generation, expected);
    },
  };
  return handover;
}
