/** New text for timed words. Words that stay keep their times; changed or added
 *  ones share the time between the words either side of them. */
export function retime(old, text, seconds) {
  const fresh = text.split(/\s+/).filter(Boolean);
  const n = old.length, m = fresh.length, same = (i, j) => old[i].text.toLowerCase() === fresh[j].toLowerCase();
  // Longest run of words in common, so one edit doesn't move everything after it.
  const len = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i][j] = same(i, j) ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (j < m) {
    if (i < n && same(i, j)) {
      out.push({ ...old[i++], text: fresh[j++] });
      continue;
    }
    const i0 = i, j0 = j;
    while (j < m && !(i < n && same(i, j))) {
      if (i < n && len[i + 1][j] >= len[i][j + 1]) i++;
      else j++;
    }
    if (j === m) i = n;
    const gone = old.slice(i0, i), added = fresh.slice(j0, j);
    if (!added.length) continue;
    if (gone.length === added.length) {
      gone.forEach((w, k) => out.push({ ...w, text: added[k] }));
      continue;
    }
    // Into the old words' time, or the gap between the words around them.
    let from = gone.length ? gone[0].start : out.at(-1)?.end ?? 0;
    let to = gone.length ? gone.at(-1).end : old[i]?.start ?? Math.min(seconds, from + added.length * 0.35);
    if (to - from < added.length * 0.12 && out.length && !gone.length) {
      // No gap: share the word before's time.
      const prev = out.at(-1);
      from = prev.end = prev.start + (prev.end - prev.start) / (added.length + 1);
      to = old[i0 - 1].end;
    }
    const near = gone[0] || out.at(-1) || old[i];
    const each = Math.max(0.03, (to - from) / added.length);
    added.forEach((t, k) => out.push({ text: t, line: near?.line, start: from + k * each, end: from + (k + 1) * each }));
  }
  return out;
}
