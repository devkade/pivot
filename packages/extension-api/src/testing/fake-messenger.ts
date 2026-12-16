import { entryId } from "../entry.ts";
import type { ChannelAPI, ChannelPost } from "../channel-api.ts";
import type { HealthEntry } from "../health.ts";
import type { SourceCursors } from "../context.ts";
import type { ExtensionHandle } from "../handle.ts";
import type { TriggerAPI } from "../trigger-api.ts";
import { splitText, textLength, type TextLimit } from "../text.ts";
import { threadKey, type ThreadKey } from "../thread.ts";
import { parseCardMarker } from "../report.ts";
import type { Author, Receive, ReplyTarget, Trigger } from "../trigger.ts";
import type { SurfaceContractAdapter } from "./surface-driver.ts";

// The limit the fake platform carries: what a real Channel would declare. Tests that need a small one pass their own.
const FAKE_TEXT_LIMIT: TextLimit = { max: 2000, unit: "code-units" };

export interface FakeMessengerOptions {
  readonly name?: string;
  // Overrides FAKE_TEXT_LIMIT, for a test that wants a Channel too small to carry one line.
  readonly textLimit?: TextLimit;
  // Set false to model a messenger without openThread.
  readonly openThreads?: boolean;
  readonly now?: () => number;
  // Reuse a messenger a caller already built (a scaffolded package's own object) instead of a fresh one, so the driver
  // and the extension under test act on the same instance.
  readonly fake?: FakeMessenger;
}

// How far before `earlierAttemptAt` the in-doubt lookup reads the Thread, for clock skew between core and platform.
export const FAKE_LOOKUP_SKEW_MS = 60_000;

export interface SentMessage {
  readonly threadKey: ThreadKey;
  readonly text: string;
  readonly messageId: string;
}

export interface FakePost {
  readonly text: string;
  readonly addressed?: boolean;
  readonly inThread?: ThreadKey;
  readonly author?: Author;
  readonly replyTo?: ReplyTarget; // the post is a platform reply to this message
}

// Provides both TriggerAPI and ChannelAPI from one fake (issue 04: "fake-messenger.ts splits with it or provides
// both from one fake"), the way the Discord package provides both for one entry. `triggerApi`/`channelApi` let a
// test register it as a single Chord facet (a settings entry contributes once to the extension table); the flat
// methods below are what the contract suites and direct test manipulation use.
export interface FakeMessenger extends TriggerAPI, ChannelAPI {
  readonly kind: "surface";
  // Narrowed from TriggerAPI/ChannelAPI's optional `name?`: a settings-entry-registered fake always has one, so it
  // satisfies SurfaceExtension's required `name` (contributePivotExtension/definePivotExtensionFacet take it directly).
  readonly name: string;
  readonly textLimit: TextLimit;
  readonly triggerApi: TriggerAPI;
  readonly channelApi: ChannelAPI;
  readonly health: () => readonly HealthEntry[];
  // The watched channel as a Thread: the primary Thread of top-level posts.
  readonly channel: ThreadKey;
  // Every message the core sent, in order; a repeated messageId is recorded once.
  readonly sent: readonly SentMessage[];
  readonly openedThreads: readonly { readonly threadKey: ThreadKey; readonly startTriggerId: string; readonly title: string }[];
  // Errors thrown by `receive`; the fake keeps running, as a real extension must.
  readonly receiveFailures: readonly unknown[];
  // Triggers delivered but not yet resolved by `receive`.
  readonly unacknowledged: readonly Trigger[];
  // A person posts: the fake builds the Trigger, records it in the Thread's history, delivers it through `receive`
  // when the extension is started, and resolves after the delivery attempt.
  emit(post: FakePost): Promise<Trigger>;
  // Delivers Triggers again, as a platform redelivery would.
  replay(triggers: readonly Trigger[]): Promise<void>;
  redeliverUnacknowledged(): Promise<void>;
  // The bot's own account posts something (another client, or the platform echoing a send): never becomes a Trigger.
  echo(post: { readonly text: string; readonly inThread?: ThreadKey }): void;
  deleteThread(threadKey: ThreadKey): void;
  // Down: posts are recorded on the platform but not delivered. Back up after a drop: the extension catches up from its cursors.
  setConnected(connected: boolean): Promise<void>;
  // The next `count` sends throw, as a transport failure would.
  failNextSends(count: number): void;
  // The `n`th message this platform posts from now on throws, as a transport failure would: the first piece of a long
  // text lands and the second does not, which is the partial failure a Channel's `send` has to report as a failure.
  failPost(n: number): void;
  // The next `count` in-doubt lookups (send with earlierAttemptAt) throw, as a failed history read would.
  failNextLookups(count: number): void;
  // Retries every Thread whose delivery was rejected, from its cursor. Also runs before each new post is processed.
  catchUpBehind(): Promise<void>;
  // A new extension object over the same platform state, as after a crash: its memory (sent ids, cursors handle, behind
  // Threads) starts empty. Platform-side helpers on either object act on the shared platform.
  restart(): FakeMessenger;
  // What the bot posted into a Thread, in order.
  posts(threadKey: ThreadKey): readonly { readonly text: string; readonly messageId?: string }[];
}

