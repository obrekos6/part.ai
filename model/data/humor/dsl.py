"""Мини-язык шаблонов для генератора данных part-mini.

    [а|б|в]       случайный вариант (можно вкладывать, можно пустой: [|слово])
    {слот}        значение из банка слов (внутри одного диалога повторное {слот} = то же значение)
    {слот2}       независимая вторая выборка из того же банка
    {x} {y}       «сущность» из реплики пользователя (слово из словаря существительных)
    {x.acc}       та же сущность в винительном падеже («про парту»)
    {x.cap} {x.up} {x.low} {x.q}   регистр / «ёлочки»; можно цеплять: {x.acc.cap}
    {#2-9}        случайное целое;  {#a:2-9} — то же, но запоминается под именем a
    {echo}        вся реплика пользователя (без финальных знаков препинания)
    \\n            перевод строки;   \\[ \\] \\{ \\} \\| — сами символы
"""
from __future__ import annotations

import random
import re


class Entity:
    __slots__ = ("nom", "acc", "cat")

    def __init__(self, nom, acc=None, cat="other"):
        self.nom, self.acc, self.cat = nom, acc or nom, cat


class Ctx:
    def __init__(self, rng: random.Random, banks: dict, ent_pool=None):
        self.rng = rng
        self.banks = banks
        self.ent_pool = ent_pool or []
        self.bound: dict = {}
        self.entities: dict[str, Entity] = {}
        self.echo = ""
        self.depth = 0

    # --- сущности ---
    def entity(self, key: str) -> Entity:
        if key in ("pick", "other"):
            if "pick" not in self.entities:
                self.entities["pick"] = self.rng.choice([self.entity("x"), self.entity("y")])
            pk = self.entities["pick"]
            if key == "pick":
                return pk
            return self.entity("y") if pk is self.entity("x") else self.entity("x")
        e = self.entities.get(key)
        if e is None:
            if not self.ent_pool:
                raise KeyError(f"в шаблоне нужен {{{key}}}, но у интента нет ent=")
            for _ in range(20):
                e = self.rng.choice(self.ent_pool)
                if all(e is not o for o in self.entities.values()):
                    break
            self.entities[key] = e
        return e

    def draw(self, name: str):
        """{bank} {bank2} {bank@} {bank@y}: значение из банка; «@» — банк `bank_<категория сущности>`."""
        if name in self.bound:
            return self.bound[name]
        m = re.match(r"([A-Za-z_]+?)(\d*)(?:@(\w*))?$", name)
        if not m:
            raise KeyError(f"странное имя банка «{name}»")
        base, _, who = m.groups()
        if "@" in name:
            cat = self.entity(who or "x").cat
            bank = self.banks.get(f"{base}_{cat}") or self.banks.get(f"{base}_other")
            what = f"{base}_{cat}"
        else:
            bank = self.banks.get(base)
            what = base
        if not bank:
            raise KeyError(f"нет банка слов «{what}»")
        v = self.rng.choice(bank)
        if re.search(r"\d", name):  # {petname1} {petname2}: разные значения из одного банка
            used = {val for k, val in self.bound.items() if k != name and re.match(re.escape(base) + r"\d*(@\w*)?$", k)}
            for _ in range(8):
                if v not in used:
                    break
                v = self.rng.choice(bank)
        if "{" in v or "[" in v or "\\" in v:
            self.depth += 1
            if self.depth > 6:
                raise RecursionError(f"банк «{what}» ссылается сам на себя")
            v = expand(v, self)
            self.depth -= 1
        self.bound[name] = v
        return v


_MODS = {
    "cap": lambda s: s[:1].upper() + s[1:],
    "up": lambda s: s.upper(),
    "low": lambda s: s.lower(),
    "q": lambda s: "«" + s + "»",
}


def slot(spec: str, ctx: Ctx) -> str:
    parts = spec.split(".")
    base, mods = parts[0], parts[1:]
    if base == "echo":
        val = ctx.echo
    elif base in ("x", "y", "z"):
        e = ctx.entity(base)
        val = e.acc if "acc" in mods else e.nom
    elif base in ("pick", "other"):
        e = ctx.entity(base)
        val = e.acc if "acc" in mods else e.nom
    elif base.startswith("#"):
        name = None
        body = base[1:]
        if ":" in body:
            name, body = body.split(":", 1)
        if name and ("#" + name) in ctx.bound:
            val = ctx.bound["#" + name]
        else:
            lo, hi = body.split("-")
            val = str(ctx.rng.randint(int(lo), int(hi)))
            if name:
                ctx.bound["#" + name] = val
    else:
        val = ctx.draw(base)
    for m in mods:
        if m in _MODS:
            val = _MODS[m](val)
    return val


