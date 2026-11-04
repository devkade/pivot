import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { AuthError, credentialReader, loadAuth } from "../src/auth.ts";

const SECRET = "pivot-test-secret-token-0123456789";
const dir = await mkdtemp(join(tmpdir(), "pivot-auth-"));
after(() => rm(dir, { recursive: true, force: true }));

async function file(name: string, content: string, mode: number): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, content);
  await chmod(path, mode);
  return path;
}

async function rejection(promise: Promise<unknown>): Promise<AuthError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof AuthError, "an AuthError");
    assert.ok(!String(error.message).includes(SECRET) && !String(error.stack).includes(SECRET), "no secret in the error");
    assert.equal(error.cause, undefined, "no cause that could carry file content");
    return error;
  }
  assert.fail("expected a rejection");
}

test("a 0600 auth.json loads and the token reaches only getToken()", async () => {
  const path = await file("ok.json", JSON.stringify({ discord: { type: "api_key", key: SECRET } }), 0o600);
  const store = await loadAuth(path);
  assert.equal(await credentialReader(store)("discord"), SECRET);
  assert.deepEqual(await store.list(), [{ providerId: "discord", type: "api_key" }]);
});

test("a file readable by others is refused", async () => {
  for (const mode of [0o644, 0o640, 0o400, 0o666]) {
    const path = await file(`mode-${mode}.json`, JSON.stringify({ discord: { type: "api_key", key: SECRET } }), mode);
    assert.equal((await rejection(loadAuth(path))).code, "insecure_mode");
  }
});

test("a missing file is refused", async () => {
  assert.equal((await rejection(loadAuth(join(dir, "absent.json")))).code, "missing");
});

test("a malformed file is refused without echoing its content", async () => {
  const broken = await file("broken.json", `{"discord": {"type": "api_key", "key": "${SECRET}"`, 0o600);
  assert.equal((await rejection(loadAuth(broken))).code, "malformed");
  const notObject = await file("array.json", JSON.stringify([SECRET]), 0o600);
  assert.equal((await rejection(loadAuth(notObject))).code, "malformed");
  const badEntry = await file("entry.json", JSON.stringify({ discord: { type: "password", value: SECRET } }), 0o600);
  assert.equal((await rejection(loadAuth(badEntry))).code, "malformed");
});

test("getToken without a Discord credential rejects without secrets", async () => {
  const path = await file("other.json", JSON.stringify({ other: { type: "api_key", key: SECRET } }), 0o600);
  const store = await loadAuth(path);
  assert.equal((await rejection(credentialReader(store)("discord"))).code, "no_credential");
});
