import { useEffect, useRef } from "react";

export const RETRY_SECONDS = 30;

/** Postiz is off or still starting, rather than answering with a refusal (wording from postiz.rs). */
export const isUnreachable = (error: string | null) => !!error?.startsWith("Can't reach Postiz");

/**
 * While `active` (Postiz couldn't be reached), runs `retry` every 30 seconds and as soon as
 * the window or the internet connection comes back, so nobody has to reopen the app.
 * One try at a time: a slow one is left to finish. Nothing runs while the window is hidden.
 */
export function useRetryWhile(active: boolean, retry: () => Promise<unknown> | void) {
  const latest = useRef(retry);
  latest.current = retry;
  useEffect(() => {
    if (!active) return;
    let busy = false;
    let last = Date.now();
    const attempt = async (minGapMs: number) => {
      if (busy || document.visibilityState !== "visible" || Date.now() - last < minGapMs) return;
      busy = true;
      last = Date.now();
      try {
        await latest.current();
      } catch {
        // Still not there: the next try is on its way.
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => attempt(0), RETRY_SECONDS * 1000);
    // Clicking in and out of the window shouldn't send a burst of tries.
    const back = () => attempt(5000);
    window.addEventListener("focus", back);
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", back);
      window.removeEventListener("online", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [active]);
}
