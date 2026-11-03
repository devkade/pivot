import type { CoreError as CoreErrorShape, CoreErrorCode } from "./api.ts";

export class CoreError extends Error implements CoreErrorShape {
  readonly code: CoreErrorCode;
  readonly retryable: boolean;

  constructor(code: CoreErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "CoreError";
    this.code = code;
    this.retryable = code === "unavailable";
  }
}
