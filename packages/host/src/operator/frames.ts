import { OPERATOR_MAX_FRAME_BYTES } from "./protocol.ts";

export class FrameTooLargeError extends Error {
  constructor(size: number, max: number) {
    super(`frame of ${size} bytes exceeds the ${max} byte maximum`);
    this.name = "FrameTooLargeError";
  }
}

export function encodeFrame(message: unknown, max = OPERATOR_MAX_FRAME_BYTES): Buffer {
  const payload = Buffer.from(JSON.stringify(message), "utf8");
  if (payload.length > max) throw new FrameTooLargeError(payload.length, max);
  const frame = Buffer.allocUnsafe(4 + payload.length);
  frame.writeUInt32BE(payload.length, 0);
  payload.copy(frame, 4);
  return frame;
}

// Splits a byte stream into frames. A length above the maximum throws as soon as the 4 header bytes are in, before any payload is buffered.
export class FrameDecoder {
  readonly #max: number;
  #pending: Buffer = Buffer.alloc(0);

  constructor(max = OPERATOR_MAX_FRAME_BYTES) {
    this.#max = max;
  }

  push(chunk: Buffer): Buffer[] {
    this.#pending = this.#pending.length === 0 ? chunk : Buffer.concat([this.#pending, chunk]);
    const frames: Buffer[] = [];
    while (this.#pending.length >= 4) {
      const length = this.#pending.readUInt32BE(0);
      if (length > this.#max) throw new FrameTooLargeError(length, this.#max);
      if (this.#pending.length < 4 + length) break;
      frames.push(Buffer.from(this.#pending.subarray(4, 4 + length)));
      this.#pending = this.#pending.subarray(4 + length);
    }
    return frames;
  }
}
