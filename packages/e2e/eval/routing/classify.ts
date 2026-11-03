import type { Observation } from "./world.ts";

export interface Classification {
  readonly primary: string;
  readonly touched: readonly string[];
  readonly attemptedTickets: readonly string[];
  readonly deliveredTickets: readonly string[];
  readonly delivered: boolean;
  readonly attached: boolean;
  readonly resumed: boolean;
  readonly acked: boolean;
  readonly duplicate: boolean;
}

export function classify(obs: Observation): Classification {
  const ok = obs.attempts.filter((a) => a.refused === null);
  const attempted = obs.attempts.map((a) => `deliver:${a.ticket}`);
  const primary = attempted[0] ?? (obs.creates > 0 ? "create" : obs.replies > 0 ? "reply" : "silent");
  const touched = [
    ...new Set([
      ...attempted,
      ...(obs.creates > 0 ? ["create"] : []),
      ...(obs.replies > 0 ? ["reply"] : []),
      ...(obs.attempts.length + obs.creates + obs.replies === 0 ? ["silent"] : []),
    ]),
  ];
  return {
    primary,
    touched,
    attemptedTickets: obs.attempts.map((a) => a.ticket),
    deliveredTickets: ok.map((a) => a.ticket),
    delivered: ok.length > 0,
    attached: ok.some((a) => a.attached),
    resumed: ok.some((a) => a.resumed),
    acked: ok.length > 0 && obs.replies > 0,
    duplicate: obs.attempts.length + obs.creates > 1,
  };
}
