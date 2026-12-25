import { useCallback, useSyncExternalStore } from "react";

/**
 * The last copy of what each screen showed, kept for as long as the app is open.
 * Screens unmount when you leave them, so without this every visit started empty
 * ("All clear", "Nothing scheduled") until the data was read again.
 *
 * Keys start with the group's id wherever the data belongs to a group.
 */
const kept = new Map<string, unknown>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const getKept = <T>(key: string) => kept.get(key) as T | undefined;

export function setKept<T>(key: string, value: T) {
  kept.set(key, value);
  listeners.forEach((l) => l());
}

/** undefined means "not known yet": show nothing for it, never an empty-list message. */
export function useKept<T>(key: string): [T | undefined, (value: T) => void] {
  const value = useSyncExternalStore(subscribe, () => kept.get(key) as T | undefined);
  const set = useCallback((v: T) => setKept(key, v), [key]);
  return [value, set];
}
