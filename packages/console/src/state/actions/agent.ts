// A conversation's model and thinking level: the pickers, the read of the catalogue, and the change.

import { modelSaveMessage, type ModelSaveResult, nextLevel, thinkingLabel } from "../model.ts";
import { conversationParam, MAIN, viewKey } from "../store.ts";
import type { Agent, CatalogueItem, ModelRef, View } from "../types.ts";
import { announce, setConnected } from "./connection.ts";
import { message, setError, type Context } from "./context.ts";
import { currentCatalogueModel } from "./selectors.ts";

export interface AgentChange {
  readonly model?: ModelRef;
  readonly thinkingLevel?: string;
}

function setPicker({ state, store }: Context, view: View, which: "model" | "thinking" | undefined): void {
  state.openPicker = which === undefined ? undefined : { key: viewKey(view), which };
  store.emit("picker");
}

async function loadAgent(ctx: Context, view: View): Promise<void> {
  const key = viewKey(view);
  // All is several Tickets, a Report's follow-up goes to Main, whose model is Main's own pane's to pick, and the job
  // list and a new tab hold no conversation.
  if (view.kind === "all" || view.kind === "report" || view.kind === "jobs" || view.kind === "new") ctx.state.agents.delete(key);
  else {
    try {
      ctx.state.agents.set(key, await ctx.client.request<Agent>(`/api/agents?conversation=${encodeURIComponent(conversationParam(view))}`));
    } catch (error) {
      ctx.state.agents.delete(key);
      setConnected(ctx, false, message(error));
    }
  }
  ctx.store.emit("agent", key);
}

// Main's model and thinking level are the host's settings, not one conversation's: they go through /api/models into
// the settings file, so a restart keeps the choice. A Ticket's pick stays its own period's.
async function write(ctx: Context, view: View, agent: Agent | undefined, change: AgentChange): Promise<ModelSaveResult | undefined> {
  if (view.kind === "main") {
    // A level-only change names no model: the host keeps the one its settings file holds when it takes the write, which
    // the model this page read earlier may no longer be (saved since from the Models view or another page).
    return ctx.client.post<ModelSaveResult>("/api/models", { role: "main", ...change });
  }
  const settings = await ctx.client.post<Agent["settings"]>("/api/agent", { conversation: conversationParam(view), ...change });
  ctx.state.agents.set(viewKey(view), { ...(agent as Agent), settings });
}

// Refreshed from the host's answer, never assumed: a level the model does not support comes back clamped.
async function applyAgentChange(ctx: Context, view: View, change: AgentChange): Promise<void> {
  const key = viewKey(view);
  try {
    const result = await write(ctx, view, ctx.state.agents.get(key), change);
    // A model is `{ provider, model }`, as the picker passes it and the host takes it; it reads as "provider/model".
    if (result?.applied && (result.applied !== "live" || result.warning !== undefined)) {
      announce(ctx, `Main: ${modelSaveMessage(result)}`);
    } else announce(ctx, change.model === undefined ? `사고 수준을 ${thinkingLabel(change.thinkingLevel)}(으)로 바꿨습니다` : `모델을 ${change.model.provider}/${change.model.model}(으)로 바꿨습니다`);
  } catch (error) {
    setError(ctx, view, message(error));
  }
  setPicker(ctx, view, undefined);
  if (view.kind === "main") await loadAgent(ctx, view);
  else ctx.store.emit("agent", key);
  // The settings page names the same choice; a change made from the toolbar is not left looking absent there.
  ctx.store.emit("settings");
}

/** The model `name` names among `items`: `provider/model` exactly, else the one whose model or `provider/model` holds it. */
export function findModel(items: readonly CatalogueItem[], name: string): { readonly found?: CatalogueItem; readonly matches: readonly CatalogueItem[] } {
  const q = name.trim().toLowerCase();
  const full = (item: CatalogueItem) => `${item.provider}/${item.model}`.toLowerCase();
  const exact = items.filter((item) => full(item) === q || item.model.toLowerCase() === q);
  const matches = exact.length > 0 ? exact : items.filter((item) => full(item).includes(q));
  return matches.length === 1 ? { found: matches[0], matches } : { matches };
}

/** /model: with no name it opens the picker; with one it changes to the one model the name finds. */
export function pickModel(ctx: Context, view: View, name: string): void {
  const agent = ctx.state.agents.get(viewKey(view));
  if (agent === undefined) return setError(ctx, view, "이 대화의 모델 목록을 아직 읽지 못했습니다");
  if (name.trim() === "") return setPicker(ctx, view, "model");
  const { found, matches } = findModel(agent.catalogue.items, name);
  if (found !== undefined) return void applyAgentChange(ctx, view, { model: { provider: found.provider, model: found.model } });
  setError(ctx, view, matches.length === 0 ? `모델을 찾지 못했습니다: ${name.trim()}` : `여러 모델이 맞습니다: ${matches.map((item) => `${item.provider}/${item.model}`).join(", ")}`);
}

/** /thinking: with no level it opens the picker; with one (its name or its label) it changes to it, if the model has it. */
export function pickThinking(ctx: Context, view: View, level: string): void {
  const agent = ctx.state.agents.get(viewKey(view));
  if (agent === undefined) return setError(ctx, view, "이 대화의 모델 정보를 아직 읽지 못했습니다");
  if (level.trim() === "") return setPicker(ctx, view, "thinking");
  const levels = currentCatalogueModel(agent)?.thinkingLevels ?? [];
  const q = level.trim().toLowerCase();
  const chosen = levels.find((each) => each === q || thinkingLabel(each) === level.trim());
  if (chosen !== undefined) return void applyAgentChange(ctx, view, { thinkingLevel: chosen });
  setError(ctx, view, levels.length === 0 ? "이 모델은 사고 수준을 고를 수 없습니다" : `이 모델의 사고 수준: ${levels.join(", ")}`);
}

export function agentActions(ctx: Context) {
  return {
    loadAgent: (view: View) => loadAgent(ctx, view),
    applyAgentChange: (view: View, change: AgentChange) => applyAgentChange(ctx, view, change),
    /** The Models view saved a role's model: Main's composer shows Main's settings and offers that model's levels, so it reads them again. */
    async modelSaved(role: string): Promise<void> {
      if (role === "main") await loadAgent(ctx, MAIN);
    },
    setPicker: (view: View, which: "model" | "thinking" | undefined) => setPicker(ctx, view, which),
    /** Shift+Tab's cycle through the current model's levels; false when there is no level to move to. */
    cycleThinking(view: View): boolean {
      const agent = ctx.state.agents.get(viewKey(view));
      if (view.kind === "all" || !agent) return false;
      const next = nextLevel(currentCatalogueModel(agent)?.thinkingLevels, agent.settings?.thinkingLevel ?? "off");
      if (next === undefined) return false;
      void applyAgentChange(ctx, view, { thinkingLevel: next });
      return true;
    },
  };
}
