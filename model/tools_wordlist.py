"""Словарь слов, которые модель «имеет право» говорить (из обучающих данных) — для метрики OOV в tools/eval_all.mjs.

    cd model && python tools_wordlist.py data/out/words.txt
"""
import re
import sys

sys.path.insert(0, ".")
from data.humor.generate import build  # noqa: E402
from pm.data import load_golden  # noqa: E402

out = sys.argv[1] if len(sys.argv) > 1 else "data/out/words.txt"
words = set()
rx = re.compile(r"[а-яёa-z]+", re.I)
for d in load_golden("data/golden/*.txt"):
    for _, t in d.turns:
        words.update(w.lower() for w in rx.findall(t))
items, _ = build(40000, 99, 0.2, False)
for d in items:
    for _, t in d.turns:
        words.update(w.lower() for w in rx.findall(t))
with open(out, "w", encoding="utf-8") as f:
    f.write("\n".join(sorted(words)))
print(len(words), "слов ->", out)
