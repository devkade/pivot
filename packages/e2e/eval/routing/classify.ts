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
  /**
   * The same action twice: delivering to a Ticket this run already delivered to, or delivering to more than one Ticket
   * when one message names one piece of work. A scene never accepts two delivery targets, so a second target is a
   * repeat of the decision, not a second decision.
   */
  readonly repeated: boolean;
  /** How many create_ticket calls the run made; whether that is right is the scene's business (score.ts). */
  readonly creates: number;
  /** How many of those creates were plan Tickets. */
  readonly plans: number;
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
    repeated: new Set(attempted).size < attempted.length || new Set(attempted).size > 1,
    creates: obs.creates,
    plans: obs.plans,
  };
}
