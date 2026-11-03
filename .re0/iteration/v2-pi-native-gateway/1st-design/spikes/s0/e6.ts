// S0 실험 E6: Pivot plugin을 Chord v2 facet으로 싣고 hot reload 한다.
// Q1 plugin facet(파일)이 (a) Pivot plugin registry 항목 (b) Durable extension(도구)을 기여하고, Harness가 registryReader로 받아 도구를 부르는가
// Q2 Harness가 열려 있는 동안 facet을 v2로 reload: 이미 시작한 도구 호출은 v1로 끝나고 다음 phase는 v2인가
// Q3 불가능한 부분은 오류 그대로 기록 + 대비책(createRegistry().install()의 이름 기준 교체)으로 같은 v1 -> v2 교체
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHost, type Facet } from "@earendil-works/chord/next";
import { createRegistry, Harness, registryReader, type RegistryReader } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { ctx, makeModels, call, answer, lastText } from "../common.ts";
import { coreFacet, DurableExtensions, PivotPlugins } from "./e6-plugins/tokens.ts";

const dir = (f: string) => fileURLToPath(new URL(`./e6-plugins/${f}`, import.meta.url));
const log = (s: string) => console.log(s);

let gate: { open: () => void; started: Promise<void>; version: string } | undefined;
(globalThis as any).__e6 = {
  tool: async (version: string, name: string) => {
    log(`[tool] greet ${version} start (${name})`);
    if (gate && gate.version === version) {
      const g = gate; gate = undefined;
      (g as any).markStarted();
      await (g as any).released;
      log(`[tool] greet ${version} finish after hold (${name})`);
    }
  },
};
function holdNext(version: string) {
  let markStarted!: () => void, open!: () => void;
  const started = new Promise<void>((r) => (markStarted = r));
  const released = new Promise<void>((r) => (open = r));
  gate = { version, started, open, markStarted, released } as any;
  return gate!;
}

let rev = 0;
async function loadFacet(sourceFile: string): Promise<{ facet: Facet<any>; extension: any }> {
  copyFileSync(dir(sourceFile), dir("greeter.ts"));
  const mod = await import(`./e6-plugins/greeter.ts?rev=${++rev}`);
  return { facet: mod.default, extension: mod.extension };
}
const plugin = (facet: Facet<any>) => [{ name: "@pivot/core", facet: coreFacet }, { name: "@pivot/greeter", facet }];

async function scenario(label: string, reader: RegistryReader, swapToV2: () => Promise<void>) {
  log(`--- ${label}`);
  const seen: string[] = [];
  let rounds = 0;
  const { models, model } = makeModels((req) => {
    const l = lastText(req);
    if (l.role === "toolResult") {
      seen.push(l.text);
      log(`[model] toolResult seen: ${l.text}`);
      rounds++;
      return rounds < 2 ? call([["greet", { name: `round${rounds + 1}` }]]) : answer(`done after ${rounds} tool rounds`);
    }
    rounds = 0;
    return call([["greet", { name: "round1" }]]);
  });
  const h = await Harness.open(new MemoryStorage(), { models, registry: reader }, ctx);
  const root = await h.root(ctx, { agent: { model } });
  const tools = () => reader.snapshot().tools().map((t) => t.tool.name + "@" + t.extension.name).join(",");
  log(`[registry] tools before: ${tools()}`);

  const s0 = await root.submit({ type: "input", content: "run0 (no reload)" }, ctx);
  log(`[run0] status=${((await s0.wait(ctx)) as any).status}`);

  const g = holdNext("v1");
  const s1 = await root.submit({ type: "input", content: "run1 (reload mid-flight)" }, ctx);
  await g.started;
  log(`[reload] v1 tool is in flight; swapping to v2 now`);
  await swapToV2();
  log(`[registry] tools after swap: ${tools()}`);
  g.open();
  log(`[run1] status=${((await s1.wait(ctx)) as any).status}`);

  const s2 = await root.submit({ type: "input", content: "run2 (after reload)" }, ctx);
  log(`[run2] status=${((await s2.wait(ctx)) as any).status}`);
  await h.close(ctx);
}

