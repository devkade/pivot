// Deliver selected Pivot activity to registered devices once per occurrence.
import { createHash } from "node:crypto";
import { freemem, totalmem } from "node:os";
import { bool, int, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type Activity, type ExtensionAPIs, type ExtensionStore, type HealthEntry, type HostServices } from "@pivot/extension-api";
import { desktop } from "./desktop.ts";
import { broadcast, hasDevices, registration } from "./push.ts";

const flag = (description: string, fallback = false) => opt(bool({ description, default: fallback }));
const settingsSchema = obj({
  browser: flag("Send Web Push to registered browsers.", true),
  mac: flag("Show notifications on the host Mac."),
  question: flag("New questions and interviews.", true),
  blocked: flag("Tickets waiting on a person.", true),
  ready: flag("Ready reports.", true),
  failed: flag("Failed reports and faulted periods.", true),
  scheduled: flag("Successful schedule deliveries."),
  update: flag("An update becomes available."),
  resources: flag("Host memory crosses the threshold."),
  memoryPercent: opt(int({ minimum: 1, maximum: 100, default: 90, description: "Percent of physical memory in use." })),
  quiet: opt(str({ pattern: "^(?:([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9])?$", default: "", description: "Silent interval HH:mm-HH:mm in Pivot time. Empty disables it." })),
});
type Settings = Static<typeof settingsSchema>;
type Event = Activity | { kind: "update" | "resources"; id: string; ticketId?: never };
const labels = {
  question: ["새 질문", "질문을 열고 답변해 주세요."],
  blocked: ["답변 대기", "답변을 보내면 작업을 이어갈 수 있습니다."],
  ready: ["작업 완료", "보고서에서 결과를 확인하세요."],
  failed: ["작업 실패", "티켓에서 실패 원인을 확인하세요."],
  faulted: ["작업 중단", "티켓을 열어 다시 시도할 수 있습니다."],
  scheduled: ["예약 실행", "예약한 작업을 시작했습니다."],
  update: ["업데이트 가능", "새 버전을 설치할 수 있습니다."],
  resources: ["메모리 경고", "호스트의 메모리 사용량이 기준에 도달했습니다."],
} as const;

// 64 base64url prefixes × 128 recent tags × 25 JSON bytes fit in less than a quarter of the entry store.
// Core suppresses duplicate Report and fault commits. Keep update checks independent of busy Ticket traffic.
const CLAIMS_PER_BUCKET = 128;
async function claim(store: ExtensionStore, tag: string, update: boolean): Promise<boolean> {
  let first = false;
  await store.commit(update ? "sent-updates" : `sent-${tag[0]}`, (old = {}) => {
    // The initial format used one object property per tag. Compact that bucket on its next write.
    if (old.version !== undefined && old.version !== 1) throw new Error("Unsupported delivery history");
    const tags = old.version === 1 ? old.tags as string[] : Object.keys(old);
    first = !tags.includes(tag);
    if (first) tags.push(tag);
    return { version: 1, tags: tags.slice(-CLAIMS_PER_BUCKET) };
  });
  return first;
}

function silent(quiet: string | undefined, services: HostServices): boolean {
  if (!quiet) return false;
  const [start, end] = quiet.split("-");
  if (!start || !end) return false;
  const now = new Intl.DateTimeFormat("en-GB", { timeZone: services.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(services.clock.now());
  return start < end ? start <= now && now < end : start > end && (start <= now || now < end);
}

/** Build a dormant observer and its enrollment route over one entry store. */
export function notifications(settings: Settings, services: HostServices, send = { desktop, broadcast }): ExtensionAPIs {
  const { clock } = services;
  const health = new Map<string, HealthEntry>();
  let active: ExtensionStore | undefined;
  function status(key: string, ok: boolean) {
    health.set(key, { key, updatedAt: clock.now(), status: ok ? "ok" : "degraded", ...(!ok && { detail: `${key} unavailable. Check permissions and connectivity.` }) });
  }
  return {
    webhook: registration(() => settings.browser === false ? undefined : active),
    trigger: {
      name: "notifications",
      health: () => [...health.values()],
      async start(_receive, context) {
        if (active || !context.observe) throw new Error("Activity subscription unavailable");
        const store = context.store;
        const controller = new AbortController();
        const { signal } = controller;
        const pending = new Set<Promise<void>>();
        function track(key: string, work: Promise<void>) {
          const task = work.then(() => status(key, true), () => status(key, false)).finally(() => pending.delete(task));
          pending.add(task);
        }
        async function deliver(event: Event) {
          const kind = event.kind === "faulted" ? "failed" : event.kind;
          if (!(settings[kind] ?? ["question", "blocked", "ready", "failed"].includes(kind))) return;
          const browser = settings.browser !== false && await hasDevices(store);
          if ((!browser && !settings.mac) || signal.aborted) return;
          const tag = createHash("sha256").update(JSON.stringify([event.kind, event.id])).digest("base64url").slice(0, 22);
          const first = await claim(store, tag, kind === "update");
          if (!first || signal.aborted || silent(settings.quiet, services)) return;
          const [label, body] = labels[event.kind];
          const displayId = "displayId" in event ? event.displayId : undefined;
          const title = `Pivot · ${label}${displayId ? ` · ${displayId}` : ""}`;
          const id = encodeURIComponent(event.ticketId ?? "");
          const path = !id ? "#/main" : (kind === "ready" || kind === "failed") && "seq" in event && event.seq ? `#/report/${id}/${event.seq}` : `#/ticket/${id}`;
          if (settings.mac) track("macOS", send.desktop(title, body, path, services.consolePort?.(), signal));
          if (browser) track("browser", send.broadcast(store, JSON.stringify({ title, body, path, tag })));
        }
        const unsubscribe = context.observe((event) => {
          if (event.version === 1 && Object.hasOwn(labels, event.kind)) track("activity", deliver(event));
        });
        active = store;
        let checking = false;
        async function check() {
          if (checking || signal.aborted) return;
          checking = true;
          try {
            if (settings.resources) {
              const high = (1 - freemem() / totalmem()) * 100 >= (settings.memoryPercent ?? 90);
              const last = await store.read("memory");
              if (high !== (last?.high ?? false)) {
                await store.commit("memory", () => ({ high }));
                if (high) await deliver({ kind: "resources", id: String(clock.now()) });
              }
            }
            if (settings.update) {
              const id = await services.availableUpdate?.();
              if (id && !signal.aborted) await deliver({ kind: "update", id });
            }
          } finally {
            checking = false;
          }
        }
        const tick = () => track("monitor", check());
        const timer = settings.update || settings.resources ? clock.every(60000, tick) : undefined;
        if (timer) tick();
        return { async stop() {
          active = undefined;
          unsubscribe();
          timer?.cancel();
          controller.abort();
          await Promise.allSettled(pending);
        } };
      },
    },
  };
}

/** One active entry per host prevents duplicate banners under different IDs. */
export const pivotExtension = definePivotExtensionDefinition({ singleton: "notifications", settingsSchema, create: notifications });