def expand(s: str, ctx: Ctx) -> str:
    out: list[str] = []
    i, n = 0, len(s)
    while i < n:
        c = s[i]
        if c == "\\" and i + 1 < n:
            out.append("\n" if s[i + 1] == "n" else s[i + 1])
            i += 2
        elif c == "[":
            j, depth, start, alts = i + 1, 1, i + 1, []
            while j < n:
                ch = s[j]
                if ch == "\\":
                    j += 2
                    continue
                if ch == "[":
                    depth += 1
                elif ch == "]":
                    depth -= 1
                    if depth == 0:
                        alts.append(s[start:j])
                        break
                elif ch == "|" and depth == 1:
                    alts.append(s[start:j])
                    start = j + 1
                j += 1
            else:
                raise ValueError(f"не закрыта скобка в шаблоне: {s!r}")
            out.append(expand(ctx.rng.choice(alts), ctx))
            i = j + 1
        elif c == "{":
            j = s.index("}", i)
            out.append(slot(s[i + 1 : j], ctx))
            i = j + 1
        else:
            out.append(c)
            i += 1
    return "".join(out)


def split_top(s: str, sep: str = "|") -> list[str]:
    """Разделить по sep только вне квадратных скобок (и вне экранирования)."""
    out, depth, start, i = [], 0, 0, 0
    while i < len(s):
        c = s[i]
        if c == "\\":
            i += 2
            continue
        if c == "[":
            depth += 1
        elif c == "]":
            depth -= 1
        elif c == sep and depth == 0:
            out.append(s[start:i])
            start = i + 1
        i += 1
    out.append(s[start:])
    return out


# --- файлы .tpl --------------------------------------------------------------------
class Intent:
    def __init__(self, name, weight=1.0, ent=None, followups=None):
        self.name, self.weight, self.ent = name, weight, ent
        self.prompts: list[tuple[str, str]] = []  # (форма, шаблон)
        self.answers: dict[str, list[tuple[str, str]]] = {}  # категория -> [(форма, шаблон)]
        self.thinks: list[str] = []
        self.follow: list[tuple[str, str, str]] = []  # (реплика пользователя, ответ, тип) — продолжение диалога


def parse_tpl(text: str) -> list[Intent]:
    """
    @ имя вес=3 ent=noun            — начало интента
    ?[форма] шаблон реплики         — вариант реплики пользователя (форма: acc, nom ... необязательна)
    = категория                     — дальше идут ответы для этой категории сущности (по умолчанию *)
    -[форма] шаблон ответа          — вариант ответа (если форма указана — только к репликам такой же формы)
    ~ шаблон                        — «размышление» (для моделей с думалкой)
    >> шаблон реплики | шаблон ответа   — продолжение диалога (второй ход)
    """
    intents: list[Intent] = []
    cur: Intent | None = None
    cat = "*"
    for raw in text.split("\n"):
        line = raw.rstrip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("@"):
            parts = line[1:].split()
            kw = {k: v for k, v in (p.split("=", 1) for p in parts[1:] if "=" in p)}
            cur = Intent(parts[0], float(kw.get("вес", 1)), kw.get("ent"))
            intents.append(cur)
            cat = "*"
        elif cur is None:
            raise ValueError(f"строка вне интента: {line}")
        elif line.startswith("="):
            cat = line[1:].strip() or "*"
        elif line.startswith("?"):
            m = re.match(r"\?(\w*)\s(.*)", line)
            cur.prompts.append((m.group(1), m.group(2)))
        elif line.startswith("-"):
            m = re.match(r"-(\w*)\s(.*)", line)
            cur.answers.setdefault(cat, []).append((m.group(1), m.group(2)))
        elif line.startswith("~"):
            cur.thinks.append(line[1:].strip())
        elif line.startswith(">>"):
            q, _, a = line[2:].partition(" | ")
            cur.follow.append((q.strip(), a.strip(), cat))
        else:
            raise ValueError(f"непонятная строка: {line}")
    return intents
