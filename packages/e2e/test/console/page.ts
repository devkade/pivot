// The console page in a real browser, against the host's real HTTP server and the page's real files. The core behind the
// server is a fake that serves fixed Tickets and conversations, records what the page sends and streams nothing live:
// the page is what is under test, not Pivot.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Models } from "@earendil-works/pi-ai";
import type { ConsoleCore } from "@pivot/core";
import type { ReportFields } from "@pivot/extension-api";
import { startHostServer, type HostServer } from "@pivot/host";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

const STATIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../host/src/server/static");

export interface FakeEntry {
  readonly id: string;
  readonly at: number;
  readonly kind: string;
  readonly text?: string;
  readonly reportFields?: ReportFields;
  // A tool step's fields, as the core writes them.
  readonly tool?: string;
  readonly args?: string;
  readonly callId?: string;
  readonly isError?: boolean;
  // An assistant line's turn, as the core writes it (core/src/entries.ts): "provider/model", the level and the usage.
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly usage?: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number; readonly totalTokens: number; readonly cost: number };
}

export interface FakeTicket {
  readonly ticketId: string;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: number;
}

export interface ConsoleFixture {
  readonly tickets: readonly FakeTicket[];
  /** Entries per conversation: `main`, or a Ticket's id. */
  readonly entries: Readonly<Record<string, readonly FakeEntry[]>>;
}

export interface ConsoleServer {
  readonly url: string;
  /** The bodies of every POST /api/say and /api/deliver, in order. */
  readonly sent: { readonly route: "say" | "deliver"; readonly body: unknown }[];
  /** Hands `entries` to every open follow of `conversation` ("main" or a Ticket id), as the core does when one is written. */
  push(conversation: string, entries: readonly FakeEntry[]): void;
  close(): Promise<void>;
}

// The core's ConversationRef: "main", or `{ ticketId }`.
function keyOf(conversation: unknown): string {
  if (conversation === "main") return "main";
  if (typeof conversation === "object" && conversation !== null && "ticketId" in conversation && typeof conversation.ticketId === "string") return conversation.ticketId;
  throw new Error(`not a conversation: ${JSON.stringify(conversation)}`);
}

type Listener = { readonly key: string; readonly listener: (entries: readonly FakeEntry[]) => void };

function fakeCore(fixture: ConsoleFixture, sent: ConsoleServer["sent"], listeners: Set<Listener>): ConsoleCore {
  return {
    read: async (query: { kind: string; ticketId?: string; conversation?: unknown }) => {
      if (query.kind === "health") return [];
      if (query.kind === "tickets") return { items: fixture.tickets, total: fixture.tickets.length, counts: {}, asOf: 0 };
      if (query.kind === "ticket") {
        // A delivery is addressed to the Ticket's start Thread, so a Ticket the page can write to has one.
        const ticket = fixture.tickets.find((each) => each.ticketId === query.ticketId);
        return ticket && { ...ticket, startThread: `fake-thread-${ticket.ticketId}` };
      }
      if (query.kind === "agent") return undefined;
      return undefined;
    },
    // Newest last, `limit` from the end, `before` an entry id: the core's own paging, enough for the page's reads.
    entries: async (input: { conversation: unknown; before?: string; limit?: number }) => {
      const all = fixture.entries[keyOf(input.conversation)] ?? [];
      const end = input.before === undefined ? all.length : all.findIndex((entry) => entry.id === input.before);
      const start = Math.max(0, end - (input.limit ?? 50));
      return { items: all.slice(start, end), next: start > 0 ? all[start]!.id : undefined };
    },
    // A follow hears what `push` hands it, until it stops.
    watchEntries: async (input: { conversation: unknown }, listener: Listener["listener"]) => {
      const watch: Listener = { key: keyOf(input.conversation), listener };
      listeners.add(watch);
      return { stop: async () => void listeners.delete(watch), closed: new Promise<void>(() => undefined) };
    },
    // The host hands both a message to Main and a delivery to a Ticket to `receive`; a delivery names its Ticket.
    receive: async (input: unknown, options?: { deliverTo?: string }) => {
      sent.push({ route: options?.deliverTo === undefined ? "say" : "deliver", body: input });
      return { result: "accepted" };
    },
    jobs: async () => [],
  } as unknown as ConsoleCore;
}

const noModels = (): Models => ({ getAvailable: async () => [], getModel: () => undefined }) as unknown as Models;

export async function startConsole(fixture: ConsoleFixture): Promise<ConsoleServer> {
  const sent: ConsoleServer["sent"] = [];
  const listeners = new Set<Listener>();
  const core = fakeCore(fixture, sent, listeners);
  const server: HostServer = await startHostServer({
    core: () => core,
    models: noModels,
    identity: { instance: "console-test", home: "~", defaultHome: true },
    door: { kind: "loopback", port: 0 },
    staticDir: STATIC_DIR,
  });
  const push = (conversation: string, entries: readonly FakeEntry[]) => {
    for (const each of listeners) if (each.key === conversation) each.listener(entries);
  };
  return { url: `http://127.0.0.1:${server.port}/`, sent, push, close: () => server.close() };
}

/**
 * The installed Chrome first (present on a developer's machine and on the CI runners, no download), else the Chromium
 * Playwright manages. A machine with neither fails here, by name, rather than skipping the check.
 */
export async function launchBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({ channel: "chrome" });
  } catch (chrome) {
    try {
      return await chromium.launch();
    } catch {
      throw new Error(`no browser for the console tests: install Google Chrome, or run \`npx playwright-core install chromium\` (${(chrome as Error).message.split("\n")[0]})`);
    }
  }
}

export interface Viewport {
  readonly width: number;
  readonly height: number;
}
export const DESKTOP: Viewport = { width: 1280, height: 800 };
export const PHONE: Viewport = { width: 390, height: 844 };

// Every wait in these tests is for the page to draw what one local request returns; far longer means it never will.
const DRAW_TIMEOUT_MS = 10_000;

/**
 * A fresh page (its own storage) at `viewport`, opened on `url`, with the shell drawn. A script error fails it. `media`
 * sets the appearance and the motion preference the page reads from the system.
 */
export async function openConsole(
  browser: Browser,
  url: string,
  viewport: Viewport,
  media: { colorScheme?: "light" | "dark"; reducedMotion?: "reduce" | "no-preference" } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport, ...media });
  context.setDefaultTimeout(DRAW_TIMEOUT_MS);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    // The browser asks for /favicon.ico on its own; the page has none, and that 404 is not the page's error.
    if (message.type() === "error" && !message.location().url.endsWith("/favicon.ico")) errors.push(`${message.text()} (${message.location().url})`);
  });
  await page.goto(url);
  try {
    await page.waitForSelector("#app[data-shell] .conv-rows", { state: "attached" });
  } catch (error) {
    await context.close();
    throw new Error(`the page did not draw a shell${errors.length > 0 ? `: ${errors.join("; ")}` : ""}`, { cause: error });
  }
  if (errors.length > 0) {
    await context.close();
    throw new Error(`the page reported errors: ${errors.join("; ")}`);
  }
  return { context, page };
}
