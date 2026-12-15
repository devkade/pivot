import assert from "node:assert/strict";
import { test } from "node:test";
import { obj } from "@earendil-works/pi-schema";
import {
  ATTACH_POINTS, CONTRACT_VERSIONS, definePivotExtensionDefinition, entryId, isViewAPI, SURFACE_CATALOGS,
  type PanelSnapshot, type ViewAPI,
} from "@pivot/extension-api";
import { contributionChecks, type EntrySettings, type Panel, type SemanticView, type ViewCatalog } from "@pivot/extension-api/browser";

const limits = { bytes: 65536, components: 128, depth: 8, dataNodes: 2000, id: 200, text: 100000, body: 104096 };
const check = contributionChecks(limits);
const owner = entryId("notifications");
const catalog: ViewCatalog = { id: "example.status.v1", terms: [
  { key: "section", role: "group" }, { key: "items", role: "list" }, { key: "count", role: "metric", level: "attention" },
] };
const tree: SemanticView = {
  version: "view/1", catalogId: catalog.id, root: "section", fallbackText: "2 pending",
  nodes: [{ id: "section", term: "section", children: ["items"] }, { id: "items", term: "items", children: ["n"] },
    { id: "n", term: "count", text: "2 pending" }],
};

test("legacy definitions need no metadata and each selectable contract has its own version", () => {
  const legacy = { settingsSchema: obj({}), create: () => ({}) };
  assert.equal(definePivotExtensionDefinition(legacy), legacy);
  for (const key of [...ATTACH_POINTS, "view"]) {
    const contracts = { [key]: `${key}/1` };
    assert.equal(definePivotExtensionDefinition({ ...legacy, contracts }).contracts, contracts);
  }
  assert.equal(CONTRACT_VERSIONS.view, "view/1");
  for (const contracts of [null, [], { trigger: "trigger/2" }, { agent: "channel/1" }, { view: undefined },
    ...["panel", "slot", "intent", "settings", "start", "completion", "watchdog"].map(k => ({ [k]: `${k}/1` }))]) {
    assert.throws(() => definePivotExtensionDefinition({ ...legacy, contracts } as never), /contract/);
  }
});

for (const [name, inputKind, facts, summary, action] of [
  ["update", "candidate", { installed: "1", candidate: "2", ref: "release-2" }, "1 → 2", "apply"],
  ["notifications", "delivery", { registered: 2, ref: "prefs" }, "2 registered", "configure"],
  ["board", "queue", { pending: 2, ref: "batch" }, "2 pending", "archive"],
] as const) {
  test(`${name} projects only public facts and uses the same catalog, panel, slot and intent checks`, () => {
    const entry = entryId(name);
    const describe: Record<string, (snapshot: PanelSnapshot) => string> = {
      candidate: s => `${s.installed} → ${s.candidate}`, delivery: s => `${s.registered} registered`, queue: s => `${s.pending} pending`,
    };
    const api = {
      version: "view/1", catalogs: [catalog],
      panels: [{ key: "overview", inputKind, project(snapshot) {
        const label = describe[inputKind]!(snapshot);
        return { summary: label, intents: [{ id: action, targetRef: String(snapshot.ref) }],
          view: { ...tree, fallbackText: label, nodes: tree.nodes.map(n => n.text ? { ...n, text: label } : n) } };
      } }],
      slots: [{ version: "slot/1", entry, slot: "status", key: "current", panelKey: "overview" }],
    } as const satisfies ViewAPI;
    const definition = definePivotExtensionDefinition({ settingsSchema: obj({}), contracts: { view: "view/1" }, create: () => ({ view: api }) });
    assert.equal(definition.contracts?.view, api.version);
    assert.ok(isViewAPI(api, entry, limits));
    const declarationBytes = Buffer.byteLength(JSON.stringify(api));
    assert.ok(isViewAPI(api, entry, { ...limits, bytes: declarationBytes }));
    assert.equal(isViewAPI(api, entry, { ...limits, bytes: declarationBytes - 1 }), false);
    const projection = api.panels[0];
    const panel: Panel = { version: "panel/1", entry, key: projection.key, revision: "r1", ...projection.project(facts) };
    assert.ok(check.panel(JSON.parse(JSON.stringify(panel)), api.catalogs));
    assert.equal(panel.summary, summary);
    assert.equal(panel.view?.fallbackText, summary);
    assert.equal(panel.view?.nodes.at(-1)?.text, summary);
    const request = { version: "intent/1", entry, revision: "r1", requestId: "one", id: action, targetRef: facts.ref };
    assert.ok(check.intent(request, panel));
    for (const patch of [{ version: "intent/2" }, { id: "exec" }, { targetRef: "other" }, { entry: "other" }, { revision: "old" },
      { args: [] }, { requestId: "a".repeat(201) }]) assert.equal(check.intent({ ...request, ...patch }, panel), false);
    for (const patch of [{ version: "panel/2" }, { project: projection.project }, { intents: [...panel.intents, ...panel.intents] },
      { view: { ...tree, html: "x" } }]) assert.equal(check.panel({ ...panel, ...patch }, api.catalogs), false);
    const slot = api.slots[0];
    const settings = { ...slot, slot: "settings" };
    assert.ok(isViewAPI({ ...api, catalogs: [], slots: [settings, slot] }, entry, limits));
    for (const patch of [{ version: "view/2" }, { panels: [projection, projection] }, { panels: [] }, { slots: [slot, slot] },
      { slots: [settings, { ...settings, key: "other" }] }, { slots: [{ ...slot, entry: "other" }] }, { slots: [{ ...slot, version: "slot/2" }] }]) {
      assert.equal(isViewAPI({ ...api, ...patch }, entry, limits), false);
    }
  });
}

