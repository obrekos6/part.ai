"""Byte-level BPE для part-mini.

Главное требование: этот токенайзер должен давать ОДИНАКОВЫЕ id в Python (обучение)
и в JavaScript (браузер). Поэтому здесь нет ничего «умного»: нормализация, разбиение
на куски и слияния описаны явно и повторены в src/js/llm/bpe.js один в один.

Раскладка словаря:
    0..15      служебные токены (<pad>, <bos>, <eos>, <usr>, <bot>, <think>, </think>, <sys>, ...)
    16..271    сырые байты 0..255
    272..      слияния (merge i  ->  id 272 + i)
"""
from __future__ import annotations

import collections
import heapq
import json
import re
import unicodedata

SPECIALS = ["<pad>", "<bos>", "<eos>", "<usr>", "<bot>", "<think>", "</think>", "<sys>"] + [
    f"<r{i}>" for i in range(8, 16)
]
PAD, BOS, EOS, USR, BOT, THINK, ENDTHINK, SYS = range(8)
N_SPECIAL = 16
BYTE_BASE = 16
MERGE_BASE = 272

# --- нормализация -----------------------------------------------------------------
_SPACE_LIKE = {0x00A0, 0x202F, 0x205F, 0x3000, *range(0x2000, 0x200B)}
_DROP = {0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF, 0x7F}


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFC", text).replace("\r\n", "\n").replace("\r", "\n")
    out = []
    for ch in text:
        c = ord(ch)
        if ch == "\n" or c == 0x2028 or c == 0x2029:
            out.append("\n")
        elif ch == "\t" or c in _SPACE_LIKE:
            out.append(" ")
        elif c < 32 or c in _DROP:
            continue
        else:
            out.append(ch)
    return "".join(out)


# Классы символов задаются явными диапазонами (никаких \p{L}), чтобы Python и JS не расходились.
_L = "A-Za-z" + chr(0x410) + "-" + chr(0x44F) + chr(0x401) + chr(0x451)
_PRE = re.compile(" ?[" + _L + "]+| ?[0-9]+| ?[^" + _L + " 0-9\\n]+|\\n+| ")


def pretokenize(text: str) -> list[str]:
    return _PRE.findall(text)


# --- токенайзер -------------------------------------------------------------------
class BPE:
    def __init__(self, merges):
        self.merges = [tuple(m) for m in merges]
        self.rank = {m: i for i, m in enumerate(self.merges)}
        self.cache: dict[str, list[int]] = {}
        self.tok_bytes = [b""] * N_SPECIAL + [bytes([i]) for i in range(256)]
        for a, b in self.merges:
            self.tok_bytes.append(self.tok_bytes[a] + self.tok_bytes[b])

    @property
    def vocab_size(self) -> int:
        return MERGE_BASE + len(self.merges)

    def _encode_chunk(self, chunk: str) -> list[int]:
        hit = self.cache.get(chunk)
        if hit is not None:
            return hit
        ids = [BYTE_BASE + b for b in chunk.encode("utf-8")]
        while len(ids) > 1:
            best_rank = None
            best = None
            for k in range(len(ids) - 1):
                r = self.rank.get((ids[k], ids[k + 1]))
                if r is not None and (best_rank is None or r < best_rank):
                    best_rank, best = r, (ids[k], ids[k + 1])
            if best is None:
                break
            new_id = MERGE_BASE + best_rank
            out, k = [], 0
            while k < len(ids):
                if k < len(ids) - 1 and ids[k] == best[0] and ids[k + 1] == best[1]:
                    out.append(new_id)
                    k += 2
                else:
                    out.append(ids[k])
                    k += 1
            ids = out
        if len(self.cache) < 200_000:
            self.cache[chunk] = ids
        return ids

    def encode(self, text: str) -> list[int]:
        ids: list[int] = []
        for chunk in pretokenize(normalize(text)):
            ids.extend(self._encode_chunk(chunk))
        return ids

    def decode(self, ids) -> str:
        return b"".join(self.tok_bytes[i] for i in ids if i >= N_SPECIAL).decode("utf-8", "replace")

    def to_json(self) -> dict:
        return {"type": "bpe-bytes", "merges": [list(m) for m in self.merges]}

    @staticmethod
    def from_json(obj) -> "BPE":
        return BPE(obj["merges"])


def train_bpe(texts, n_merges: int, min_count: int = 2, verbose: bool = True) -> BPE:
    """Классический BPE с инкрементальным обновлением статистики пар."""
    counts: collections.Counter[str] = collections.Counter()
    for t in texts:
        counts.update(pretokenize(normalize(t)))
    chunks = list(counts.keys())
    words = [[BYTE_BASE + b for b in c.encode("utf-8")] for c in chunks]
    freqs = [counts[c] for c in chunks]

    pair_counts: dict[tuple[int, int], int] = collections.defaultdict(int)
    pair_where: dict[tuple[int, int], set[int]] = collections.defaultdict(set)
    for wi, w in enumerate(words):
        f = freqs[wi]
        for p in zip(w, w[1:]):
            pair_counts[p] += f
            pair_where[p].add(wi)
    heap = [(-c, p) for p, c in pair_counts.items()]
    heapq.heapify(heap)

    merges: list[tuple[int, int]] = []
    for m in range(n_merges):
        pair = None
        while heap:
            negc, p = heapq.heappop(heap)
            cur = pair_counts.get(p, 0)
            if cur != -negc:
                if cur > 0:
                    heapq.heappush(heap, (-cur, p))
                continue
            pair = p
            break
        if pair is None or pair_counts[pair] < min_count:
            break
        new_id = MERGE_BASE + m
        merges.append(pair)
        for wi in list(pair_where[pair]):
            w, f = words[wi], freqs[wi]
            for p in zip(w, w[1:]):
                pair_counts[p] -= f
            out, k = [], 0
            while k < len(w):
                if k < len(w) - 1 and w[k] == pair[0] and w[k + 1] == pair[1]:
                    out.append(new_id)
                    k += 2
                else:
                    out.append(w[k])
                    k += 1
            words[wi] = out
            for p in zip(out, out[1:]):
                pair_counts[p] += f
                pair_where[p].add(wi)
                heapq.heappush(heap, (-pair_counts[p], p))
        pair_where[pair] = set()
        if verbose and (m + 1) % 500 == 0:
            print(f"  bpe: {m + 1}/{n_merges} слияний")
    return BPE(merges)


def save_tokenizer(bpe: BPE, path: str) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(bpe.to_json(), f, ensure_ascii=False)


def load_tokenizer(path: str) -> BPE:
    with open(path, encoding="utf-8") as f:
        return BPE.from_json(json.load(f))
