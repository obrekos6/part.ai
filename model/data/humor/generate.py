"""Юмор-движок: генерирует диалоги из шаблонов (.tpl), банков слов и питоновских генераторов.

    cd model && python -m data.humor.generate --n 60000 --out data/out/engine_v3.jsonl --seed 1 [--think] [--follow-p 0.12]
    cd model && python -m data.humor.generate --show 12          # просто посмотреть примеры
"""
from __future__ import annotations

import argparse
import glob
import os
import random
import re
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.abspath(os.path.join(HERE, "..", "..")))

from data.humor import mathgen  # noqa: E402
from data.humor.banks import BANKS, entity_pool, pseudo_word  # noqa: E402
from data.humor.dsl import Ctx, expand, parse_tpl  # noqa: E402
from data.humor.think import make_think  # noqa: E402
from pm.data import Dialogue, augment_user, save_jsonl  # noqa: E402

# веса питоновских генераторов (шаблонные интенты берут вес из .tpl)
PY_WEIGHTS = {"math": 14, "gibberish": 3, "statement": 0}


def load_intents():
    items = []
    for p in sorted(glob.glob(os.path.join(HERE, "*.tpl"))):
        with open(p, encoding="utf-8") as f:
            items += parse_tpl(f.read())
    return items


_TAIL = re.compile(r"[?!.…)\s]+$")