const BOT_ID = "pivot-bot";

interface Entry {
  readonly trigger: Trigger;
  readonly bot: boolean;
  readonly postedAt: number;
}

// What survives a crash: the platform's messages, threads, and connection. Extension memory lives in each extension object.
interface Platform {
  readonly name: string;
  readonly now: () => number;
  readonly channel: ThreadKey;
  readonly openThreads: boolean;
  sequence: number;
  connected: boolean;
  connectionChangedAt: number;
  sendFailures: number;
  lookupFailures: number;
  // Counts down the messages this platform will post before one fails; undefined: none pending.
  postFailureAt: number | undefined;
  readonly textLimit: TextLimit;
  readonly history: Map<ThreadKey, Entry[]>;
  readonly gone: Set<ThreadKey>;
  readonly sent: SentMessage[];
  readonly botPosts: Map<ThreadKey, { text: string; messageId?: string }[]>;
  readonly opened: { threadKey: ThreadKey; startTriggerId: string; title: string }[];
  readonly receiveFailures: unknown[];
  readonly unacknowledged: Map<string, Trigger>;
  // The started extension object the platform delivers to.
  active: { ingest(thread: ThreadKey, trigger: Trigger): Promise<void>; reconnected(): Promise<void> } | undefined;
}

// Fake ids end in the platform sequence number, so "after" compares numerically ("" and "0" mean from the start).
function sequenceOf(id: string): number {
  const match = /(\d+)$/.exec(id);
  return match ? Number(match[1]) : 0;
}

function postEvidence(entry: Entry): ChannelPost {
  return { order: String(sequenceOf(entry.trigger.triggerId)), postedAt: entry.postedAt };
}

export function createFakeMessenger(options: FakeMessengerOptions = {}): FakeMessenger {
  const now = options.now ?? Date.now;
  const channel = threadKey("fake:channel");
  return build({
    name: options.name ?? "fake-messenger",
    now,
    channel,
    openThreads: options.openThreads !== false,
    sequence: 0,
    connected: true,
    connectionChangedAt: now(),
    sendFailures: 0,
    lookupFailures: 0,
    postFailureAt: undefined,
    textLimit: options.textLimit ?? FAKE_TEXT_LIMIT,
    history: new Map([[channel, []]]),
    gone: new Set(),
    sent: [],
    botPosts: new Map(),
    opened: [],
    receiveFailures: [],
    unacknowledged: new Map(),
    active: undefined,
  });
}

