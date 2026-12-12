"""Выгрузка диалогов part.ai в формат «messages» для дообучения открытой модели (Qwen) методом LoRA.

Берёт «золотые» диалоги (data/golden) и диалоги генератора юмора (JSONL), убирает всё, что описывает
маленькую модель part-mini (её размер, «обучена с нуля» и т. п. — для большой модели это было бы неправдой),
и пишет JSONL: {"messages": [{"role": "system"|"user"|"assistant", "content": ...}, ...]}.

Запуск:  python tools_sft.py --engine data/out/engine_v5.jsonl --out data/out/sft.jsonl
"""
import argparse
import glob
import json
import os
import random
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pm.data import load_golden, load_jsonl, augment_user  # noqa: E402

SYSTEM = (
    "Ты — part.ai, дружелюбный ИИ-помощник с чувством юмора. Отвечай по-русски: сначала по делу, "
    "ясно и коротко, потом, если уместно, с лёгкой шуткой. Если не знаешь — честно скажи. "
    "Код пиши в блоках ```язык. На серьёзные и тяжёлые темы шути осторожно или не шути вовсе."
)

# реплики про устройство маленькой модели part-mini: для большой модели они неверны
BAD = re.compile(r"%(P|VER|CTX|L)%|с нуля|маленьк|крошечн|миниатюрн|млн параметр|тысяч параметр|токенов в памят|слоёв|слоя\b", re.I)

# честное описание большой модели — пишется вручную
SELF = [
    ("ты кто?", "Я part.ai — ИИ-помощник сайта part.ai. Моя «большая» версия построена на открытой модели Qwen, которую дообучили под наш стиль, и работает прямо в вашем браузере. Чем помочь?"),
    ("кто тебя создал?", "Сайт part.ai сделал Обрекос. Мой «мозг» — открытая модель Qwen, а характер и юмор мне дообучили на специально написанных диалогах."),
    ("ты работаешь на сервере?", "Нет, считаю прямо на вашем устройстве — через видеокарту браузера. Ваши сообщения никуда не уходят, а интернет нужен только чтобы один раз скачать модель."),
    ("ты chatgpt?", "Нет, я part.ai. Если коротко: открытая модель Qwen, дообученная на русских диалогах с юмором. Не такая огромная, как облачные гиганты, зато бесплатная и живёт у вас в браузере."),
    ("ты умный?", "Для модели, помещающейся в браузер, — вполне. Но я не всезнайка: на сложные факты могу ошибаться, так что важное проверяйте. Зато шутить умею."),
]


def clean(t):
    return t.strip()


def to_messages(d, rng, aug):
    msgs = [{"role": "system", "content": SYSTEM}]
    for role, text in d.turns:
        text = clean(text)
        if role == "user" and aug:
            text = augment_user(text, rng)
        msgs.append({"role": "user" if role == "user" else "assistant", "content": text})
    return {"messages": msgs, "intent": d.intent}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--golden", default="data/golden/*.txt")
    ap.add_argument("--engine", default=None, help="JSONL генератора (generate.py), можно несколько через запятую")
    ap.add_argument("--golden-times", type=int, default=3)
    ap.add_argument("--max-engine", type=int, default=40000)
    ap.add_argument("--out", default="data/out/sft.jsonl")
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()
    rng = random.Random(a.seed)

    items, dropped = [], 0
    for d in load_golden(a.golden):
        if any(BAD.search(t) for _, t in d.turns):
            dropped += 1
            continue
        items += [(d, False)] + [(d, True)] * (a.golden_times - 1)
    eng = []
    for p in (a.engine.split(",") if a.engine else []):
        for d in load_jsonl(p):
            if any(BAD.search(t) for _, t in d.turns):
                dropped += 1
            else:
                eng.append((d, True))
    rng.shuffle(eng)
    items += eng[: a.max_engine]
    rng.shuffle(items)

    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    n = 0
    with open(a.out, "w", encoding="utf-8") as f:
        for d, aug in items:
            f.write(json.dumps(to_messages(d, rng, aug), ensure_ascii=False) + "\n")
            n += 1
        for q, ans in SELF * 6:
            m = {"messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": q}, {"role": "assistant", "content": ans}], "intent": "self"}
            f.write(json.dumps(m, ensure_ascii=False) + "\n")
            n += 1
    print(f"записано {n} диалогов в {a.out}; отброшено как «про маленькую модель»: {dropped}")


if __name__ == "__main__":
    main()
