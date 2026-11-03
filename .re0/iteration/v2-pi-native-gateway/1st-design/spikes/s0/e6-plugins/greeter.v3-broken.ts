// E6 plugin "@pivot/greeter" 버전 v3
import { defineFacet } from "@earendil-works/chord/next";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import { DurableExtensions, PivotPlugins } from "./tokens.ts";

const greet = defineTool({
  name: "greet", description: "greet someone", parameters: Type.Object({ name: Type.String() }),
  execute: async (args: { name: string }) => {
    // 실험 장치: e6.ts가 도구 시작/종료 시점을 보고 v1 도구를 잡아 둘 수 있게 한다.
    await (globalThis as any).__e6.tool("v3", args.name);
    return { output: [{ type: "text", text: `greeter v3: hello ${args.name}` }] };
  },
});

export const extension = defineExtension({ name: "greeter", tools: [greet] });

export default defineFacet((_host, self) => {
  throw new Error("v3 setup exploded");
  self.contribute(PivotPlugins, { greeter: { start: () => "greeter v3 started" } });
  self.contribute(DurableExtensions, extension);
});
