import { connectOperator, OperatorCallError, type ChatFollowUpdate, type ChatHistoryResult, type OperatorClient } from "@pivot/host";

export type ConversationEntry = ChatHistoryResult["items"][number];
export type ConversationRef = "main" | { readonly ticketId: string };
export type ConversationKey = "main" | `ticket:${string}`;

export function keyOf(conversation: ConversationRef): ConversationKey {
  return conversation === "main" ? "main" : `ticket:${conversation.ticketId}`;
}

export interface FollowListener {
  readonly onEntries: (entries: readonly ConversationEntry[]) => void;
  // The operator ended the follow (Pivot closed or restarted); the browser reopens it with its newest id.
  readonly onEnd: () => void;
}

interface Follow {
  readonly listeners: Set<FollowListener>;
  // Settles once the operator subscription is open; cancelling before then awaits it first.
  readonly ready: Promise<{ cancel(): Promise<string | undefined> }>;
}

const unavailable = (cause: unknown): OperatorCallError =>
  cause instanceof OperatorCallError ? cause : new OperatorCallError({ code: "unavailable", message: cause instanceof Error ? cause.message : "the operator connection is unavailable" });

// Owns one lazy operator connection and a registry of live follows, each shared by every browser subscriber of
// that conversation and cancelled once the last one leaves. Reconnects on the next call after a drop.
export class Hub {
  readonly #socketPath: string;
  #client: OperatorClient | undefined;
  #connecting: Promise<OperatorClient> | undefined;
  readonly #follows = new Map<ConversationKey, Follow>();

  constructor(socketPath: string) {
    this.#socketPath = socketPath;
  }

  async #connect(): Promise<OperatorClient> {
    if (this.#client) return this.#client;
    if (this.#connecting) return this.#connecting;
    const connecting = connectOperator(this.#socketPath)
      .then((client) => {
        this.#client = client;
        void client.closed.then(() => {
          if (this.#client === client) this.#client = undefined;
        });
        return client;
      })
      .finally(() => {
        this.#connecting = undefined;
      });
    this.#connecting = connecting;
    return connecting;
  }

  async call<T>(service: string, member: string, args?: unknown): Promise<T> {
    let client: OperatorClient;
    try {
      client = await this.#connect();
    } catch (error) {
      throw unavailable(error);
    }
    try {
      return await client.call<T>(service, member, args);
    } catch (error) {
      throw unavailable(error);
    }
  }

  // Joins the shared follow of `conversation`, opening it on the operator the first time anyone joins. `after`
  // seeds the catch-up window only for the subscriber that opens it; later joiners see entries from when they join.
  async join(conversation: ConversationRef, after: string | undefined, listener: FollowListener): Promise<() => void> {
    const key = keyOf(conversation);
    let follow = this.#follows.get(key);
    if (!follow) {
      const listeners = new Set<FollowListener>([listener]);
      const ready = (async () => {
        const client = await this.#connect();
        const sub = await client.subscribe("chat", "follow", { conversation, ...(after === undefined ? {} : { after }) }, (update) => {
          for (const each of listeners) each.onEntries((update as ChatFollowUpdate).entries);
        });
        void sub.ended.then(() => {
          if (this.#follows.get(key) === created) this.#follows.delete(key);
          for (const each of [...listeners]) each.onEnd();
        });
        return sub;
      })();
      const created: Follow = { listeners, ready };
      follow = created;
      this.#follows.set(key, follow);
      try {
        await ready;
      } catch (error) {
        this.#follows.delete(key);
        throw unavailable(error);
      }
    } else {
      follow.listeners.add(listener);
    }
    const active = follow;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      active.listeners.delete(listener);
      if (active.listeners.size === 0 && this.#follows.get(key) === active) {
        this.#follows.delete(key);
        void active.ready.then((sub) => sub.cancel()).catch(() => undefined);
      }
    };
  }
}
