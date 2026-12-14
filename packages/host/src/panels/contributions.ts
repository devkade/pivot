// Host-owned public projections, target binding and replay protection for person routes.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Panel, PanelSnapshot } from "@pivot/extension-api";
import { ConfigError } from "../config-error.ts";
import { RequestError } from "../server/request-fields.ts";
import { atomic, requestIdPattern } from "../update/request.ts";
import type { UpdateAction, UpdateReply } from "./update-apply.ts";
import type { UpdateState } from "./update-check.ts";
import { entryId, type EntrySettings, type SettingsField } from "@pivot/extension-api";
import { publicSettings } from "../agent-entries.ts";
import { viewChecks } from "../compose.ts";

// A revision must not be an offline oracle for the private settings in the file.
const secret = randomBytes(32);
/** Bind an opaque revision to a private snapshot for the life of this process. */
export function revisionOf(value: unknown): string {
  return createHmac("sha256", secret).update(JSON.stringify(value)).digest("hex");
}

type Property = {
  type?: string; description?: string; default?: unknown; enum?: unknown;
  minimum?: number; maximum?: number; editable?: boolean | "entry";
  writeOnly?: boolean; readOnly?: boolean; format?: string;
};

/** Only an explicit editable annotation (or the bundled allowlist) publishes a schema property. */
export function projectSettings(row: { id: string; package: string; enabled: boolean; scope?: EntrySettings["scope"] }, revision: string,
  schema: { properties?: Record<string, Property>; required?: string[] }, settings: Record<string, unknown>, channels: readonly string[]): EntrySettings {
  const allowed = publicSettings(row.package);
  const fields: SettingsField[] = [];
  const values: Record<string, string | number | boolean> = {};
  for (const [key, property] of Object.entries(schema.properties ?? {})) {
    const { type, description, minimum, maximum, editable } = property;
    if (!description || key === "scope" || property.writeOnly || property.readOnly || property.format === "password" ||
        /credential|password|secret|token|api[-_]?key|path|env|^(__proto__|constructor|prototype)$/i.test(key)) continue;
    if (editable !== true && editable !== "entry" && !allowed.includes(key)) continue;
    const base = { key, description, required: schema.required?.includes(key) ?? false };
    let field: SettingsField;
    if (type === "string" && (editable === "entry" || (allowed.includes(key) && key === "notify"))) {
      if (!channels.length) continue;
      field = { ...base, type: "entry", choices: channels.map(id => entryId(id)) };
    } else if ((type === "string" || type === undefined) && Array.isArray(property.enum)) {
      field = { ...base, type: "enum", choices: property.enum };
    } else if (type === "boolean" || type === "string") field = { ...base, type };
    else if ((type === "number" || type === "integer") && minimum !== undefined && maximum !== undefined) {
      field = { ...base, type: "number", constraints: { minimum, maximum } };
    } else continue;
    if (property.default !== undefined) Object.assign(field, { default: property.default });
    fields.push(field);
    if (Object.hasOwn(settings, key)) values[key] = settings[key] as string | number | boolean;
  }
  const result = { version: "settings/1", entry: entryId(row.id), enabled: row.enabled, revision, fields, values,
    ...(row.scope && { scope: row.scope }), applied: "unchanged" };
  if (!viewChecks.settings(result)) throw new Error("unsupported settings");
  return result;
}

/** A Host binding. A projection only receives facts and can echo an offered reference. */
export interface PanelSource {
  entry: string;
  inputKind: string;
  action?: string;
  read(): Promise<{ facts: PanelSnapshot; target?: { identity: string; run(requestId: string): Promise<boolean> } }>;
}

/** Bind an update to the exact checkout range or release pin the Host checked. */
export function updateSource(entry: string, read: () => Promise<UpdateState>, act: (action: UpdateAction) => Promise<UpdateReply>): PanelSource {
  return { entry, inputKind: "update", action: "apply", async read() {
    const state = await read();
    const base = state.versions.installed?.commit;
    const target = state.versions.newest?.commit;
    const facts = { channel: state.channel, behind: state.behind, blocked: !!(state.block || state.releaseBlocked || state.problem) };
    if (facts.blocked) return { facts };
    if (state.kind === "release") {
      const { tag, pin } = state.versions.newest ?? {};
      if (!tag || !pin || state.restartNeeded) return { facts };
      return { facts: { ...facts, tag }, target: { identity: pin, run: async () => (await act({ kind: "release-v1", pin })).result === "started" } };
    }
    if (state.kind !== "checkout" || !base || !target || !state.behind) return { facts };
    return { facts: { ...facts, base, target }, target: { identity: `${base}:${target}:${state.devUpdate ?? 1}`,
      run: async requestId => (await act(state.devUpdate === 2 ? { kind: "dev-v2", base, target, requestId } : { kind: "apply", base, target })).result === "started" } };
  } };
}