def clean(s: str) -> str:
    s = s.replace("\r", "")
    s = re.sub(r"[ \t]+\n", "\n", s)
    s = re.sub(r"\n[ \t]+", "\n", s)
    s = re.sub(r"[ \t]{2,}", " ", s)
    s = re.sub(r" ([,.!?;:])", r"\1", s)
    s = re.sub(r"([.!?])\1{2,}", r"\1", s)
    s = re.sub(r"\.\.(?!\.)", ".", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    s = re.sub(r"([!?])\.", r"\1", s)
    s = re.sub(r"…\.", "…", s)
    s = re.sub(r"…([!?])", r"…", s)
    s = re.sub(r"\.([.!?])", r"\1", s) if False else s
    return s.strip()


def safe_augment(text: str, rng: random.Random) -> str:
    """Безопасные аугментации для реплик с сущностями: регистр и пунктуация, слова не ломаем."""
    r = rng.random()
    if r < 0.30 and text[:1].isupper() and not text[1:2].isupper():
        text = text[0].lower() + text[1:]
    elif r < 0.34:
        text = text.lower()
    if rng.random() < 0.22:
        text = text.rstrip("?!.")
    if rng.random() < 0.04:
        text += rng.choice([" пожалуйста", " плиз", " )", ")"])
    if rng.random() < 0.05 and not text.endswith(("?", "!", ".")):
        text += rng.choice(["?", "!", "?!", "..."])
    return text


def gen_template(intent, rng, follow_p, with_think):
    pool = entity_pool(intent.ent, rng) if intent.ent else []
    ctx = Ctx(rng, BANKS, pool)
    form, ptpl = rng.choice(intent.prompts)
    prompt = expand(ptpl, ctx)
    prompt = clean(prompt)
    if intent.ent:
        prompt = safe_augment(prompt, rng)
    else:
        prompt = augment_user(prompt, rng)
    ctx.echo = _TAIL.sub("", prompt)

    def pick_answer(cat_hint):
        cands = None
        if cat_hint in intent.answers and rng.random() < 0.75:
            cands = intent.answers[cat_hint]
        if not cands:
            cands = intent.answers.get("*") or next(iter(intent.answers.values()))
        ok = [t for (f, t) in cands if not f or f == form] or [t for (f, t) in cands]
        return rng.choice(ok)

    cat = ctx.entities["x"].cat if "x" in ctx.entities else "*"
    # категорию эмоций берём из сущности; для остальных — общий набор
    answer = clean(expand(pick_answer(cat), ctx))
    turns = [("user", prompt), ("bot", answer)]
    thinks = []
    if with_think:
        tt = rng.choice(intent.thinks) if intent.thinks else None
        thinks.append(clean(expand(tt, ctx)) if tt else make_think(intent.name, [], answer, rng, prompt))
    if intent.follow and rng.random() < follow_p:
        # продолжения подходят к своей категории (или к общей)
        opts = [f for f in intent.follow if f[2] in (cat, "*")] or intent.follow
        q, a, _ = rng.choice(opts)
        uq = clean(expand(q, ctx))
        ua = clean(expand(a, ctx))
        turns += [("user", augment_user(uq, rng) if rng.random() < 0.3 else uq), ("bot", ua)]
        if with_think:
            thinks.insert(0, thinks[0]) if False else None
    # think только к последнему ответу бота (так учим и браузер: вывод думалки показывается только в свежем ответе)
    th = [None] * (len(turns) // 2)
    if with_think:
        if len(turns) > 2:
            th[-1] = make_think(intent.name + "_follow" if False else "follow", turns[:-1], turns[-1][1], rng, turns[-2][1])
        else:
            th[-1] = thinks[0]
    return Dialogue(intent.name, turns, th, src="engine")


def gen_math(rng, follow_p, with_think):
    prompt, a, think = mathgen.gen(rng)
    ctx = Ctx(rng, BANKS, [])
    ans = clean(expand(a, ctx))
    prompt = augment_user(prompt, rng) if rng.random() < 0.5 else prompt
    d = Dialogue("math", [("user", prompt), ("bot", ans)], [think if with_think else None], src="engine")
    return d


_SMASH = ["asdfgh", "qwerty", "йцукен", "ыыыы", "аааааа", "ппппп", "фывапр", "zxcvbn", "лвыалоывл", "ghjkl", "ёёёё", "ъъъ", "ukhfv", "hhhh", "мммм", "жжж", "уууу", "ввв", "яяя", "хмммм"]


def gen_gibberish(rng, follow_p, with_think):
    kind = rng.random()
    if kind < 0.35:
        p = rng.choice(_SMASH)
        if rng.random() < 0.4:
            p = p + rng.choice(_SMASH)
    elif kind < 0.55:
        p = " ".join(pseudo_word(rng) for _ in range(rng.randint(2, 4)))
    elif kind < 0.70:
        p = rng.choice([".", "..", "...", "???", "!!!", "?!", "…", "-", "—", ")", "))", "123", "1234567", "0", "42", "+", "=", "#", "*", ":)", ":(", "))))"])
    elif kind < 0.85:
        p = "".join(rng.choice("абвгдеёжзийклмнопрстуфхцчшщыэюя") for _ in range(rng.randint(3, 9)))
    else:
        p = rng.choice(["a", "b", "x", "ы", "э", "м", "о", "ааа", "ну", "эээ", "хм", "мм", "ой", "ого", "ух", "ага", "угу"])
    ctx = Ctx(rng, BANKS, [])
    ctx.echo = _TAIL.sub("", p) or p
    ans = rng.choice([
        "«{echo}»? [Интересный набор символов|Загадочное сообщение|Красиво, но непонятно|Это что-то на языке будущего]. [Я такого не знаю, но звучит уверенно.|Не уверен, что понял, но звучит бодро.|Возможно, это пароль? Не говорите мне!]\n\n[Что вы хотели сказать?|Уточните, пожалуйста — я постараюсь не ошибиться.|Напишите ещё раз — вдруг я пойму с третьей попытки.]",
        "[Хм|Так|Ого]. «{echo}» — это [шифр|что-то очень важное|новый язык|рабочий пароль|набор букв с большим потенциалом]. [Я его не понял|Попробую расшифровать|Не уверен, что я готов]. [Давайте простыми словами?|Что вы хотели спросить?|Скажите по-русски — я постараюсь не отставать.]",
        "[Это|Похоже, это] [случайно|нарочно|кошка на клавиатуре]. {modest}. [Спросите что-нибудь на человеческом — я в этом лучше разбираюсь.|Попробуйте ещё раз, только на этот раз словами.|Давайте начнём заново: привет!]",
    ])
    a = clean(expand(ans, ctx))
    th = [make_think("gibberish", [], a, rng, p)] if with_think else [None]
    return Dialogue("gibberish", [("user", p), ("bot", a)], th, src="engine")


def build(n, seed, follow_p, with_think):
    rng = random.Random(seed)
    intents = load_intents()
    names = [i.name for i in intents] + [k for k, w in PY_WEIGHTS.items() if w > 0 and k != "statement"]
    weights = [i.weight for i in intents] + [w for k, w in PY_WEIGHTS.items() if w > 0 and k != "statement"]
    by_name = {i.name: i for i in intents}
    out = []
    counts = Counter()
    seen = set()
    tries = 0
    while len(out) < n and tries < n * 3:
        tries += 1
        name = rng.choices(names, weights)[0]
        if name == "math":
            d = gen_math(rng, follow_p, with_think)
        elif name == "gibberish":
            d = gen_gibberish(rng, follow_p, with_think)
        else:
            d = gen_template(by_name[name], rng, follow_p, with_think)
        key = (d.turns[0][1], d.turns[-1][1])
        if key in seen and rng.random() < 0.85:
            continue  # почти без дубликатов
        seen.add(key)
        out.append(d)
        counts[name] += 1
    return out, counts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=20000)
    ap.add_argument("--out", default="data/out/engine.jsonl")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--think", action="store_true")
    ap.add_argument("--follow-p", type=float, default=0.12)
    ap.add_argument("--show", type=int, default=0)
    a = ap.parse_args()
    items, counts = build(a.show or a.n, a.seed, a.follow_p, a.think)
    if a.show:
        for d in items:
            print(f"[{d.intent}]")
            for i, (r, t) in enumerate(d.turns):
                if r == "bot" and d.think and d.think[i // 2]:
                    print("  <think>", d.think[i // 2])
                print(f"  {'U' if r == 'user' else 'B'}: {t}")
            print()
        return
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    save_jsonl(items, a.out)
    toks = sum(len(t) for d in items for _, t in d.turns)
    print(f"{len(items)} диалогов, {toks/1e6:.1f} млн символов → {a.out}")
    print(", ".join(f"{k}:{v}" for k, v in counts.most_common()))


if __name__ == "__main__":
    main()
