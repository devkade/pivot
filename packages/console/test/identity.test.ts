import assert from "node:assert/strict";
import { test } from "node:test";
import { pivotPaths } from "@pivot/host";
import { identityOf } from "../src/identity.ts";

const HOME = "/Users/tester";

test("PIVOT_HOME unset: defaultHome is true and home displays as ~/.pivot", () => {
  const identity = identityOf(pivotPaths({}, HOME), "inst", {}, HOME);
  assert.deepEqual(identity, { instance: "inst", home: "~/.pivot", defaultHome: true });
});

test("PIVOT_HOME set: defaultHome is false and home displays with ~ collapsing the user's home", () => {
  const env = { PIVOT_HOME: "/Users/tester/.pivot-dev" };
  const identity = identityOf(pivotPaths(env, HOME), "x-dev", env, HOME);
  assert.deepEqual(identity, { instance: "x-dev", home: "~/.pivot-dev", defaultHome: false });
});

test("PIVOT_HOME outside the user's home is shown as given, not collapsed", () => {
  const env = { PIVOT_HOME: "/var/pivot-lab" };
  const identity = identityOf(pivotPaths(env, HOME), "lab", env, HOME);
  assert.deepEqual(identity, { instance: "lab", home: "/var/pivot-lab", defaultHome: false });
});
