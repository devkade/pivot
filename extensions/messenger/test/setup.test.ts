import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import type { SetupChoice, SetupContext } from "@pivot/extension-api";
import { messengerSettings, setup as runSetup, SetupError } from "../src/index.ts";
import type { SetupDeps } from "../src/setup.ts";

const TOKEN_ONE = "token-one-must-never-appear-in-an-error";
const TOKEN_TWO = "token-two-must-never-appear-in-an-error";

const home = await mkdtemp(join(tmpdir(), "pivot-setup-home-"));
after(() => rm(home, { recursive: true, force: true }));

async function credentialFile(content: unknown, dir = home): Promise<string> {
  const target = join(dir, ".config", "agent-messenger");
  await mkdir(target, { recursive: true });
  await writeFile(join(target, "discordbot-credentials.json"), typeof content === "string" ? content : JSON.stringify(content));
  return dir;
}

const goodFile = {
  current: { bot_id: "B1" },
  current_server: null,
  servers: {},
  bots: { B1: { bot_id: "B1", bot_name: "one", token: TOKEN_ONE }, B2: { bot_id: "B2", bot_name: "two", token: TOKEN_TWO } },
};

// Every call reads the temp store under the context's home, never the real agent-messenger directory.
function setup(ctx: SetupContext, deps: SetupDeps = {}) {
  return runSetup(ctx, { configDir: join(ctx.homeDir, ".config", "agent-messenger"), ...deps });
}

interface Api {
  me: Record<string, unknown>;
  guilds: { id: string; name: string }[];
  channels: { id: string; name: string; type: number; position?: number }[];
}
const api = (over: Partial<Api> = {}): Api => ({
  me: { id: "B1", bot: true, username: "Pivot Bot" },
  guilds: [
    { id: "G1", name: "First" },
    { id: "G2", name: "Second" },
  ],
  channels: [
    { id: "C2", name: "later", type: 0, position: 2 },
    { id: "V1", name: "voice", type: 2 },
    { id: "C1", name: "general", type: 0, position: 1 },
  ],
  ...over,
});

function fakeFetch(state: Api, seen: { url: string; auth: string | undefined }[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
    const route = url.replace("https://discord.com/api/v10", "");
    if (route === "/users/@me") return Response.json(state.me);
    if (route === "/users/@me/guilds") return Response.json(state.guilds);
    if (/^\/guilds\/[^/]+\/channels$/.test(route)) return Response.json(state.channels);
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

function context(options: Record<string, string> = {}, picks: (question: string, choices: readonly SetupChoice[]) => string = (_q, c) => c[0]!.value): {
  ctx: SetupContext;
  asked: { question: string; choices: readonly SetupChoice[] }[];
} {
  const asked: { question: string; choices: readonly SetupChoice[] }[] = [];
  return {
    asked,
    ctx: {
      entryId: "chat",
      homeDir: home,
      options,
      async choose(question, choices) {
        asked.push({ question, choices });
        return picks(question, choices);
      },
    },
  };
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof SetupError, `a SetupError, got ${String(error)}`);
    assert.ok(!error.message.includes(TOKEN_ONE) && !error.message.includes(TOKEN_TWO), "no token in the error");
    return error;
  }
  assert.fail("expected a rejection");
}

describe("messenger setup", () => {
  it("takes the current bot, verifies it through /users/@me and returns the credential and settings the user chose", async () => {
    await credentialFile(goodFile);
    const seen: { url: string; auth: string | undefined }[] = [];
    const { ctx, asked } = context({}, (question, choices) => (question.includes("server") ? "G2" : choices.find((c) => c.value === "C2")!.value));
    const result = await setup(ctx, { fetch: fakeFetch(api(), seen) });
    assert.deepEqual(result, { settings: { botId: "B1", guildId: "G2", channelId: "C2" } });
    assert.ok(!JSON.stringify(result).includes(TOKEN_ONE), "setup hands back no token");
    assert.equal(compile(messengerSettings).check(result.settings), true);
    assert.ok(seen.every((call) => call.auth === `Bot ${TOKEN_ONE}`), "every call uses the stored bot token");
    assert.deepEqual(asked[1]!.choices.map((c) => c.value), ["C1", "C2"], "text channels only, in channel order");
  });

  it("always asks which server, even with one, and never defaults to the first", async () => {
    await credentialFile(goodFile);
    const { ctx, asked } = context();
    await setup(ctx, { fetch: fakeFetch(api({ guilds: [{ id: "G9", name: "Only" }] })) });
    assert.equal(asked[0]!.choices.length, 1);
    assert.match(asked[0]!.question, /server/);
    const second = context({}, (_question, choices) => choices[choices.length - 1]!.value);
    const result = await setup(second.ctx, { fetch: fakeFetch(api()) });
    assert.equal((result.settings as { guildId: string }).guildId, "G2");
  });

  it("--bot selects another bot than the file's current one", async () => {
    await credentialFile(goodFile);
    const seen: { url: string; auth: string | undefined }[] = [];
    const { ctx } = context({ bot: "B2" });
    const result = await setup(ctx, { fetch: fakeFetch(api({ me: { id: "B2", bot: true, username: "two" } }), seen) });
    assert.ok(seen.every((call) => call.auth === `Bot ${TOKEN_TWO}`), "the selected bot's token verifies it");
    assert.equal((result.settings as { botId: string }).botId, "B2");
  });

  it("rejects a token that is not a bot token, or belongs to another bot", async () => {
    await credentialFile(goodFile);
    const notBot = await rejection(setup(context().ctx, { fetch: fakeFetch(api({ me: { id: "B1", bot: false } })) }));
    assert.match(notBot.message, /not a bot token/);
    const otherBot = await rejection(setup(context().ctx, { fetch: fakeFetch(api({ me: { id: "OTHER", bot: true } })) }));
    assert.match(otherBot.message, /different bot/);
  });

  it("rejects a token Discord refuses, naming only the status", async () => {
    await credentialFile(goodFile);
    const refusing = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    assert.match((await rejection(setup(context().ctx, { fetch: refusing }))).message, /HTTP 401/);
  });

  it("fails clearly when the store is unreadable, the bot or its token is missing, or when no bot is selected", async () => {
    const empty = await mkdtemp(join(tmpdir(), "pivot-setup-empty-"));
    try {
      const noFile = { ...context().ctx, homeDir: empty };
      assert.match((await rejection(setup(noFile, { fetch: fakeFetch(api()) }))).message, /no bot selected: pass --bot <id>; agent-messenger lists no bots/);
      await credentialFile("not json {", empty);
      assert.match((await rejection(setup(noFile, { fetch: fakeFetch(api()) }))).message, /credential store cannot be read/);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
    await credentialFile({ ...goodFile, current: null });
    assert.match((await rejection(setup(context().ctx, { fetch: fakeFetch(api()) }))).message, /no bot selected: pass --bot/);
    await credentialFile(goodFile);
    assert.match((await rejection(setup(context({ bot: "NOPE" }).ctx, { fetch: fakeFetch(api()) }))).message, /no token for bot NOPE/);
  });
});
