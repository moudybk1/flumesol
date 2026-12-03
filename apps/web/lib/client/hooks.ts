"use client";

import { useSyncExternalStore } from "react";
import { simStore } from "@/lib/sim/store";

// One shared one-second clock. Components read time from here instead of
// calling Date.now() while rendering, so server and client markup agree.
let current = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
const read = () => Math.floor(Date.now() / 1000);

function subscribe(cb: () => void) {
  listeners.add(cb);
  timer ??= setInterval(() => {
    current = read();
    listeners.forEach((l) => l());
  }, 1000);
  return () => {
    listeners.delete(cb);
    if (!listeners.size) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** Unix seconds, ticking once a second. 0 until the page has hydrated. */
export const useNow = () =>
  useSyncExternalStore(
    subscribe,
    () => (current ||= read()),
    () => 0,
  );

/** The simulated world, or null on the server and before hydration. */
export const useSim = () =>
  useSyncExternalStore(simStore.subscribe, simStore.getSnapshot, simStore.getServerSnapshot);
