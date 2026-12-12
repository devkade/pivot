// `pnpm --filter @pivot/host run setup`: ask an extension's own questions and write the resulting settings entry.
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import type { SetupChoice } from "@pivot/extension-api";
import { configPath } from "../config.ts";
import { runSetup } from "../setup.ts";

async function choose(question: string, choices: readonly SetupChoice[]): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(question);
    for (const [i, choice] of choices.entries()) console.log(`  ${i + 1}. ${choice.label}`);
    for (;;) {
      const picked = choices[Number(await rl.question("number: ")) - 1];
      if (picked !== undefined) return picked.value;
    }
  } finally {
    rl.close();
  }
}

try {
  await runSetup({
    argv: process.argv.slice(2),
    homeDir: homedir(),
    configPath: configPath(),
    choose,
    log: (line) => console.log(line),
  });
} catch (error) {
  console.error(`setup failed: ${error instanceof Error && ["HostSetupError", "SetupError"].includes(error.name) ? error.message : "unexpected error"}`);
  process.exitCode = 1;
}
