import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createSettingsFile, SettingsRefused, type SettingsFile } from "../src/settings-file.ts";

const root = await mkdtemp(join(tmpdir(), "pivot-settings-file-"));
after(() => rm(root, { recursive: true, force: true }));

let count = 0;
async function fixture(): Promise<{ path: string; backups: string }> {
  const dir = join(root, String(count++));
  await mkdir(dir);
  const path = join(dir, "config.json");
  await writeFile(path, `${JSON.stringify({ models: { main: "m1" }, extensions: { room: { enabled: true } } }, null, 2)}\n`);
  return { path, backups: join(dir, "backups") };
}

// What a panel does: read the whole file, change its own key, write the whole file back. The check is slow on purpose,
// so the other edit starts while this one is between its read and its rename.
function edit(file: SettingsFile, change: (root: Record<string, any>) => void, checkMs: number): Promise<void> {
  return file.exclusive(async () => {
    const next = structuredClone(await file.read()) as Record<string, any>;
    change(next);
    await file.replace(next, () => new Promise((resolve) => setTimeout(resolve, checkMs)));
  });
}

const modelChange = (r: Record<string, any>): void => void (r.models.main = "m2");
const entryChange = (r: Record<string, any>): void => void (r.extensions.room.enabled = false);

test("a model change and an entry change made together both land: the second edit reads the first one's file", async () => {
  const { path, backups } = await fixture();
  const file = createSettingsFile({ path, backupDir: backups, now: () => new Date("2026-11-13T01:02:03.000Z") });
  let seenByEntryEdit: unknown;
  await Promise.all([
    edit(file, modelChange, 50),
    edit(file, (r) => {
      seenByEntryEdit = r.models.main;
      entryChange(r);
    }, 0),
  ]);
  // Without the one queue the entry edit reads the file before the slow model write lands, and its own write puts m1 back.
  assert.equal(seenByEntryEdit, "m2", "the entry edit read the file the model edit wrote");
  const written = JSON.parse(await readFile(path, "utf8"));
  assert.equal(written.models.main, "m2");
  assert.equal(written.extensions.room.enabled, false);
  assert.equal((await readdir(backups)).length, 2, "one backup per write even at the same timestamp");
});

test("two writers cannot edit the same config through different paths", async () => {
  const { path, backups } = await fixture();
  const alias = join(path, "..", "alias.json");
  await symlink(path, alias);
  const first = createSettingsFile({ path, backupDir: backups });
  const second = createSettingsFile({ path: alias, backupDir: backups });
  const checking = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const saving = first.exclusive(() => first.replace({ first: true }, async () => {
    checking.resolve();
    await finish.promise;
  }));
  await Promise.race([checking.promise, saving]);
  try {
    await assert.rejects(edit(second, entryChange, 0), { name: "SettingsRefused", message: /being edited/ });
  } finally {
    finish.resolve();
    await saving;
  }
  await second.exclusive(async () => second.replace({ ...(await second.read()), second: true }, async () => {}));
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { first: true, second: true });
});

test("a refused copy leaves the file untouched, names the settings file and frees the queue for the next edit", async () => {
  const { path, backups } = await fixture();
  const file = createSettingsFile({ path, backupDir: backups });
  const before = await readFile(path, "utf8");
  const refused = file.exclusive(async () =>
    file.replace({ broken: true }, async (candidate) => {
      throw new Error(`Settings file ${candidate} is invalid`);
    }),
  );
  await assert.rejects(refused, (error: unknown) => error instanceof SettingsRefused && error.message === `Settings file ${path} is invalid`);
  assert.equal(await readFile(path, "utf8"), before);
  assert.deepEqual((await readdir(join(path, ".."))).sort(), ["config.json"], "no copy is left beside the file");
  await edit(file, modelChange, 0);
  assert.equal(JSON.parse(await readFile(path, "utf8")).models.main, "m2");
});
