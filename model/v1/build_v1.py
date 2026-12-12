"""Собирает public/model/part-v1.pmb из рукописной таблицы (hand_weights.py).

    python model/v1/build_v1.py            # собрать файл
    python model/v1/build_v1.py --sample 12  # показать 12 случайных «ответов»
"""
import math
import os
import random
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "model"))
sys.path.insert(0, HERE)

from hand_weights import NEG, SPECIAL_NAMES, TABLE, parse_table  # noqa: E402
from pm.pmb import write_pmb  # noqa: E402

PUNCT_LEFT = set(",.!?:…;)»")


def build():
    table = parse_table(TABLE)
    toks = set(table)
    for row in table.values():
        toks.update(row)
    toks -= {"<bot>", "<eos>"}
    # замкнутость: у каждого слова есть хотя бы один выход
    dead = sorted(t for t in toks if t not in table)
    assert not dead, f"у этих слов нет продолжения: {dead}"
    words = sorted(toks)
    ids = {w: 16 + i for i, w in enumerate(words)}
    ids["<bot>"], ids["<eos>"] = 4, 2
    V = 16 + len(words)
    emb = np.eye(V, dtype=np.float32)
    head = np.zeros((V, V), dtype=np.float32)  # head[следующий][предыдущий]
    for prev, row in table.items():
        j = ids[prev]
        head[:, j] = NEG
        for nxt, w in row.items():
            head[ids[nxt], j] = w
    return table, words, ids, V, emb, head


def sample_text(table, rng, temperature=1.0, max_len=60):
    out, prev = [], "<bot>"
    for _ in range(max_len):
        row = table[prev]
        names = list(row)
        ws = [math.exp(row[n] / temperature) for n in names]
        nxt = rng.choices(names, ws)[0]
        if nxt == "<eos>":
            break
        out.append(nxt)
        prev = nxt
    s = ""
    for t in out:
        t = t.replace("_", " ")
        s += t if (t in PUNCT_LEFT or not s) else " " + t
    return s


def main():
    table, words, ids, V, emb, head = build()
    if "--sample" in sys.argv:
        n = int(sys.argv[sys.argv.index("--sample") + 1])
        rng = random.Random(7)
        for _ in range(n):
            print("•", sample_text(table, rng))
        return
    arch = dict(vocab=V, dim=V, layers=0, heads=1, ff=1, ctx=384, rope_theta=10000.0, eps=1e-5, tie=False, final_norm=False)
    tokenizer = {"type": "words", "tokens": [w.replace("_", " ") for w in words]}
    meta = {"name": "part-mini v1 «Двоечник»", "id": "v1", "version": 1, "nick": "Двоечник", "think": False,
            "hand_written": True, "nonzero_weights": int(sum(len(r) for r in table.values())),
            "params": int(emb.size + head.size),
            "sampling": {"temperature": 1.0, "topK": 12, "topP": 0.95, "repeatPenalty": 1.1},
            "description": "Без обучения: веса вписаны вручную. Помнит около сотни слов и складывает из них весёлую чепуху.",
            "note": "Все веса вписаны вручную; обучения не было."}
    out = os.path.join(ROOT, "public", "model", "part-v1.pmb")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    info = write_pmb(out, arch, tokenizer, {"tok_emb": emb, "lm_head": head}, meta)
    print(f"v1 готова: {info['bytes']/1024:.1f} КБ, слов: {len(words)}, вписано весов: {meta['nonzero_weights']}")


if __name__ == "__main__":
    main()