function confirmSend(platform: Platform, sentIds: Map<string, ChannelPost>, thread: ThreadKey, messageId: string, earlierAttemptAt: number): ChannelPost | undefined {
  const known = sentIds.get(messageId);
  if (known !== undefined) return known;
  if (platform.lookupFailures > 0) {
    platform.lookupFailures--;
    throw new Error("fake messenger: history lookup failed");
  }
  const since = earlierAttemptAt - FAKE_LOOKUP_SKEW_MS;
  const complete = platform.history.get(thread)?.findLast((entry) =>
    entry.bot && entry.postedAt >= since && entry.trigger.raw.messageId === messageId && entry.trigger.raw.finalChunk === true,
  );
  if (complete === undefined) return undefined;
  const post = postEvidence(complete);
  sentIds.set(messageId, post);
  return post;
}

function build(platform: Platform): FakeMessenger {
  const { name, now, channel } = platform;
  const source = { entry: entryId(name) };

  // Extension memory: lost on restart.
  let receive: Receive | undefined;
  let cursors: SourceCursors | undefined;
  const sentIds = new Map<string, ChannelPost>();
  const behind = new Set<ThreadKey>();
  // One serialized ingest queue for live events and catch-up, so order holds.
  let queue: Promise<void> = Promise.resolve();
  const serial = (work: () => Promise<void>): Promise<void> => {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  };

  function record(thread: ThreadKey, trigger: Trigger, bot: boolean): Entry {
    const list = platform.history.get(thread) ?? [];
    const entry = { trigger, bot, postedAt: now() };
    list.push(entry);
    platform.history.set(thread, list);
    return entry;
  }

  function postBot(thread: ThreadKey, text: string, messageId?: string, finalChunk?: boolean): Entry {
    const posted = platform.botPosts.get(thread) ?? [];
    posted.push(messageId === undefined ? { text } : { text, messageId });
    platform.botPosts.set(thread, posted);
    return record(
      thread,
      {
        source,
        triggerId: `bot-${++platform.sequence}`,
        threadKeys: [thread],
        author: { id: BOT_ID, name: "Pivot" },
        text,
        receivedAt: now(),
        addressed: false,
        raw: messageId === undefined ? {} : { messageId, finalChunk },
      },
      true,
    );
  }

  // True when receive took the Trigger.
  async function deliver(trigger: Trigger): Promise<boolean> {
    platform.unacknowledged.set(trigger.triggerId, trigger);
    if (!receive) return false;
    try {
      await receive(trigger);
      platform.unacknowledged.delete(trigger.triggerId);
      return true;
    } catch (error) {
      platform.receiveFailures.push(error);
      return false;
    }
  }

  // Delivers the person posts after the Thread's cursor, oldest first, and stops the Thread at the first rejection.
  async function catchUpThread(thread: ThreadKey, after: string): Promise<void> {
    behind.delete(thread);
    const from = sequenceOf(after);
    for (const entry of platform.history.get(thread) ?? []) {
      if (entry.bot || sequenceOf(entry.trigger.triggerId) <= from) continue;
      if (!receive) return;
      if (!(await deliver(entry.trigger))) {
        behind.add(thread);
        return;
      }
    }
  }

  async function catchUp(only?: ReadonlySet<ThreadKey>): Promise<void> {
    if (!cursors || !receive) return;
    for (const cursor of await cursors.list(source)) {
      if (only && !only.has(cursor.threadKey)) continue;
      if (platform.gone.has(cursor.threadKey)) continue;
      await catchUpThread(cursor.threadKey, cursor.after);
    }
  }

  const retryBehind = (): Promise<void> => (behind.size === 0 ? Promise.resolve() : catchUp(new Set(behind)));

  const self = {
    async ingest(thread: ThreadKey, trigger: Trigger) {
      await serial(async () => {
        // The S1a core passes no cursors: no catch-up, every live event is delivered as it comes.
        if (!cursors) {
          await deliver(trigger);
          return;
        }
        // The post is already in history: a Thread that was behind took it (or stopped before it) in its catch-up, and
        // delivering it live now would repeat it or skip ahead.
        const wasBehind = behind.has(thread);
        await retryBehind();
        if (wasBehind || behind.has(thread)) return;
        if (!(await deliver(trigger))) behind.add(thread);
      });
    },
    async reconnected() {
      await serial(() => catchUp());
    },
  };

  const fake: FakeMessenger = {
    kind: "surface",
    name,
    textLimit: platform.textLimit,
    channel,
    // `this`, not the closed-over `fake` variable: a prototype wrapper (`Object.create(fake)` with its own
    // `start` override, as a hot-reload test uses to track calls) must resolve back to itself, not the original.
    get triggerApi(): TriggerAPI {
      return this;
    },
    get channelApi(): ChannelAPI {
      return this;
    },
    homeThread: () => channel,
    get sent() {
      return platform.sent;
    },
    get openedThreads() {
      return platform.opened;
    },
    get receiveFailures() {
      return platform.receiveFailures;
    },
    get unacknowledged() {
      return [...platform.unacknowledged.values()];
    },

    async start(onReceive, context): Promise<ExtensionHandle> {
      receive = onReceive;
      cursors = context?.cursors;
      platform.active = self;
      if (cursors) {
        const known = await cursors.list(source);
        if (!known.some((c) => c.threadKey === channel)) {
          const newest = (platform.history.get(channel) ?? []).at(-1)?.trigger.triggerId ?? "0";
          await cursors.seed(source, channel, newest);
        }
        await serial(() => catchUp());
      }
      return {
        async stop() {
          receive = undefined;
          if (platform.active === self) platform.active = undefined;
        },
      };
    },

    async send(thread, text, messageId, attempt) {
      if (platform.gone.has(thread)) return "gone";
      if (!platform.connected || platform.sendFailures > 0) {
        if (platform.sendFailures > 0) platform.sendFailures--;
        throw new Error("fake messenger: send failed");
      }
      const known = sentIds.get(messageId);
      if (known !== undefined) return { status: "sent", post: known };
      // What the platform carries: a longer text goes out as several messages, in order, each within the declared limit.
      // Like the Discord messenger, the test messenger strips a numbered card's machine marker before posting.
      const marker = parseCardMarker(text);
      const visible = marker === undefined ? text : marker.text;
      const pieces = splitText(visible, platform.textLimit);
      if (attempt?.earlierAttemptAt !== undefined) {
        const post = confirmSend(platform, sentIds, thread, messageId, attempt.earlierAttemptAt);
        if (post !== undefined) return { status: "sent", post };
      }
      let last: Entry | undefined;
      for (const [index, piece] of pieces.entries()) {
        const size = textLength(piece, platform.textLimit.unit);
        if (size > platform.textLimit.max) {
          throw new Error(`fake messenger: a piece of ${size} ${platform.textLimit.unit} is over the declared limit of ${platform.textLimit.max}`);
        }
        if (platform.postFailureAt !== undefined) {
          platform.postFailureAt -= 1;
          if (platform.postFailureAt <= 0) {
            platform.postFailureAt = undefined;
            throw new Error("fake messenger: post failed");
          }
        }
        last = postBot(thread, piece, messageId, index === pieces.length - 1);
      }
      platform.sent.push({ threadKey: thread, text: visible, messageId });
      if (last === undefined) return "sent";
      const post = postEvidence(last);
      sentIds.set(messageId, post);
      return { status: "sent", post };
    },

    async confirmSend(thread, _text, messageId, earlierAttemptAt) {
      const post = confirmSend(platform, sentIds, thread, messageId, earlierAttemptAt);
      return post === undefined ? undefined : { status: "sent", post };
    },

    async latestPost(thread) {
      const last = platform.history.get(thread)?.at(-1);
      return last === undefined ? null : postEvidence(last);
    },

    async openThread(trigger, title) {
      const key = threadKey(`fake:thread:${trigger.triggerId}`);
      if (!platform.history.has(key)) {
        platform.history.set(key, []);
        platform.opened.push({ threadKey: key, startTriggerId: trigger.triggerId, title });
      }
      return key;
    },

    async context(thread, contextOptions) {
      const all = (platform.history.get(thread) ?? []).map((e) => e.trigger);
      const limit = contextOptions?.limit;
      if (limit === undefined) return all;
      return limit <= 0 ? [] : all.slice(-limit);
    },

    // `{thread:<key>}` in the text points at that Thread.
    references(trigger) {
      const found: ThreadKey[] = [];
      for (const match of trigger.text.matchAll(/\{thread:([^}\s]+)\}/g)) {
        const key = threadKey(match[1]!);
        if (!found.includes(key)) found.push(key);
      }
      return found;
    },

    attachable(key) {
      return key !== channel;
    },

    health(): readonly HealthEntry[] {
      return [
        {
          key: "connection",
          status: platform.connected ? "ok" : "down",
          detail: platform.connected ? "connected" : "disconnected",
          updatedAt: platform.connectionChangedAt,
        },
      ];
    },

    async emit(post) {
      const thread = post.inThread ?? channel;
      if (platform.gone.has(thread)) throw new Error(`fake messenger: thread ${thread} is gone`);
      const triggerId = `msg-${++platform.sequence}`;
      const trigger: Trigger = {
        source,
        triggerId,
        threadKeys: [thread],
        author: post.author ?? { id: "person-1", name: "Person" },
        text: post.text,
        receivedAt: now(),
        addressed: post.addressed ?? true,
        raw: { messageId: triggerId },
        ...(post.replyTo === undefined ? {} : { replyTo: post.replyTo }),
      };
      record(thread, trigger, false);
      if (platform.connected && platform.active) await platform.active.ingest(thread, trigger);
      else platform.unacknowledged.set(trigger.triggerId, trigger);
      return trigger;
    },

    async replay(triggers) {
      for (const trigger of triggers) await deliver(trigger);
    },

    async redeliverUnacknowledged() {
      for (const trigger of [...platform.unacknowledged.values()]) await deliver(trigger);
    },

    echo(post) {
      postBot(post.inThread ?? channel, post.text);
    },

    deleteThread(thread) {
      platform.gone.add(thread);
    },

    async setConnected(next) {
      if (platform.connected === next) return;
      platform.connected = next;
      platform.connectionChangedAt = now();
      if (next) await platform.active?.reconnected();
    },

    failNextSends(count) {
      platform.sendFailures = count;
    },

    failPost(n) {
      platform.postFailureAt = n;
    },

    failNextLookups(count) {
      platform.lookupFailures = count;
    },

    async catchUpBehind() {
      await serial(retryBehind);
    },

    restart() {
      return build(platform);
    },

    posts(thread) {
      return platform.botPosts.get(thread) ?? [];
    },
  };

  if (!platform.openThreads) delete (fake as { openThread?: unknown }).openThread;
  return fake;
}

export function createFakeMessengerAdapter(options: FakeMessengerOptions = {}): SurfaceContractAdapter {
  let fake = options.fake ?? createFakeMessenger(options);
  return {
    get extension() {
      return fake;
    },
    driver: {
      channelThread: () => fake.channel,
      async personPosts(post) {
        await fake.emit(post);
      },
      async botPosts(post) {
        fake.echo(post);
      },
      async deleteThread(thread) {
        fake.deleteThread(thread);
      },
      failPost(n) {
        fake.failPost(n);
      },
      async posts(thread) {
        return fake.posts(thread);
      },
      async setConnection(up) {
        await fake.setConnected(up);
      },
      async restart() {
        fake = fake.restart();
        return fake;
      },
      async settle() {
        await fake.catchUpBehind();
      },
      referenceText: (thread) => `see {thread:${thread}}`,
      async attachableExamples() {
        return { stream: fake.channel, conversation: threadKey("fake:thread:msg-1") };
      },
    },
  };
}
