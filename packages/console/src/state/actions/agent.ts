// A conversation's model and thinking level: the pickers, the read of the catalogue, and the change.

import { nextLevel, thinkingLabel } from "../model.ts";
import { conversationParam, MAIN, viewKey } from "../store.ts";
import type { Agent, ModelRef, View } from "../types.ts";
import { announce, setConnected } from "./connection.ts";
import { message, type Context } from "./context.ts";
import { setError } from "./conversation.ts";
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
  if (view.kind === "all") ctx.state.agents.delete(key);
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
async function write(ctx: Context, view: View, agent: Agent | undefined, change: AgentChange): Promise<void> {
  if (view.kind === "main") {
    // The host takes a role's model with every write, so a level-only change names the model the settings file holds
    // now: the one this page read earlier may have been replaced since, from the Models view or another page.
    const model = change.model ?? (await ctx.client.request<{ roles: readonly { role: string; model: ModelRef }[] }>("/api/models")).roles.find((row) => row.role === "main")?.model;
    if (!model) throw new Error("이 대화에는 변경할 모델이 없습니다");
    await ctx.client.post("/api/models", { role: "main", model, ...(change.thinkingLevel === undefined ? {} : { thinkingLevel: change.thinkingLevel }) });
    return;
  }
  const settings = await ctx.client.post<Agent["settings"]>("/api/agent", { conversation: conversationParam(view), ...change });
  ctx.state.agents.set(viewKey(view), { ...(agent as Agent), settings });
}

// Refreshed from the host's answer, never assumed: a level the model does not support comes back clamped.
async function applyAgentChange(ctx: Context, view: View, change: AgentChange): Promise<void> {
  const key = viewKey(view);
  try {
    await write(ctx, view, ctx.state.agents.get(key), change);
    // A model is `{ provider, model }`, as the picker passes it and the host takes it; it reads as "provider/model".
    announce(ctx, change.model === undefined ? `사고 수준을 ${thinkingLabel(change.thinkingLevel)}(으)로 바꿨습니다` : `모델을 ${change.model.provider}/${change.model.model}(으)로 바꿨습니다`);
  } catch (error) {
    setError(ctx, view, message(error));
  }
  setPicker(ctx, view, undefined);
  if (view.kind === "main") await loadAgent(ctx, view);
  else ctx.store.emit("agent", key);
  // The Models view names the same choice; a change made from the toolbar is not left looking absent there.
  ctx.store.emit("panel");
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
