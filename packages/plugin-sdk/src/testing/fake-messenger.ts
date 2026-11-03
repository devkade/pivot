import type { HealthEntry } from "../health.ts";
import type { MessengerPlugin, PluginHandle } from "../plugin.ts";
import { threadKey, type ThreadKey } from "../thread.ts";
import type { Author, Receive, Trigger } from "../trigger.ts";
import type { MessengerContractAdapter } from "./messenger-contract.ts";

export interface FakeMessengerOptions {
  readonly name?: string;
  readonly instance?: string;
  // Set false to model a messenger without openThread.
  readonly openThreads?: boolean;
  readonly now?: () => number;
}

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
}

export interface FakeMessenger extends MessengerPlugin {
  // The watched channel as a Thread: the primary Thread of top-level posts.
  readonly channel: ThreadKey;
  // Every message the core sent, in order; a repeated messageId is recorded once.
  readonly sent: readonly SentMessage[];
  readonly openedThreads: readonly { readonly threadKey: ThreadKey; readonly startTriggerId: string; readonly title: string }[];
  // Errors thrown by `receive`; the fake keeps running, as a real plugin must.
  readonly receiveFailures: readonly unknown[];
  // Triggers delivered but not yet resolved by `receive`.
  readonly unacknowledged: readonly Trigger[];
  // A person posts: the fake builds the Trigger, records it in the Thread's history, delivers it through `receive`
  // when the plugin is started, and resolves after the delivery attempt.
  emit(post: FakePost): Promise<Trigger>;
  // Delivers Triggers again, as reconnect catch-up would.
  replay(triggers: readonly Trigger[]): Promise<void>;
  redeliverUnacknowledged(): Promise<void>;
  // The bot's own account posts something (another client, or the platform echoing a send): never becomes a Trigger.
  echo(post: { readonly text: string; readonly inThread?: ThreadKey }): void;
  deleteThread(threadKey: ThreadKey): void;
  setConnected(connected: boolean): void;
  // The next `count` sends throw, as a transport failure would.
  failNextSends(count: number): void;
  // What the bot posted into a Thread, in order.
  posts(threadKey: ThreadKey): readonly { readonly text: string; readonly messageId?: string }[];
}

const BOT_ID = "pivot-bot";

export function createFakeMessenger(options: FakeMessengerOptions = {}): FakeMessenger {
  const name = options.name ?? "fake-messenger";
  const instance = options.instance ?? "test";
  const now = options.now ?? Date.now;
  const channel = threadKey("fake:channel");

  let receive: Receive | undefined;
  let sequence = 0;
  let connected = true;
  let connectionChangedAt = now();
  let sendFailures = 0;
  const history = new Map<ThreadKey, Trigger[]>([[channel, []]]);
  const gone = new Set<ThreadKey>();
  const sentIds = new Set<string>();
  const sent: SentMessage[] = [];
  const botPosts = new Map<ThreadKey, { text: string; messageId?: string }[]>();
  const opened: { threadKey: ThreadKey; startTriggerId: string; title: string }[] = [];
  const receiveFailures: unknown[] = [];
  const unacknowledged = new Map<string, Trigger>();

  const source = { plugin: name, instance };

  function record(thread: ThreadKey, trigger: Trigger): void {
    const list = history.get(thread) ?? [];
    list.push(trigger);
    history.set(thread, list);
  }

  async function deliver(trigger: Trigger): Promise<void> {
    unacknowledged.set(trigger.triggerId, trigger);
    if (!receive) return;
    try {
      await receive(trigger);
      unacknowledged.delete(trigger.triggerId);
    } catch (error) {
      receiveFailures.push(error);
    }
  }

  const fake: FakeMessenger = {
    kind: "messenger",
    name,
    channel,
    get sent() {
      return sent;
    },
    get openedThreads() {
      return opened;
    },
    get receiveFailures() {
      return receiveFailures;
    },
    get unacknowledged() {
      return [...unacknowledged.values()];
    },

    async start(onReceive): Promise<PluginHandle> {
      receive = onReceive;
      return {
        async stop() {
          receive = undefined;
        },
      };
    },

    async send(thread, text, messageId) {
      if (gone.has(thread)) return "gone";
      if (!connected || sendFailures > 0) {
        if (sendFailures > 0) sendFailures--;
        throw new Error("fake messenger: send failed");
      }
      if (sentIds.has(messageId)) return "sent";
      sentIds.add(messageId);
      sent.push({ threadKey: thread, text, messageId });
      const posted = botPosts.get(thread) ?? [];
      posted.push({ text, messageId });
      botPosts.set(thread, posted);
      record(thread, {
        source,
        triggerId: `bot-${++sequence}`,
        threadKeys: [thread],
        author: { id: BOT_ID, name: "Pivot" },
        text,
        receivedAt: now(),
        addressed: false,
        raw: { messageId },
      });
      return "sent";
    },

    async openThread(trigger, title) {
      const key = threadKey(`fake:thread:${trigger.triggerId}`);
      if (!history.has(key)) {
        history.set(key, []);
        opened.push({ threadKey: key, startTriggerId: trigger.triggerId, title });
      }
      return key;
    },

    async threadContext(thread, contextOptions) {
      const all = history.get(thread) ?? [];
      const limit = contextOptions?.limit;
      if (limit === undefined) return [...all];
      return limit <= 0 ? [] : all.slice(-limit);
    },

    health(): readonly HealthEntry[] {
      return [
        {
          key: "connection",
          status: connected ? "ok" : "down",
          detail: connected ? "connected" : "disconnected",
          updatedAt: connectionChangedAt,
        },
      ];
    },

    async emit(post) {
      const thread = post.inThread ?? channel;
      if (gone.has(thread)) throw new Error(`fake messenger: thread ${thread} is gone`);
      const triggerId = `msg-${++sequence}`;
      const trigger: Trigger = {
        source,
        triggerId,
        threadKeys: [thread],
        author: post.author ?? { id: "person-1", name: "Person" },
        text: post.text,
        receivedAt: now(),
        addressed: post.addressed ?? true,
        raw: { messageId: triggerId },
      };
      record(thread, trigger);
      await deliver(trigger);
      return trigger;
    },

    async replay(triggers) {
      for (const trigger of triggers) await deliver(trigger);
    },

    async redeliverUnacknowledged() {
      for (const trigger of [...unacknowledged.values()]) await deliver(trigger);
    },

    echo(post) {
      const thread = post.inThread ?? channel;
      const posted = botPosts.get(thread) ?? [];
      posted.push({ text: post.text });
      botPosts.set(thread, posted);
      record(thread, {
        source,
        triggerId: `bot-${++sequence}`,
        threadKeys: [thread],
        author: { id: BOT_ID, name: "Pivot" },
        text: post.text,
        receivedAt: now(),
        addressed: false,
        raw: {},
      });
    },

    deleteThread(thread) {
      gone.add(thread);
    },

    setConnected(next) {
      if (connected === next) return;
      connected = next;
      connectionChangedAt = now();
    },

    failNextSends(count) {
      sendFailures = count;
    },

    posts(thread) {
      return botPosts.get(thread) ?? [];
    },
  };

  if (options.openThreads === false) delete (fake as { openThread?: unknown }).openThread;
  return fake;
}

export function createFakeMessengerAdapter(options: FakeMessengerOptions = {}): MessengerContractAdapter {
  const fake = createFakeMessenger(options);
  return {
    plugin: fake,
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
      async posts(thread) {
        return fake.posts(thread);
      },
      async setConnection(up) {
        fake.setConnected(up);
      },
      async settle() {},
    },
  };
}
