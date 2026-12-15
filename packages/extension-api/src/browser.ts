// Live contribution data and pure checks shared by server and browser. Keep this import graph browser-safe.
import { isEntryId, type EntryId } from "./entry.ts";
import { SURFACE_CATALOGS, type SurfaceLimits } from "./surface.ts";

// Live data only. Unknown reads lose the entire contribution, unknown writes have no effect.
const roles = ["group", "prose", "list", "table", "code", "media", "map", "metric"] as const;
const levels = ["ok", "fail", "attention", "consequence", "work", "ownership", "context"] as const;
/** A catalog-local meaning shared by all renderers. */
export interface ViewTerm {
  readonly key: string;
  readonly role: (typeof roles)[number];
  readonly level?: (typeof levels)[number];
  /** Words of other languages with this term's meaning; a prose marker may be written in any of them. */
  readonly aliases?: readonly string[];
}
/** Globally unique vocabulary. The id is opaque and must never be fetched. */
export interface ViewCatalog {
  readonly id: string;
  readonly terms: readonly ViewTerm[];
}
/** An ordered container or a text leaf, addressed within one tree. */
export type ViewNode = { readonly id: string; readonly term: string } & (
  | { readonly text: string; readonly children?: never }
  | { readonly children: readonly string[]; readonly text?: never }
);
/** Replace an unreadable tree as a whole with trusted fallback text. */
export interface SemanticView {
  readonly version: "view/1";
  readonly catalogId: string;
  readonly root: string;
  readonly nodes: readonly ViewNode[];
  readonly fallbackText: string;
}

/** One entry may offer many status summaries and one settings contribution. */
export interface Slot {
  readonly version: "slot/1";
  readonly entry: EntryId;
  readonly key: string;
  readonly slot: "status" | "settings";
  readonly panelKey: string;
}
/** A suggested action and the Host's opaque reference to its target. */
export interface IntentRef {
  readonly id: string;
  readonly targetRef: string;
}
/** A request names a Host-issued target. It carries neither approval nor executable arguments. */
export interface IntentRequest extends IntentRef {
  readonly version: "intent/1";
  readonly entry: EntryId;
  readonly revision: string;
  readonly requestId: string;
}
/** Read-only result bound to a single entry and revision by the Host. */
export interface Panel {
  readonly version: "panel/1";
  readonly entry: EntryId;
  readonly key: string;
  readonly revision: string;
  readonly summary: string;
  readonly view?: SemanticView;
  readonly intents: readonly IntentRef[];
}

type Scope = "both" | "main" | "executor";
type Values = Readonly<Record<string, boolean | number | string>>;
/** An editable, public projection of one schema property. */
export type SettingsField = { readonly key: string; readonly description: string; readonly required: boolean } & (
  | { readonly type: "boolean"; readonly default?: boolean }
  | { readonly type: "number"; readonly constraints: { readonly minimum: number; readonly maximum: number }; readonly default?: number }
  | { readonly type: "string"; readonly default?: string }
  | { readonly type: "enum"; readonly choices: readonly string[]; readonly default?: string }
  | { readonly type: "entry"; readonly choices: readonly EntryId[]; readonly default?: EntryId }
);
/** Public settings only. Private values stay with the Host. */
export interface EntrySettings {
  readonly version: "settings/1";
  readonly entry: EntryId;
  readonly revision: string;
  readonly enabled: boolean;
  readonly scope?: Scope;
  readonly fields: readonly SettingsField[];
  readonly values: Values;
  readonly applied: "unchanged" | "swapping" | "restart" | "failed";
}
/** Partial edit against an observed revision. The Host validates the merged settings. */
export interface SettingsChange {
  readonly version: "settings/1";
  readonly entry: EntryId;
  readonly revision: string;
  readonly enabled?: boolean;
  readonly scope?: Scope;
  readonly patch?: Values;
}

/** Supply the trusted Core and request limits, never limits from a declaration or message. */
export interface ContributionLimits extends SurfaceLimits {
  readonly id: number;
  readonly text: number;
  readonly body: number;
}

type Fields = Record<string, unknown>;
const record = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const shape = (v: unknown, keys: string[]): v is Fields => record(v) && Object.keys(v).every(k => keys.includes(k));
const unique = (keys: readonly string[]) => new Set(keys).size === keys.length;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const scope = (v: unknown) => v === undefined || v === "both" || v === "main" || v === "executor";

