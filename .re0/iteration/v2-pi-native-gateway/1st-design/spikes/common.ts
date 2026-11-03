import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type FauxResponseStep } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
export const ctx = BACKGROUND_CONTEXT;
export { Type, fauxAssistantMessage, fauxText, fauxToolCall };
export function makeModels(route: FauxResponseStep, n = 60) {
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  faux.setResponses(Array.from({ length: n }, () => route));
  return { models, faux, model: { provider: "faux", modelId: "faux-1" } };
}
export const call = (calls: [string, Record<string, unknown>][]) =>
  fauxAssistantMessage(calls.map(([n, a]) => fauxToolCall(n, a)), { stopReason: "toolUse" });
export const answer = (t: string) => fauxAssistantMessage([fauxText(t)]);
export function lastText(req: any): { role: string; text: string } {
  const last = req.messages.findLast((m: any) => m.role !== "system");
  const c = typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content;
  return { role: last.role, text: c.flatMap((p: any) => (p.type === "text" ? [p.text] : [])).join("") };
}
