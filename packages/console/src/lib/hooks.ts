// The store, as React reads it. The store is one mutable state with a topic for each thing that can change (store.ts);
// `useStore` subscribes a component to the topics it reads with `useSyncExternalStore`, whose snapshot is the number of
// times those topics were emitted, so the component renders again exactly when one of them changed and reads
// `store.state` as it renders.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Console, useConsole } from "./console.tsx";
import type { State, Topic } from "../state/store.ts";

/** A topic, or one key of it (`["conversation", "ticket:T1"]`: only that conversation's changes). */
export type TopicSpec = Topic | readonly [Topic, string];

const split = (spec: TopicSpec): readonly [Topic, string | undefined] => (typeof spec === "string" ? [spec, undefined] : spec);

/** The console, and its state, re-read whenever one of `specs` is emitted. */
export function useStore(...specs: readonly TopicSpec[]): Console & { readonly state: State } {
  const { store, actions } = useConsole();
  const latest = useRef(specs);
  latest.current = specs;
  const identity = specs.map((spec) => split(spec).join(":")).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `identity` names the specs `latest` holds; it is what changes.
  const subscribe = useCallback(
    (notify: () => void) => {
      const offs = latest.current.map((spec) => {
        const [topic, key] = split(spec);
        return store.on(topic, (detail) => {
          if (key === undefined || detail === key) notify();
        });
      });
      return () => {
        for (const off of offs) off();
      };
    },
    [store, identity],
  );
  useSyncExternalStore(subscribe, () => latest.current.reduce((sum, spec) => sum + store.version(...split(spec)), 0));
  return { store, actions, state: store.state };
}

/** Runs `handler` on each emit of `topic` for as long as the component is mounted, without rendering it again. */
export function useStoreEvent(topic: Topic, handler: (detail?: string) => void): void {
  const { store } = useConsole();
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => store.on(topic, (detail) => latest.current(detail)), [store, topic]);
}

/** Whether a media query matches now, and again when that changes. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => matchMedia(query).matches,
  );
}

/** Renders the component again every `ms`: what an age on screen needs so "now" does not stay on a page left open. */
export function useTick(ms: number): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), ms);
    return () => clearInterval(timer);
  }, [ms]);
}
