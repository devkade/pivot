// Scripted models route test commands by canonical key. Creation events register the alias so their
// parsers can translate the identity a real Main now sees; ticket-names.test.ts checks allocation independently.
import { ticketIdFrom as legacyId } from "../src/slug.ts";

const aliases = new Map<string, string>();
const shown = new Map<string, string>();

export function observeTicket(ticketId: string, number: number): void {
  const alias = `T-${number}`;
  aliases.set(alias, ticketId);
  shown.set(ticketId, alias);
}

export const canonicalTestId = (id: string): string => aliases.get(id) ?? id;
export const ticketIdFrom = (id: string): string => canonicalTestId(legacyId(id));
export const shownTestId = (id: string): string => shown.get(id) ?? id;
