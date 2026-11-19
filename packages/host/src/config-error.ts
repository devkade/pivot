export type ConfigErrorCode = "missing" | "unreadable" | "malformed" | "invalid" | "package" | "definition" | "secret_property" | "extension" | "prompts" | "layout";

// Messages name the file or the JSON path and the problem, never a value from the file.
export class ConfigError extends Error {
  readonly code: ConfigErrorCode;
  constructor(code: ConfigErrorCode, message: string) {
    super(message);
    this.name = "ConfigError";
    this.code = code;
  }
}
