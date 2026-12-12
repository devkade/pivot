// The Main Session's own settings (`main` in the settings file): their schema and the form the rest of the host reads.
import { bool, int, obj, opt, type Static } from "@earendil-works/pi-schema";

// Off by default: the rule compares calls, not results, so a repeated call whose answer moves can be counted (loop-stop.ts).
const DEFAULT_LOOP_ROUNDS = 0;

// `codemode` is the experiment of .scratch/codemode/issues/02, off by default. `replyGuard` is the removed reply guard: it
// is still in the schema so a file that sets it gets config.ts's refusal naming the migration command, instead of the
// generic "unknown key". `loopRounds` is the core's opt-in loop stop (loop-stop.ts).
export const mainSchema = obj({
  codemode: opt(obj({
    enabled: opt(bool({ description: "Let a script compose Main's tools, measured and kept off; applies by automatic swap. Default: false." })),
    inlineBudget: opt(int({ minimum: 0, description: "Estimated tokens spent listing Main's tools for codemode, with 0 listing none; applies by automatic swap. Default: 0." })),
  })),
  replyGuard: opt(obj({ enabled: opt(bool({ description: "Removed: a Main run's final text is delivered by itself." })) })),
  loopRounds: opt(
    int({
      minimum: 0,
      description: `Rounds in a row of the same tool calls (names and arguments; results are not compared) in one Main run, with no new input, before Main is told it is repeating itself; after as many more the run ends so queued input reaches Main, with 0 disabling it and changes applying by automatic swap. Default: ${DEFAULT_LOOP_ROUNDS}.`,
    }),
  ),
});

/** `main` as the host reads it: codemode as a boolean, and the loop stop's count with its default applied. */
export interface MainConfig {
  readonly codemode: boolean;
  readonly codemodeInlineBudget?: number;
  readonly loopRounds: number;
}

/** Normalizes the settings file's `main`, absent or not, so nothing downstream carries the schema's nesting or a default. */
export function mainConfigOf(schema: Static<typeof mainSchema> | undefined): MainConfig {
  return {
    codemode: schema?.codemode?.enabled ?? false,
    ...(schema?.codemode?.inlineBudget === undefined ? {} : { codemodeInlineBudget: schema.codemode.inlineBudget }),
    loopRounds: schema?.loopRounds ?? DEFAULT_LOOP_ROUNDS,
  };
}
