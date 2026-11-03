// E6: Pivot의 host(core)가 정의하는 두 registry token과, 그것을 serve하는 core facet.
// token은 이름+version으로 식별되므로 plugin 모듈이 같은 파일을 import해도 되고 복사해도 된다.
import { defineFacet, defineRegistry } from "@earendil-works/chord/next";
import { keyedEntries } from "@earendil-works/chord/next";
import { createRegistry, type Extension, type RegistrySnapshot } from "@earendil-works/pi-durable";

export type PivotPlugin = { start(): string };
export type PivotPluginMap = ReadonlyMap<string, { plugin: string; value: PivotPlugin }>;

// (a) Pivot plugin registry: plugin이 { 이름: { start() } } 를 기여하고, 읽는 쪽은 이름 -> 객체 Map을 본다.
export const PivotPlugins = defineRegistry<Record<string, PivotPlugin>, PivotPluginMap>("pivot.plugins", { version: 1 });

// (b) Durable extension registry: plugin이 Extension 하나를 기여하고, 읽는 쪽은 RegistrySnapshot을 본다.
// registryReader(value, ctx) 가 이 값을 RegistryReader로 바꿔 Harness.open({ registry }) 에 준다.
export const DurableExtensions = defineRegistry<Extension, RegistrySnapshot>("pivot.durable.extensions", { version: 1 });

export const coreFacet = defineFacet((host) => {
  host.serve(PivotPlugins, {
    compose: (table, c) => new Map(keyedEntries(table, (v) => v, c.report).entries().map(([k, item]) => [k, { plugin: item.plugin, value: item.value }])),
  });
  host.serve(DurableExtensions, {
    // 합성할 때마다 새 Durable registry를 만들어 table 순서대로 설치하고 그 snapshot을 value로 낸다.
    compose: (table) => {
      const reg = createRegistry();
      for (const entry of table) reg.install(entry.value);
      return reg.snapshot();
    },
  });
});