/** Read delivery preferences and bind disablement to this entry revision. */
export function notificationSource(entry: string, settingsFor: (id: string, edit?: unknown) => Promise<EntrySettings>): PanelSource {
  return { entry, inputKind: "notifications", action: "disable", async read() {
    const settings = await settingsFor(entry);
    if (!settings.enabled) throw new RequestError("not_found", "notifications unavailable");
    return { facts: { browser: settings.values.browser !== false, mac: settings.values.mac === true },
      target: { identity: settings.revision, async run() {
        const saved = await settingsFor(entry, { version: "settings/1", entry, revision: settings.revision, enabled: false });
        return !saved.enabled;
      } } };
  } };
}

/** Keep the admitted generation alive through the optional operation. */
export type PinnedPanel = (entry: string, key: string,
  read: (entry: string, kind: string) => Promise<{ revision: string; facts: PanelSnapshot }>,
  consume?: (panel: Panel) => Promise<void>) => Promise<Panel | undefined>;

type Operation = { entry: string; key: string } & ({ kind: "panel" } | { kind: "intent-status"; requestId: string } | { kind: "approve" | "request"; body: Record<string, unknown> });
const conflict = () => new RequestError("conflict", "read the current panel and request status");
const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

/** Reproject under the same admission barrier before approval and execution. Never persist a bearer reference. */
export function createContributions(sources: readonly PanelSource[], directory: string, pin: PinnedPanel, generation: () => number) {
  const instance = randomBytes(16).toString("hex");
  const bindings = new Map<string, PanelSource>();
  const handlers = new Set<string>();
  const approvals = new Map<string, string>();
  for (const source of sources) {
    const key = `${source.entry}:${source.inputKind}`;
    const handler = `${source.entry}:${source.action}`;
    if (bindings.has(key) || (source.action && handlers.has(handler))) throw new ConfigError("invalid", "duplicate panel source or intent handler");
    bindings.set(key, { ...source });
    if (source.action) handlers.add(handler);
  }
  return async (person: string, operation: Operation) => {
    const { entry, key, kind } = operation;
    const body = "body" in operation ? operation.body : undefined;
    const requestId = kind === "intent-status" ? operation.requestId : body?.requestId;
    if (kind !== "panel" && (typeof requestId !== "string" || !requestIdPattern.test(requestId))) throw new RequestError("invalid_input", "invalid requestId");
    const name = digest([person, requestId]);
    const fingerprint = digest([entry, key, body?.version, body?.entry, body?.revision, body?.id, body?.targetRef]);
    const scope = digest([entry, key]);
    if (kind !== "panel") {
      if (body && Object.keys(body).some(k => !["version", "entry", "revision", "id", "targetRef", "requestId"].includes(k))) throw new RequestError("invalid_input", "unexpected intent field");
      const record = await readFile(join(directory, name), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (record !== undefined) {
        const [owner, saved, status] = record.split(" ");
        if (owner !== scope || !status || !["pending", "accepted", "refused"].includes(status)) throw conflict();
        if (kind !== "intent-status" && (saved !== fingerprint || kind !== "request")) throw conflict();
        return { status };
      }
      if (kind === "intent-status") throw new RequestError("not_found", "unknown request");
    }
    let offered: { id: string; targetRef: string; run(requestId: string): Promise<boolean> } | undefined;
    let status: string | undefined;
    const panel = await pin(entry, key, async (owner, inputKind) => {
      const source = bindings.get(`${owner}:${inputKind}`);
      if (!source) throw new RequestError("not_found", "unknown panel source");
      const { facts, target } = await source.read();
      const revision = revisionOf([instance, generation(), owner, key, inputKind, facts, target?.identity]);
      if (!source.action || !target) return { revision, facts };
      const targetRef = revisionOf([person, revision, source.action]);
      offered = { id: source.action, targetRef, run: target.run };
      return { revision, facts: { ...facts, targetRef } };
    }, async current => {
      if (current.intents.some(ref => ref.id !== offered?.id || ref.targetRef !== offered.targetRef)) throw new RequestError("forbidden", "unissued intent");
      if (!body) return;
      if (!offered || !viewChecks.intent(body, current)) throw conflict();
      if (kind === "approve") {
        if (approvals.has(name) && approvals.get(name) !== fingerprint) throw conflict();
        const oldest = approvals.keys().next().value;
        if (approvals.size >= 1024 && oldest !== undefined) approvals.delete(oldest);
        approvals.set(name, fingerprint);
        status = "approved";
        return;
      }
      if (approvals.get(name) !== fingerprint) throw new RequestError("forbidden", "approval required");
      approvals.delete(name);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      // An interrupted claim remains pending until reconciled. Another generation cannot run it again.
      await writeFile(join(directory, name), `${scope} ${fingerprint} pending`, { flag: "wx", mode: 0o600, flush: true }).catch(() => { throw conflict(); });
      status = await offered.run(body.requestId) ? "accepted" : "refused";
      await atomic(directory, name, `${scope} ${fingerprint} ${status}`);
    });
    if (!panel) throw new RequestError("not_found", "unknown panel");
    return status ? { status } : panel;
  };
}
