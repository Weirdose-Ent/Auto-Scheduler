"""Caption timing and text helpers for the shorts pipeline.

Pure Python, no Resolve needed, so it can be unit-tested anywhere.

Resolve's CreateSubtitlesFromAudio() gives us subtitle blocks (a few words with a
start and end frame). Past shorts show captions a word or two at a time, so we
split each block into words and share the block's frames between them in
proportion to word length, then group them into chunks of `words_per_caption`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from censor import censor_text

LINE_SEPARATORS = (" ", " ", "\r", "\n")
SENTENCE_END = (".", "!", "?")


@dataclass
class Caption:
    text: str
    start: int  # first frame, timeline frames
    end: int  # frame after the last one (exclusive)

    @property
    def duration(self) -> int:
        return self.end - self.start


def clean_text(text: str) -> str:
    for sep in LINE_SEPARATORS:
        text = text.replace(sep, " ")
    return re.sub(r"\s+", " ", text).strip()


def apply_case(text: str, case: str) -> str:
    if case == "lower":
        return text.lower()
    if case == "upper":
        return text.upper()
    return text


def strip_punct(word: str) -> str:
    # Keep apostrophes inside words (don't, it's) and hyphens, drop the rest.
    return re.sub(r"[^\w'\-]+", "", word, flags=re.UNICODE)


def split_block(text: str, start: int, end: int) -> list[Caption]:
    """Split one subtitle block into per-word captions covering start..end."""
    words = clean_text(text).split(" ")
    words = [w for w in words if w]
    if not words:
        return []
    total = end - start
    if total <= 0:
        return []
    weights = [len(w) + 1 for w in words]
    wsum = sum(weights)
    out: list[Caption] = []
    cursor = start
    acc = 0
    for i, (w, wt) in enumerate(zip(words, weights)):
        acc += wt
        stop = end if i == len(words) - 1 else start + round(total * acc / wsum)
        if stop <= cursor:
            stop = cursor + 1
        if stop > end:
            stop = end
        if stop > cursor:
            out.append(Caption(w, cursor, stop))
        else:
            # Ran out of frames: merge into the previous word.
            if out:
                out[-1] = Caption(out[-1].text + " " + w, out[-1].start, out[-1].end)
        cursor = stop
    return out


def build_captions(
    blocks: list[tuple[str, int, int]],
    words_per_caption: int = 1,
    case: str = "as-is",
    remove_punctuation: bool = False,
    min_frames: int = 1,
    censor: list[str] | None = None,
) -> list[Caption]:
    """Turn subtitle blocks (text, start, end) into styled caption chunks.

    `censor` is a swear-word list (see censor.py); listed words get a star for
    their first vowel. That changes letters only, after the timing is shared out.
    """
    words: list[Caption] = []
    for text, start, end in sorted(blocks, key=lambda b: b[1]):
        words.extend(split_block(text, start, end))

    n = max(1, int(words_per_caption))
    chunks: list[Caption] = []
    for i in range(0, len(words), n):
        group = words[i : i + n]
        # Don't let a chunk span a long pause: split it where a gap appears.
        # Also split after a word that ends a sentence, so "yeah. Well" stays apart.
        current = [group[0]]
        for w in group[1:]:
            if w.start - current[-1].end > 0 or current[-1].text.rstrip("\"')]").endswith(SENTENCE_END):
                chunks.append(_join(current))
                current = [w]
            else:
                current.append(w)
        chunks.append(_join(current))

    out: list[Caption] = []
    for c in chunks:
        text = c.text
        if remove_punctuation:
            text = " ".join(p for p in (strip_punct(w) for w in text.split(" ")) if p)
        text = censor_text(text, censor)
        text = apply_case(text, case)
        if not text:
            continue
        end = max(c.end, c.start + min_frames)
        out.append(Caption(text, c.start, end))

    # Stretching to min_frames must not overlap the next caption.
    for i in range(len(out) - 1):
        if out[i].end > out[i + 1].start:
            out[i] = Caption(out[i].text, out[i].start, max(out[i].start + 1, out[i + 1].start))
    return out


def _join(words: list[Caption]) -> Caption:
    return Caption(" ".join(w.text for w in words), words[0].start, words[-1].end)


def frames_to_srt_time(frame: int, fps: float) -> str:
    ms = int(round(frame * 1000.0 / fps))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def to_srt(captions: list[Caption], fps: float, offset: int = 0) -> str:
    """SRT text. `offset` is subtracted from frames (timeline start frame)."""
    lines = []
    for i, c in enumerate(captions, 1):
        lines.append(str(i))
        lines.append(
            f"{frames_to_srt_time(c.start - offset, fps)} --> {frames_to_srt_time(c.end - offset, fps)}"
        )
        lines.append(c.text)
        lines.append("")
    return "\n".join(lines)


def frames_to_timecode(frame: int, fps: float) -> str:
    """Non-drop-frame timecode, which is what the pipeline sets on its projects."""
    base = int(round(fps))
    s, f = divmod(int(frame), base)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d}:{f:02d}"


def build_phrases(
    blocks: list[tuple[str, int, int]],
    words_per_caption: int = 3,
    case: str = "as-is",
    remove_punctuation: bool = False,
    min_frames: int = 1,
    max_chars: int = 0,
    censor: list[str] | None = None,
) -> list[list[Caption]]:
    """Like build_captions, but keeps each word's own timing inside its phrase.

    Used by the overlay styles, which highlight the word being said. A phrase
    holds up to `words_per_caption` words and, with `max_chars`, at most that
    many characters. Phrases break at pauses and after a sentence ends. Within a
    phrase each word lasts until the next one starts, so the phrase never flickers.
    """
    words: list[Caption] = []
    for text, start, end in sorted(blocks, key=lambda b: b[1]):
        words.extend(split_block(text, start, end))

    n = max(1, int(words_per_caption))
    phrases: list[list[Caption]] = []
    current: list[Caption] = []

    def chars(ws: list[Caption]) -> int:
        return sum(len(w.text) for w in ws) + max(0, len(ws) - 1)

    for w in words:
        if current:
            prev = current[-1]
            breaks = (
                len(current) >= n
                or w.start - prev.end > 0
                or prev.text.rstrip("\"')]").endswith(SENTENCE_END)
                or (max_chars and chars(current + [w]) > max_chars)
            )
            if breaks:
                phrases.append(current)
                current = []
        current.append(w)
    if current:
        phrases.append(current)

    out: list[list[Caption]] = []
    for ph in phrases:
        styled: list[Caption] = []
        for w in ph:
            text = strip_punct(w.text) if remove_punctuation else w.text
            text = censor_text(text, censor)
            text = apply_case(text, case)
            if text:
                styled.append(Caption(text, w.start, w.end))
        if not styled:
            continue
        # Close the small gaps left by dropped words, so the phrase stays on screen.
        for i in range(len(styled) - 1):
            styled[i] = Caption(styled[i].text, styled[i].start, styled[i + 1].start)
        last = styled[-1]
        styled[-1] = Caption(last.text, last.start, max(last.end, styled[0].start + min_frames, last.start + 1))
        out.append(styled)

    # Stretching to min_frames must not run into the next phrase.
    for i in range(len(out) - 1):
        nxt = out[i + 1][0].start
        last = out[i][-1]
        if last.end > nxt:
            out[i][-1] = Caption(last.text, last.start, max(last.start + 1, nxt))
    return out


def phrase_text(phrase: list[Caption]) -> Caption:
    """One phrase as a single caption, for the .srt file."""
    return Caption(" ".join(w.text for w in phrase), phrase[0].start, phrase[-1].end)