test("reject reserved and duplicate vocabulary, presentation keys and the entire malformed tree", () => {
  assert.ok(check.catalogs([catalog]));
  assert.equal(check.catalogs([catalog, catalog]), false);
  for (const id of Object.values(SURFACE_CATALOGS)) assert.equal(check.catalogs([{ ...catalog, id }]), false);
  for (const patch of [{ role: "unknown" }, { level: "unknown" }, { icon: "x" }, { key: "section" }]) {
    assert.equal(check.catalogs([{ ...catalog, terms: [...catalog.terms, { key: "extra", role: "group", ...patch }] }]), false);
  }
  for (const patch of [{ version: "view/2" }, { catalogId: "unknown" }, { root: "items" }, { nodes: [...tree.nodes, ...tree.nodes] },
    ...[{ children: ["section"] }, { children: ["items", "items"] }, { children: ["missing"] }, { term: "unknown" }, { text: "both" }]
      .map(fields => ({ nodes: [{ ...tree.nodes[0], ...fields }, ...tree.nodes.slice(1)] }))]) {
    assert.equal(check.view({ ...tree, ...patch }, [catalog]), false);
  }
});

test("a prose term carries other-language marker words that read as one written word", () => {
  const prose: ViewCatalog = { id: "example.words.v1", terms: [{ key: "Done", role: "prose", level: "ok", aliases: ["완료"] }] };
  const withTerm = (term: unknown) => [{ ...prose, terms: [term] }];
  assert.ok(check.catalogs([prose]));
  assert.ok(check.catalogs(withTerm({ ...prose.terms[0]!, aliases: ["Done", "Needs you", "완료", "완성-확인"] })));
  for (const patch of [{ aliases: "완료" }, { aliases: [" 완료"] }, { aliases: ["완료 "] }, { aliases: ["완료  확인"] },
    { aliases: ["{완료}"] }, { aliases: [""] }, { aliases: ["가".repeat(201)] }, { aliases: [1] }]) {
    assert.equal(check.catalogs(withTerm({ ...prose.terms[0]!, ...patch })), false, JSON.stringify(patch));
  }
  for (const term of [{ role: "group", aliases: ["완료"] }, { role: "prose", aliases: ["완료"] }, { role: "prose", level: "ok", aliases: undefined, icon: "x" }]) {
    assert.equal(check.catalogs(withTerm(term)), false, JSON.stringify(term));
  }
});

test("count UTF-8 JSON bytes, root-inclusive depth, components, data nodes and request body separately", () => {
  const exact = { ...tree, fallbackText: "한".repeat(100) };
  const bytes = Buffer.byteLength(JSON.stringify(exact));
  for (const [bound, size] of Object.entries({ bytes, depth: 3, components: 3, dataNodes: 20 })) {
    assert.ok(contributionChecks({ ...limits, [bound]: size }).view(exact, [catalog]), bound);
    assert.equal(contributionChecks({ ...limits, [bound]: size - 1 }).view(exact, [catalog]), false, bound);
  }
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  assert.equal(check.catalogs(cyclic), false);
  assert.equal(check.view({ ...tree, fallbackText: "한".repeat(22000) }, [catalog]), false);
  assert.equal(check.catalogs([{ id: "x", terms: Array.from({ length: 129 }, (_, i) => ({ key: String(i), role: "group" })) }]), false);
  assert.equal(contributionChecks({ ...limits, body: 10 }).change(change, settings), false);
});

const settings: EntrySettings = {
  version: "settings/1", entry: owner, revision: "r1", enabled: false, applied: "unchanged", values: { browser: true },
  fields: [
    { key: "browser", type: "boolean", description: "Browser alerts", required: false, default: true },
    { key: "memoryPercent", type: "number", description: "Memory threshold", required: false, constraints: { minimum: 1, maximum: 100 }, default: 90 },
  ],
};
const change = { version: "settings/1", entry: owner, revision: "r1", patch: { memoryPercent: 100 } };
test("settings edits are confined to a published revision, public fields and permitted values", () => {
  const withChoices = { ...settings, fields: [...settings.fields,
    { key: "channel", type: "entry", description: "Destination", required: true, choices: ["chat"] },
    { key: "frequency", type: "enum", description: "Frequency", required: false, choices: ["daily", "weekly"] },
    { key: "label", type: "string", description: "Label", required: false },
  ] };
  assert.ok(check.settings(withChoices));
  assert.ok(check.change({ ...change, patch: { channel: "chat", frequency: "daily", label: "Inbox" } }, withChoices));
  assert.equal(check.change({ ...change, patch: { channel: "other" } }, withChoices), false);
  assert.equal(check.change({ ...change, patch: { frequency: "other" } }, withChoices), false);
  assert.ok(check.settings(settings));
  assert.ok(check.change(change, settings));
  for (const patch of [{ version: "settings/2" }, { fields: [...settings.fields, ...settings.fields] }, { values: { private: true } },
    { fields: [{ ...settings.fields[0], default: "yes" }] }]) assert.equal(check.settings({ ...settings, ...patch }), false);
  for (const patch of [{ revision: "old" }, { scope: "both" }, { patch: { browser: "on" } }, { patch: { memoryPercent: 101 } },
    { patch: { private: "x" } }, { extra: true }]) assert.equal(check.change({ ...change, ...patch }, settings), false);
});
