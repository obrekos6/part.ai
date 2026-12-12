"""Данные part-mini: разбор «золотых» диалогов, подстановки, аугментации, JSONL от генератора."""
from __future__ import annotations

import glob
import json
import random
from dataclasses import dataclass, field


@dataclass
class Dialogue:
    intent: str
    turns: list  # [(role, text)], role in {"user", "bot"}; начинается с user
    think: list = field(default_factory=list)  # по одному элементу на каждую реплику бота (или None)
    src: str = "golden"

    def bot_indices(self):
        return [i for i, (r, _) in enumerate(self.turns) if r == "bot"]


def parse_golden(path: str) -> list[Dialogue]:
    """Формат файла описан в начале data/golden/*.txt."""
    out: list[Dialogue] = []
    intent = "misc"
    cur: Dialogue | None = None
    mode = None
    buf: list[str] = []
    pending_think = None

    def flush_turn():
        nonlocal mode, buf, pending_think
        if mode is None or cur is None:
            mode, buf = None, []
            return
        text = "\n".join(buf).strip()
        if mode == "Q":
            cur.turns.append(("user", text))
        elif mode == "A":
            cur.turns.append(("bot", text))
            cur.think.append(pending_think)
            pending_think = None
        elif mode == "T":
            pending_think = text
        mode, buf = None, []

    alts: list[str] = []

    def flush_dialogue():
        nonlocal cur, alts
        flush_turn()
        if cur is not None and len(cur.turns) >= 2 and cur.turns[-1][0] == "bot":
            out.append(cur)
            for alt in alts:  # «Q+:» — другие формулировки того же первого вопроса, ответ общий
                out.append(Dialogue(cur.intent, [("user", alt)] + list(cur.turns[1:]), list(cur.think), src=cur.src))
        cur, alts = None, []

    with open(path, encoding="utf-8") as f:
        for line in f.read().split("\n"):
            if line.startswith("## "):
                flush_dialogue()
                intent = line[3:].strip()
            elif line.startswith("Q: "):
                flush_dialogue()
                cur = Dialogue(intent, [], [], src=path)
                mode, buf = "Q", [line[3:]]
            elif line.startswith("Q+: "):
                flush_turn()
                alts += [t.strip() for t in line[4:].split(" | ") if t.strip()]
                mode, buf = None, []
            elif line.startswith("Q> "):
                flush_turn()
                mode, buf = "Q", [line[3:]]
            elif line.startswith("T: "):
                flush_turn()
                mode, buf = "T", [line[3:]]
            elif line.startswith("A: "):
                flush_turn()
                mode, buf = "A", [line[3:]]
            elif mode is not None:
                buf.append(line)
    flush_dialogue()
    return out


def load_golden(pattern: str) -> list[Dialogue]:
    items: list[Dialogue] = []
    for p in sorted(glob.glob(pattern)):
        items += parse_golden(p)
    return items


def load_jsonl(path: str) -> list[Dialogue]:
    items = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            o = json.loads(line)
            items.append(Dialogue(o["intent"], [tuple(t) for t in o["turns"]], o.get("think") or [], src=path))
    return items


def save_jsonl(items: list[Dialogue], path: str) -> None:
    with open(path, "w", encoding="utf-8") as f:
        for d in items:
            f.write(json.dumps({"intent": d.intent, "turns": d.turns, "think": d.think}, ensure_ascii=False) + "\n")


def subst(text: str, subs: dict) -> str:
    for k, v in subs.items():
        text = text.replace(k, v)
    return text


def fmt_params(n: int) -> str:
    if n < 1_000_000:
        return f"{round(n / 1000)} тысяч"
    return f"{n / 1e6:.1f}".replace(".", ",") + " млн"


def fmt_layers(n: int) -> str:
    """4 -> «4 слоя», 5 -> «5 слоёв», 21 -> «21 слой»."""
    if n % 10 == 1 and n % 100 != 11:
        w = "слой"
    elif 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14:
        w = "слоя"
    else:
        w = "слоёв"
    return f"{n} {w}"


def approx_params(cfg: dict) -> int:
    V, d, L, ff = cfg["vocab"], cfg["dim"], cfg["layers"], cfg["ff"]
    n = V * d + L * (4 * d * d + 3 * d * ff + 2 * d) + (d if cfg.get("final_norm", True) else 0)
    if not cfg.get("tie", True):
        n += V * d
    return n


# --- аугментации реплик пользователя ---------------------------------------------------
_KEYB = {
    "а": "ыв", "б": "ью", "в": "ыа", "г": "нш", "д": "лж", "е": "кн", "ж": "дэ", "з": "щх", "и": "мт",
    "й": "цф", "к": "уе", "л": "од", "м": "си", "н": "ег", "о": "рл", "п": "ар", "р": "по", "с": "чм",
    "т": "иь", "у": "цк", "ф": "йы", "х": "зъ", "ц": "йу", "ч": "яс", "ш": "гщ", "щ": "шз", "ы": "фв",
    "ь": "тб", "э": "ж", "ю": "б", "я": "ч", "ё": "е",
}


def augment_user(text: str, rng: random.Random) -> str:
    """Живые люди пишут небрежно: регистр, пунктуация, опечатки, растянутые буквы."""
    if not text:
        return text
    r = rng.random()
    if r < 0.35:
        text = text[0].lower() + text[1:]
    elif r < 0.40:
        text = text.lower()
    elif r < 0.42:
        text = text.upper()
    if rng.random() < 0.25:
        text = text.rstrip("?!.")
    if rng.random() < 0.06 and len(text) > 4:
        i = rng.randrange(1, len(text) - 2)
        if text[i].isalpha() and text[i + 1].isalpha():
            text = text[:i] + text[i + 1] + text[i] + text[i + 2:]  # перестановка соседних букв
    if rng.random() < 0.05 and len(text) > 4:
        i = rng.randrange(1, len(text) - 1)
        ch = text[i].lower()
        if ch in _KEYB:
            text = text[:i] + rng.choice(_KEYB[ch]) + text[i + 1:]  # соседняя клавиша
    if rng.random() < 0.04:
        j = rng.randrange(len(text))
        if text[j].isalpha():
            text = text[: j + 1] + text[j] * rng.randint(1, 3) + text[j + 1:]  # приветттт
    if rng.random() < 0.03:
        text += rng.choice([" пожалуйста", " плиз", " )", "))", " :)"])
    return text
