import { entryId } from "@pivot/extension-api";

export const SOURCE = { entry: entryId("console") };
export const FIRST_TRIGGER = "m1";
export const SECOND_TRIGGER = "m2";
// The entry id of the external Executor in the child's host config; the built-in Executor stays the default.
export const EXTERNAL_ID = "ext";
export const EXTERNAL_EXTENSION = "test-external-executor";
export const PROGRESS_TEXT = "external agent is working";