/** Bound JSON before walking references. Reject cycles, sparse arrays and values JSON would silently discard. */
function bounded(value: unknown, limits: ContributionLimits, bytes: number): boolean {
  let remaining = limits.dataNodes;
  let characters = bytes;
  const pending = [value];
  while (pending.length) {
    const v = pending.pop();
    if (--remaining < 0) return false;
    if (typeof v === "string") {
      characters -= v.length;
      if (v.length > limits.text || characters < 0) return false;
    } else if (Array.isArray(v) || record(v)) {
      const keys = Reflect.ownKeys(v);
      if (Array.isArray(v)) {
        if (keys.pop() !== "length" || keys.length !== v.length || !keys.every((k, i) => k === String(i))) return false;
      }
      if (keys.length + pending.length > remaining) return false;
      for (const key of keys) {
        if (typeof key !== "string" || key.length > limits.id) return false;
        characters -= key.length;
        if (characters < 0) return false;
        const property = Object.getOwnPropertyDescriptor(v, key);
        if (!property?.enumerable || !("value" in property)) return false;
        pending.push(property.value);
      }
    } else if (v !== null && typeof v !== "boolean" && !finite(v)) return false;
  }
  return new TextEncoder().encode(JSON.stringify(value)).length <= bytes;
}

/** Guards for decoded JSON. Pass already validated catalogs and current responses to dependent checks. */
export function contributionChecks(limits: ContributionLimits) {
  const id = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= limits.id;
  const key = (v: unknown): v is string => id(v) && /^[a-zA-Z0-9_-]+$/.test(v);
  // A marker word in another language: letters, marks, digits and single spaces or hyphens. No braces, no outer space.
  const alias = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= limits.id &&
    v === v.trim() && !/\s{2}/.test(v) && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} -]*$/u.test(v);
  const entry = (v: unknown): v is EntryId => id(v) && isEntryId(v);
  const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= limits.text;
  const list = (v: unknown): v is unknown[] => Array.isArray(v) && v.length <= limits.components;
  const read = (v: unknown) => bounded(v, limits, limits.bytes);

  function catalogs(v: unknown): v is readonly ViewCatalog[] {
    if (!read(v) || !list(v)) return false;
    const ids = new Set<string>(Object.values(SURFACE_CATALOGS));
    let total = 0;
    for (const catalog of v) {
      if (!shape(catalog, ["id", "terms"]) || !id(catalog.id) || ids.has(catalog.id) || !list(catalog.terms)) return false;
      ids.add(catalog.id);
      const terms = new Set<string>();
      for (const term of catalog.terms) {
        if (++total > limits.components || !shape(term, ["key", "role", "level", "aliases"]) || !key(term.key) || terms.has(term.key) ||
            !roles.some(role => role === term.role) || (term.level !== undefined && !levels.some(level => level === term.level))) return false;
        if (term.aliases !== undefined && (term.role !== "prose" || term.level === undefined || !list(term.aliases) ||
            !(term.aliases as unknown[]).every(alias))) return false;
        terms.add(term.key);
      }
    }
    return true;
  }

  // The caller pins the validated catalog snapshot for this read. Every node must be reachable exactly once.
  function view(v: unknown, known: readonly ViewCatalog[]): v is SemanticView {
    if (!read(v) || !shape(v, ["version", "catalogId", "root", "nodes", "fallbackText"]) || v.version !== "view/1" ||
        !key(v.root) || !text(v.fallbackText) || !list(v.nodes)) return false;
    const catalog = known.find(c => c.id === v.catalogId);
    if (!catalog) return false;
    const children = new Map<string, readonly string[]>();
    for (const node of v.nodes) {
      if (!shape(node, ["id", "term", "text", "children"]) || !key(node.id) || children.has(node.id) ||
          !catalog.terms.some(t => t.key === node.term)) return false;
      if (node.children === undefined) {
        if (!text(node.text)) return false;
        children.set(node.id, []);
      } else {
        if (node.text !== undefined || !list(node.children) || !node.children.every(key)) return false;
        children.set(node.id, node.children);
      }
    }
    function visit(name: string, depth: number): boolean {
      const next = children.get(name);
      if (!next || depth > limits.depth) return false;
      children.delete(name);
      return next.every(child => visit(child, depth + 1));
    }
    return visit(v.root, 1) && children.size === 0;
  }

  function slots(v: unknown, owner: EntryId, panelKeys: readonly string[]): v is readonly Slot[] {
    if (!read(v) || !list(v) || !entry(owner) || !list(panelKeys) || !panelKeys.every(key) || !unique(panelKeys)) return false;
    const claims = new Set<string>();
    for (const slot of v) {
      if (!shape(slot, ["version", "entry", "key", "slot", "panelKey"]) || slot.version !== "slot/1" || slot.entry !== owner ||
          !key(slot.key) || !key(slot.panelKey) || !panelKeys.includes(slot.panelKey) || (slot.slot !== "status" && slot.slot !== "settings")) return false;
      const claim = slot.slot === "settings" ? "settings" : `status:${slot.key}`;
      if (claims.has(claim)) return false;
      claims.add(claim);
    }
    return true;
  }

  function panel(v: unknown, known: readonly ViewCatalog[]): v is Panel {
    if (!read(v) || !shape(v, ["version", "entry", "key", "revision", "summary", "view", "intents"]) || v.version !== "panel/1" ||
        !entry(v.entry) || !key(v.key) || !id(v.revision) || !text(v.summary) || !list(v.intents) ||
        (v.view !== undefined && !view(v.view, known))) return false;
    const refs = new Set<string>();
    for (const ref of v.intents) {
      if (!shape(ref, ["id", "targetRef"]) || !key(ref.id) || !id(ref.targetRef)) return false;
      const pair = `${ref.id}:${ref.targetRef}`;
      if (refs.has(pair)) return false;
      refs.add(pair);
    }
    return true;
  }

  function intent(v: unknown, current: Panel): v is IntentRequest {
    return bounded(v, limits, limits.body) && shape(v, ["version", "entry", "id", "revision", "targetRef", "requestId"]) &&
      v.version === "intent/1" && v.entry === current.entry && v.revision === current.revision && id(v.requestId) &&
      current.intents.some(ref => ref.id === v.id && ref.targetRef === v.targetRef);
  }

  function accepts(field: SettingsField, value: unknown): boolean {
    switch (field.type) {
      case "boolean": return typeof value === "boolean";
      case "string": return typeof value === "string" && value.length <= limits.text;
      case "number": return finite(value) && value >= field.constraints.minimum && value <= field.constraints.maximum;
      case "enum": case "entry": return field.choices.some(choice => choice === value);
    }
  }

  function field(v: unknown): v is SettingsField {
    const keys = ["key", "type", "description", "required", "default"];
    if (!record(v) || !key(v.key) || !text(v.description) || typeof v.required !== "boolean") return false;
    switch (v.type) {
      case "boolean": case "string": return shape(v, keys);
      case "number": {
        const c = v.constraints;
        return shape(v, [...keys, "constraints"]) && shape(c, ["minimum", "maximum"]) && finite(c.minimum) && finite(c.maximum) && c.minimum <= c.maximum;
      }
      case "entry": case "enum": return shape(v, [...keys, "choices"]) && list(v.choices) && v.choices.length > 0 &&
        v.choices.every(id) && unique(v.choices) && (v.type !== "entry" || v.choices.every(entry));
      default: return false;
    }
  }

  function values(v: unknown, fields: readonly SettingsField[]): v is Values {
    return record(v) && Object.entries(v).every(([name, value]) => fields.some(f => f.key === name && accepts(f, value)));
  }

  function settings(v: unknown): v is EntrySettings {
    return read(v) && shape(v, ["version", "entry", "revision", "enabled", "scope", "fields", "values", "applied"]) &&
      v.version === "settings/1" && entry(v.entry) && id(v.revision) && typeof v.enabled === "boolean" && scope(v.scope) &&
      ["swapping", "restart", "unchanged", "failed"].some(state => state === v.applied) && list(v.fields) && v.fields.every(field) &&
      unique(v.fields.map(f => f.key)) && v.fields.every(f => f.default === undefined || accepts(f, f.default)) && values(v.values, v.fields);
  }

  function change(v: unknown, current: EntrySettings): v is SettingsChange {
    return bounded(v, limits, limits.body) && shape(v, ["version", "entry", "revision", "enabled", "scope", "patch"]) &&
      v.version === "settings/1" && v.entry === current.entry && v.revision === current.revision &&
      (v.enabled === undefined || typeof v.enabled === "boolean") && (v.scope === undefined || (current.scope !== undefined && scope(v.scope))) &&
      (v.patch === undefined || values(v.patch, current.fields));
  }

  return { withinReadLimits: read, catalogs, view, slots, panel, intent, settings, change };
}

type ViewRead = { readonly view: SemanticView; readonly catalog: ViewCatalog } | { readonly fallbackText: string };

/** Validate and pin the vocabulary once for a render. Untrusted fallback text never replaces the caller's source. */
export function pinViews(limits: ContributionLimits, catalogs: unknown) {
  const checks = contributionChecks(limits);
  const known = checks.catalogs(catalogs) ? structuredClone(catalogs) : [];
  function read(value: unknown, fallbackText: string): ViewRead {
    if (checks.view(value, known)) {
      const catalog = known.find(c => c.id === value.catalogId);
      if (catalog) return { view: structuredClone(value), catalog };
    }
    return { fallbackText };
  }
  return { catalogs: known, read };
}
