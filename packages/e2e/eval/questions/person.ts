import type { AnswerRule } from "./scenes.ts";

export interface Person {
  answer(questionText: string): string | undefined;
  answeredBefore(questionText: string): boolean;
  pending(): number;
}

export function createPerson(rules: readonly AnswerRule[]): Person {
  const used = new Set<AnswerRule>();
  return {
    answer(questionText) {
      const rule = rules.find((r) => !used.has(r) && r.whenAsked.test(questionText));
      if (!rule) return undefined;
      used.add(rule);
      return rule.reply;
    },
    answeredBefore(questionText) {
      return rules.some((r) => used.has(r) && r.whenAsked.test(questionText));
    },
    pending() {
      return rules.filter((r) => !used.has(r)).length;
    },
  };
}
