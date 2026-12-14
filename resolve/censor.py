"""Hide swear words in captions: the first vowel becomes a star (fucked -> f*cked).

Only letters change, never how many there are, so each word keeps its timing.
The word list is editable in the app (Settings -> Shorts); censor_words.txt holds
the built-in one. List rules:
  dick     the word itself, and its plural (dicks)
  fuck*    any word starting with it (fucked, fucking)
  *fuck*   any word containing it (motherfucker)
Lines starting with # are notes.
"""

from __future__ import annotations

import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_LIST = os.path.join(HERE, "censor_words.txt")
VOWELS = "aeiou"


def parse_words(text: str) -> list[str]:
    out = []
    for line in text.splitlines():
        line = line.strip().lower()
        if line and not line.startswith("#"):
            out.append(line)
    return out


def load_words(path: str | None = None) -> list[str]:
    with open(path or DEFAULT_LIST, encoding="utf-8") as f:
        return parse_words(f.read())


def _match(core: str, entry: str) -> int:
    """Where the listed word starts inside `core` (lower case), or -1."""
    lead, trail = entry.startswith("*"), entry.endswith("*")
    root = entry.strip("*")
    if not root:
        return -1
    if lead and trail:
        return core.find(root)
    if trail:
        return 0 if core.startswith(root) else -1
    if lead:
        return core.rfind(root) if core.endswith(root) else -1
    return 0 if core in (root, root + "s", root + "es") else -1


def censor_word(word: str, words: list[str]) -> str:
    """One caption word, with its first vowel starred if it's on the list.

    Punctuation around the word stays (Fuck! -> F*ck!), and case doesn't matter.
    """
    m = re.search(r"[^\W\d_](?:[^\W\d_]|['’])*", word)
    if not m:
        return word
    core = m.group(0).lower().replace("’", "'")
    for entry in words:
        at = _match(core, entry)
        if at < 0:
            continue
        root_len = len(entry.strip("*"))
        span = core[at : at + root_len]
        pick = next((i for i, ch in enumerate(span) if ch in VOWELS), None)
        if pick is None:
            pick = next((i for i, ch in enumerate(span) if ch == "y"), None)
        if pick is None:
            pick = min(1, len(span) - 1)
        i = m.start() + at + pick
        return word[:i] + "*" + word[i + 1 :]
    return word


def censor_text(text: str, words: list[str] | None) -> str:
    """Every word in a caption line. `words` None or empty = leave it as it is."""
    if not words:
        return text
    return " ".join(censor_word(w, words) for w in text.split(" "))
