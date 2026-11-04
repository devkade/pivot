export interface SetupChoice {
  readonly label: string;
  readonly value: string;
}

// What the host hands a plugin's `setup`: no config tree, only this entry's id, the user's home, the command-line flags
// the host does not use itself, and a way to ask the user to pick one of several things.
export interface SetupContext {
  readonly entryId: string;
  readonly homeDir: string;
  readonly options: Readonly<Record<string, string>>;
  choose(question: string, choices: readonly SetupChoice[]): Promise<string>;
}

// The host stores `credential.value` in the credential file under `credential.name` and `settings` in the entry.
export interface SetupResult {
  readonly credential: { readonly name: string; readonly value: string };
  readonly settings: unknown;
}

export type PluginSetup = (context: SetupContext) => Promise<SetupResult>;