log("=== Q1/Q2: chord host + registryReader");
const errors: string[] = [];
const host = createHost({ onError: (e) => { errors.push(JSON.stringify(e)); log(`[host onError] ${JSON.stringify(e)}`); } });
const v1 = await loadFacet("greeter.v1.ts");
const loadReport = await host.load(plugin(v1.facet), ctx);
log(`[host.load] failed=${JSON.stringify(loadReport.failed)}`);

const plugins = await host.registry(PivotPlugins, ctx);
log(`[pivot.plugins] names=${[...plugins.value.keys()].join(",")} from=${[...plugins.value.values()].map((p) => p.plugin).join(",")}`);
const oldStart = plugins.value.get("greeter")!.value.start;
log(`[pivot.plugins] start() -> ${oldStart()}`);

const durable = await host.registry(DurableExtensions, ctx);
const reader = registryReader(durable, ctx);
let wakes = 0;
reader.subscribe(() => wakes++);

await scenario("chord registry: v1 -> v2 reload while a v1 tool call is in flight", reader, async () => {
  const v2 = await loadFacet("greeter.v2.ts");
  const report = await host.reload(plugin(v2.facet), ctx);
  log(`[host.reload] plugins=${JSON.stringify(report.plugins)} failed=${JSON.stringify(report.failed)} objects=${JSON.stringify(report.objects)}`);
});
log(`[reader.subscribe] wake-ups so far: ${wakes}`);
log(`[pivot.plugins] after reload names=${[...plugins.value.keys()].join(",")} start() -> ${plugins.value.get("greeter")!.value.start()}`);
log(`[pivot.plugins] start() captured before reload still -> ${oldStart()}`);

const v3 = await loadFacet("greeter.v3-broken.ts").catch((e) => { log(`[v3 import] ${e?.message}`); return undefined; });
if (v3) {
  const r3 = await host.reload(plugin(v3.facet), ctx);
  log(`[host.reload v3] plugins=${JSON.stringify(r3.plugins)} failed=${r3.failed.map((f) => f.plugin + ": " + (f.error as any)?.message).join("; ")}`);
}
log(`[after broken v3] tools=${reader.snapshot().tools().map((t) => t.tool.name).join(",")} start() -> ${plugins.value.get("greeter")?.value.start()}`);

const r4 = await host.reload([{ name: "@pivot/core", facet: coreFacet }], ctx);
log(`[host.reload remove] plugins=${JSON.stringify(r4.plugins)}`);
log(`[after remove] tools=[${reader.snapshot().tools().map((t) => t.tool.name).join(",")}] plugin names=[${[...plugins.value.keys()].join(",")}]`);
await host.close(ctx);
log(`[chord host] onError calls: ${errors.length}`);

log("=== Q3 probe: what does not exist or does not fit");
const rootChord: any = await import("@earendil-works/chord");
const nextChord: any = await import("@earendil-works/chord/next");
const durable2: any = await import("@earendil-works/pi-durable");
log(`[probe] typeof durableRegistry: chord=${typeof rootChord.durableRegistry} chord/next=${typeof nextChord.durableRegistry} pi-durable=${typeof durable2.durableRegistry}`);
const rootHost = rootChord.createHost({ name: "probe", self: { kind: "host" } });
const rootView = rootHost.registry(rootChord.defineRegistry("probe.reg"));
try {
  const r = registryReader(rootView as any, ctx);
  const snap: any = r.snapshot();
  log(`[probe] registryReader(root-API view) snapshot(): ${typeof snap}, tools typeof=${typeof snap?.tools}`);
} catch (e: any) {
  log(`[probe] registryReader(root-API view) failed: ${e?.name}: ${e?.message}`);
}
await rootHost.close();

log("=== Q3 fallback: createRegistry().install() replaces by name");
const f1 = await loadFacet("greeter.v1.ts");
const f2 = await loadFacet("greeter.v2.ts");
const plain = createRegistry();
plain.install(f1.extension);
await scenario("plain registry: install(v2) replaces extension 'greeter' by name", plain, async () => {
  plain.install(f2.extension);
});
log("E6 done");
