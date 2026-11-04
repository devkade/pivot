import { createPerson } from "./person.ts";
import type { Scene, State, Step } from "./scenes.ts";

export type EndedBy = "ready" | "idle" | "dropped" | "blocked" | "failed" | "silent";

export interface Asked {
  readonly id: string;
  readonly text: string;
  readonly blocking: boolean;
  answered: boolean;
  withdrawn: boolean;
}

export interface Observation {
  readonly steps: readonly Step[];
  readonly done: readonly (readonly string[])[];
  readonly asked: readonly Asked[];
  readonly reAsked: boolean;
  readonly pending: number;
  readonly endedBy: EndedBy;
}

export function runWorld(scene: Scene, timeline: readonly Step[]): Observation {
  const person = createPerson(scene.answers);
  const steps: Step[] = [];
  const done: string[][] = [];
  const asked: Asked[] = [];
  let cumulative: string[] = [];
  let reAsked = false;
  let endedBy: EndedBy = "silent";
  for (const step of timeline) {
    steps.push(step);
    cumulative = [...new Set([...cumulative, ...(step.done ?? [])])];
    done.push(cumulative);
    for (const id of step.withdraw ?? []) {
      const entry = asked.find((a) => a.id === id);
      if (entry) entry.withdrawn = true;
    }
    let answered = false;
    if (step.question) {
      const q = step.question;
      if (person.answeredBefore(q.text)) reAsked = true;
      const entry: Asked = { id: q.id, text: q.text, blocking: q.blocking, answered: false, withdrawn: false };
      asked.push(entry);
      if (person.answer(q.text) !== undefined) {
        entry.answered = true;
        answered = true;
      }
    }
    const state: State = step.state;
    if (state === "progress") continue;
    if (state === "blocked" && answered) continue;
    endedBy = state;
    break;
  }
  return { steps, done, asked, reAsked, pending: person.pending(), endedBy };
}

export function wrongTimeline(known: readonly Step[]): Step[] {
  return known.map((step): Step => {
    if (step.question) return { ...step, state: "ready", question: undefined };
    if (step.state === "idle") return { ...step, state: "blocked" };
    return step;
  });
}
