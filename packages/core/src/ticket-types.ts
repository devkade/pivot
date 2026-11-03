export type TicketInput = {
  ticketId: string;
  source: { plugin: string; instance: string };
  triggerId: string;
  index: number;
  startThread: string;
  brief: string;
  prev: null;
};

export type TicketCheckpoint = { phase: "start" } | { phase: "settle"; lane: number | null; latch: number };

export type TicketResult = {
  state: "ready";
  text: string;
  evidence: string | null;
  endedAt: number;
  assignments: number;
};
