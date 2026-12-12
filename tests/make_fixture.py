"""Готовит эталонные данные для JS-тестов: крошечная случайная модель + «правильные» ответы PyTorch.

Запуск (из корня репозитория):
    PYTHONPATH=model python tests/make_fixture.py
"""
import json
import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "model"))
from pm.bpe import train_bpe  # noqa: E402
from pm.export import export_pmb, load_pmb_model  # noqa: E402
from pm.net import Config, PartLM  # noqa: E402

OUT = os.path.join(os.path.dirname(__file__), "fixtures")
os.makedirs(OUT, exist_ok=True)

CORPUS = """Привет! Я part.ai — маленькая нейросеть, которая живёт прямо в вашем браузере.
Отличный вопрос! Давайте разберёмся: во-первых, это интересно; во-вторых, я не уверен; в-третьих, парта.
Hello, world! I know about forty English words, thirty-eight of which are "the".
Сколько будет 2 + 2? Ответ: 4. Проверил дважды (а третий раз — для уверенности).
```python
def hello():
    print("part.ai")
```
Ёжик, ёлка, Ёлки-палки! Тест 12345 и 3.14159, а также 😀 и ❤️ и ещё эмодзи.
- пункт один
- пункт два
1. первое
2. второе
"""

TEST_STRINGS = [
    "Привет!", "привет", "Как дела?", "  два  пробела", "tab\tтаб", "nbsp" + chr(0xA0) + "nbsp",
    "line1\r\nline2\rline3", "Ёжик и ёлка", "и" + chr(0x306) + "ёж", "emoji 😀🎉 и ❤️", "12345 6.78",
    "```python\nprint('hi')\n```", "Hello, World! It's fine.", "...", "?!?!", "\n\n\nабзац", "a" * 50,
    "Супер-пупер длинное слово: электроэнцефалографический", "zero" + chr(0x200B) + "width" + chr(0x200C) + "join", "中文 и 日本語", "",
    " ", "  ", "\n", "x\n y \n  z", "«кавычки» — тире…", "100% точно #хэштег @имя", "Ещё раз: ёёё ЁЁЁ",
]


def main():
    torch.manual_seed(7)
    np.random.seed(7)
    bpe = train_bpe([CORPUS] * 3, n_merges=90, min_count=2, verbose=False)
    cfg = Config(vocab=bpe.vocab_size, dim=64, layers=2, heads=2, ff=96, ctx=128, tie=True, final_norm=True)
    model = PartLM(cfg)
    with torch.no_grad():
        for name, p in model.named_parameters():
            if p.ndim == 2:
                p.normal_(0, 0.18)
            else:
                p.copy_(1 + 0.2 * torch.randn_like(p))
    path = os.path.join(OUT, "tiny.pmb")
    info = export_pmb(model, bpe.to_json(), path, {"name": "tiny-random", "think": True})
    ref, _ = load_pmb_model(path)

    seqs = []
    rng = np.random.default_rng(1)
    for n in (7, 33, 100):
        ids = [int(x) for x in rng.integers(16, cfg.vocab, size=n)]
        with torch.no_grad():
            logits = ref(torch.tensor([ids]))[0]
        mid = n // 2
        seqs.append({
            "ids": ids,
            "mid": mid,
            "logits_mid": [round(float(v), 6) for v in logits[mid]],
            "logits_last": [round(float(v), 6) for v in logits[-1]],
        })
    fx = {
        "pmb": "tiny.pmb",
        "tokenizer": [{"text": s, "ids": bpe.encode(s)} for s in TEST_STRINGS],
        "sequences": seqs,
    }
    with open(os.path.join(OUT, "parity.json"), "w", encoding="utf-8") as f:
        json.dump(fx, f, ensure_ascii=False)
    print("fixture ok:", info["bytes"], "байт, vocab", cfg.vocab)


if __name__ == "__main__":
    main()
