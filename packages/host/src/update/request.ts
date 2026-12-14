// Persist one approval across the child-to-supervisor handoff and tab reconnects.
import { randomUUID } from "node:crypto";
import { lstat, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Only client-generated UUIDs may name an approval. */
export const requestIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
/** The public progress record never carries a path or command output. */
export interface DevRequest {
  readonly requestId: string;
  readonly base: string;
  readonly target: string;
  readonly at: number;
  readonly stage: "checking" | "installing" | "building" | "waiting" | "handover" | "verifying" | "complete" | "failed" | "canceled";
  readonly safe: string;
  readonly claimed?: true;
  readonly waiting?: string;
  readonly failure?: { stage: DevRequest["stage"]; recovery: string };
  readonly generation?: number;
}

/** A terminal request cannot be used as consent to run again. */
export function finished(request: DevRequest): boolean {
  return ["complete", "failed", "canceled"].includes(request.stage);
}

async function optional(path: string) {
  return lstat(path).then((stat) => {
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("invalid request file");
    return readFile(path, "utf8");
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

/** Recover an exact request, or the instance's latest when a new tab opens. */
export async function readRequest(root: string, id?: string): Promise<DevRequest | undefined> {
  const key = id ?? await optional(join(root, "latest"));
  if (!key || !requestIdPattern.test(key)) return;
  const text = await optional(join(root, `${key}.json`));
  if (!text) return;
  const request: DevRequest = JSON.parse(text);
  if (request.requestId !== key) throw new Error("invalid request record");
  return request;
}

/** Replace a private journal entry without exposing partial JSON. */
export async function atomic(root: string, name: string, text: string) {
  const temp = join(root, `${randomUUID()}.tmp`);
  await writeFile(temp, text, { mode: 0o600, flag: "wx" });
  await rename(temp, join(root, name));
}

/** Write the request before advertising its ID to a new tab. */
export async function saveRequest(root: string, request: DevRequest) {
  if (!requestIdPattern.test(request.requestId)) throw new Error("invalid request ID");
  await atomic(root, `${request.requestId}.json`, JSON.stringify(request));
  if (await optional(join(root, "latest")) !== request.requestId) await atomic(root, "latest", request.requestId);
}

/** A respawn has no preparation task. Only a supervisor restart also ends transfers. */
export async function interruptUpdate(root: string, owner: "child" | "supervisor") {
  const request = await readRequest(root);
  if (!request || finished(request)) return;
  if (owner === "child" && (request.stage === "verifying" || (request.stage === "handover" && request.claimed))) return;
  await saveRequest(root, failed(request, "재시작으로 중단 · 다시 확인하세요"));
}

/** Preserve the last safe revision and the step that stopped. */
export function failed(request: DevRequest, recovery = "기존 버전 유지"): DevRequest {
  return { ...request, stage: "failed", failure: { stage: request.stage, recovery } };
}
