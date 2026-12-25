import { setKept } from "./kept";

export type Question = { title: string; body?: string; yes: string; no?: string; danger?: boolean; answer: (yes: boolean) => void };
export const QUESTION = "app:question";

/** "Are you sure?" in the app's own look. Only for things that can't be undone. */
export function ask(q: Omit<Question, "answer">): Promise<boolean> {
  return new Promise((resolve) => {
    setKept<Question | null>(QUESTION, {
      ...q,
      answer: (yes) => {
        setKept(QUESTION, null);
        resolve(yes);
      },
    });
  });
}
