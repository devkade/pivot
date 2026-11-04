import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import type { SetupChoice } from "@pivot/plugin-sdk";
import { configPath } from "./config.ts";
import { AUTH_PATH } from "./paths.ts";
import { runSetup } from "./setup.ts";

async function choose(question: string, choices: readonly SetupChoice[]): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(question);
    choices.forEach((choice, i) => console.log(`  ${i + 1}. ${choice.label}`));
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
    authPath: AUTH_PATH,
    configPath: configPath(),
    choose,
    log: (line) => console.log(line),
  });
} catch (error) {
  console.error(`setup failed: ${error instanceof Error && ["HostSetupError", "SetupError"].includes(error.name) ? error.message : "unexpected error"}`);
  process.exitCode = 1;
}
