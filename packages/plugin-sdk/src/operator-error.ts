// A failure whose message is written for the person running Pivot: it says what to do, and it never holds a secret or a
// value from the settings. The host logs the message of this class; any other error is logged by name only.
export class OperatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OperatorError";
  }
}
