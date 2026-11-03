import { readFile, stat } from "node:fs/promises";
import { InMemoryCredentialStore, type Credential, type CredentialStore } from "@earendil-works/pi-ai";
import { AUTH_PATH } from "./paths.ts";

// The provider id under which auth.json stores the Discord bot token.
export const DISCORD_CREDENTIAL = "discord";

export type AuthErrorCode = "missing" | "insecure_mode" | "malformed" | "no_credential";

// Messages name the file and the problem, never a value from the file.
export class AuthError extends Error {
  readonly code: AuthErrorCode;
  constructor(code: AuthErrorCode, message: string) {
    super(message);
    this.name = "AuthError";
    this.code = code;
  }
}

function credentialOf(value: unknown): Credential | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const entry = value as Record<string, unknown>;
  if (entry.type === "api_key" && (entry.key === undefined || typeof entry.key === "string")) return entry as unknown as Credential;
  if (entry.type === "oauth" && typeof entry.access === "string" && typeof entry.refresh === "string" && typeof entry.expires === "number") {
    return entry as unknown as Credential;
  }
  return undefined;
}

// Reads Pivot's own credentials (Pi auth.json format, ADR 0008) into a pi-ai CredentialStore.
// Refuses a file other users can read or write: its mode must be exactly 0600.
export async function loadAuth(path: string = AUTH_PATH): Promise<CredentialStore> {
  let mode: number;
  try {
    mode = (await stat(path)).mode & 0o777;
  } catch {
    throw new AuthError("missing", `Credential file ${path} does not exist; run the provision-auth command`);
  }
  if (mode !== 0o600) {
    throw new AuthError("insecure_mode", `Credential file ${path} has mode ${mode.toString(8).padStart(4, "0")}; it must be 0600`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch {
    // The parser's message can quote the file's content, so it is dropped.
    throw new AuthError("malformed", `Credential file ${path} is not valid JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new AuthError("malformed", `Credential file ${path} must hold an object keyed by provider id`);
  }
  const store = new InMemoryCredentialStore();
  for (const [providerId, value] of Object.entries(parsed)) {
    const credential = credentialOf(value);
    if (!credential) throw new AuthError("malformed", `Credential file ${path}: entry "${providerId}" is not an api_key or oauth credential`);
    await store.modify(providerId, async () => credential);
  }
  return store;
}

// The only way the Discord token leaves the store: the messenger plugin's getToken().
export function tokenGetter(store: CredentialStore, providerId: string = DISCORD_CREDENTIAL): () => Promise<string> {
  return async () => {
    const credential = await store.read(providerId);
    if (credential?.type === "api_key" && credential.key) return credential.key;
    throw new AuthError("no_credential", `No api_key credential "${providerId}" in the credential store`);
  };
}
