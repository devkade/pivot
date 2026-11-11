export interface SetupChoice {
  readonly label: string;
  readonly value: string;
}

// What the host hands an extension's `setup`: no config tree, only this entry's id, the user's home, the command-line flags
// the host does not use itself, and a way to ask the user to pick one of several things.
export interface SetupContext {
  readonly entryId: string;
  readonly homeDir: string;
  readonly options: Readonly<Record<string, string>>;
  choose(question: string, choices: readonly SetupChoice[]): Promise<string>;
}

// The host stores `settings` in the entry. An extension that needs a secret keeps it in its own tool's store: setup never
// returns one, and the host never writes one.
export interface SetupResult {
  readonly settings: unknown;
}

export type ExtensionSetup = (context: SetupContext) => Promise<SetupResult>;
