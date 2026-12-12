// Shared between trigger-contract.ts and channel-contract.ts (issue 04 split messenger-contract.ts along the inbound
// / outbound seam; this file is "the rest shared"): the platform-side driver and the session plumbing both suites
// drive an adapter through.
import type { ChannelAPI } from "../channel-api.ts";
import type { ExtensionHandle } from "../handle.ts";
import type { StartResult } from "../handle.ts";
import type { TriggerAPI } from "../trigger-api.ts";
import type { ThreadKey } from "../thread.ts";
import type { Receive, Trigger } from "../trigger.ts";
import { createFakeSourceContext } from "./fake-source-context.ts";
import { createMemoryCursors, type MemoryCursors } from "./contract.ts";

// What a test needs from the platform side of an adapter. For the fake it pokes the fake; for the Discord adapter it
// drives a fake transport (no network). Every method resolves once the adapter has processed the event.
export interface SurfaceDriver {
  // The watched channel as a Thread: the primary Thread of a top-level post.
  channelThread(): ThreadKey;
  // A person posts. `inThread` omitted: a top-level post in the watched channel.
  personPosts(post: { text: string; addressed: boolean; inThread?: ThreadKey }): Promise<void>;
  // The bot's own account posts something. The extension must not turn it into a Trigger.
  botPosts(post: { text: string; inThread?: ThreadKey }): Promise<void>;
  deleteThread(threadKey: ThreadKey): Promise<void>;
  // The `n`th message the bot posts from now on fails, as a transport error would: a long text's first piece lands and
  // its second does not, so the contract can tell a partial send from a successful one.
  failPost(n: number): void;
  // What the platform shows Pivot posted into the Thread, oldest first.
  posts(threadKey: ThreadKey): Promise<readonly { readonly text: string }[]>;
  // The connection to the platform drops (false) or returns (true). Events posted while it is down are not delivered and
  // not replayed by the platform: the extension finds them by catching up from its cursors when the connection returns.
  setConnection(up: boolean): Promise<void>;
  // A new extension object over the same platform state, as after a crash: everything the old object kept in memory is
  // gone, what the platform shows stays. The old object is not used again. Omit it when the adapter cannot model that.
  restart?(): Promise<SurfaceContractExtension>;
  // Resolves when every platform event so far has been processed, including catch-up and the retry of a Thread whose
  // delivery was rejected, so "nothing arrived" can be asserted.
  settle(): Promise<void>;
  // A text that points at `thread` the way a person would on this platform (a link, a mention). Omit it when the extension
  // has no `references`.
  referenceText?(thread: ThreadKey): string;
  // A Thread that is a channel stream and one that is a conversation (a Ticket's thread). Omit it when the extension has no attachable.
  attachableExamples?(): Promise<{ readonly stream: ThreadKey; readonly conversation: ThreadKey }>;
}

// Both TriggerAPI and ChannelAPI: a surface entry may implement one or the other, but the shared driver and the fake
// implement both on one object (issue 04's "provides both from one fake"), so each contract suite reads the half it
// needs off the same adapter.
export type SurfaceContractExtension = TriggerAPI & ChannelAPI;

export interface SurfaceContractAdapter {
  readonly extension: SurfaceContractExtension;
  readonly driver: SurfaceDriver;
  dispose?(): Promise<void> | void;
}

export type MakeSurfaceAdapter = () => SurfaceContractAdapter | Promise<SurfaceContractAdapter>;

export interface Session {
  readonly adapter: SurfaceContractAdapter;
  readonly triggers: Trigger[];
  readonly cursors: MemoryCursors;
  readonly handle: ExtensionHandle | undefined;
  close(): Promise<void>;
}

// Plays the core's receive: the cursor moves only when the Trigger was taken.
export function recording(cursors: MemoryCursors, receive: Receive): Receive {
  return async (trigger) => {
    await receive(trigger);
    cursors.record(trigger);
  };
}

export async function startExtension(extension: SurfaceContractExtension, receive: Receive, cursors: MemoryCursors): Promise<ExtensionHandle | undefined> {
  const result: StartResult = await extension.start(receive, createFakeSourceContext({ cursors }));
  return result ?? undefined;
}

export async function openSession(makeAdapter: MakeSurfaceAdapter, receive?: Receive): Promise<Session> {
  const adapter = await makeAdapter();
  const cursors = createMemoryCursors();
  const triggers: Trigger[] = [];
  const collect: Receive = async (trigger) => {
    triggers.push(trigger);
  };
  const handle = await startExtension(adapter.extension, recording(cursors, receive ?? collect), cursors);
  return {
    adapter,
    triggers,
    cursors,
    handle,
    async close() {
      await handle?.stop();
      await adapter.dispose?.();
    },
  };
}

export async function inSession(
  makeAdapter: MakeSurfaceAdapter,
  body: (session: Session) => Promise<void | { readonly skip: string }>,
  receive?: Receive,
): Promise<void | { readonly skip: string }> {
  const session = await openSession(makeAdapter, receive);
  try {
    return await body(session);
  } finally {
    await session.close();
  }
}
