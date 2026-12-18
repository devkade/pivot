// A2UI v1.0 component ids must be UAX #31 identifiers (a letter or underscore, then letters, digits or underscores).
// Pivot wrote `block-0` and question ids such as `q12.1` before the migration: a build now writes `block_0` and `q12_1`,
// and a surface stored before it is read with its component ids renamed here. A question's id prop, its draft and state
// keys and every data path keep the id they were written with.

import { isValidUax31Identifier } from "@a2ui/web_core";
import type { SurfaceComponent, SurfaceMessage } from "@pivot/extension-api";

/** One `updateComponents` message of the surface union. */
type UpdateMessage = Extract<SurfaceMessage, { readonly updateComponents: unknown }>;
const isUpdate = (message: SurfaceMessage): message is UpdateMessage => "updateComponents" in message;

export { isValidUax31Identifier };

/** The UAX #31 form of a component id: other characters become `_`, and a leading digit is prefixed. */
export function uax31ComponentId(id: string): string {
  if (isValidUax31Identifier(id)) return id;
  const cleaned = id.replace(/[^\p{L}\p{N}_]/gu, "_");
  const prefixed = /^\p{Nd}/u.test(cleaned) ? `_${cleaned}` : cleaned === "" ? "_" : cleaned;
  return isValidUax31Identifier(prefixed) ? prefixed : `_${prefixed.replace(/[^\p{L}\p{N}_]/gu, "_")}`;
}

/**
 * The stored messages with every component id that is not a UAX #31 identifier renamed to one, and every `children`
 * reference that names a component renamed with it. Every other prop, the data model and the paths stay as stored; a
 * surface whose ids already comply is returned as it is.
 */
export function normalizeSurfaceIds(messages: readonly SurfaceMessage[]): readonly SurfaceMessage[] {
  const found = messages.find(isUpdate);
  if (found === undefined) return messages;
  const update = found.updateComponents;
  const taken = new Set(update.components.map((component) => component.id));
  const renamed = new Map<string, string>();
  for (const component of update.components) {
    if (isValidUax31Identifier(component.id)) continue;
    const base = uax31ComponentId(component.id);
    let next = base;
    for (let n = 2; taken.has(next); n += 1) next = `${base}_${n}`;
    taken.add(next);
    renamed.set(component.id, next);
  }
  if (renamed.size === 0) return messages;
  const nameOf = (id: string): string => renamed.get(id) ?? id;
  return messages.map((message): SurfaceMessage => {
    if (!isUpdate(message)) return message;
    const components = message.updateComponents.components.map((component): SurfaceComponent => {
      const children = component.children;
      return {
        ...component,
        id: nameOf(component.id),
        ...(Array.isArray(children) ? { children: children.map((child) => (typeof child === "string" ? nameOf(child) : child)) } : {}),
      } as SurfaceComponent;
    });
    return { ...message, updateComponents: { ...message.updateComponents, components } };
  });
}
