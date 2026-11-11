import { join } from "node:path";

export const SOURCE_EXTENSION = "operator";
export const INSTANCE = "kill-test";
export const CLIENT_MESSAGE_ID = "m1";
export const ASK = "please write hello.txt";
export const RESULT_TEXT = "hello.txt written";
export const socketPath = (dir: string): string => join(dir, "operator.sock");
