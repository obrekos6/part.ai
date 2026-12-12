"""Формат диалога (должен совпадать с LocalLM.buildPrompt в src/js/llm/lm.js).

    <bos> <usr> реплика <bot> ответ <eos> <usr> реплика <bot> [<think> размышления </think>] ответ <eos>

Размышления («думалка») есть только у ПОСЛЕДНЕЙ реплики модели: в истории браузер их выбрасывает.
Обучаем мы только на последнем ответе (веса loss = 1), всё остальное — контекст.
"""
from __future__ import annotations

from .bpe import BOS, BOT, ENDTHINK, EOS, THINK, USR, BPE


def prompt_ids(bpe: BPE, history, think: bool = False) -> list[int]:
    """history: [(role, text), ...], последняя — от пользователя."""
    ids = [BOS]
    for role, text in history:
        if role == "user":
            ids += [USR] + bpe.encode(text.strip())
        else:
            ids += [BOT] + bpe.encode(text.strip()) + [EOS]
    ids.append(BOT)
    if think:
        ids.append(THINK)
    return ids


def train_example(bpe: BPE, history, answer: str, think_text: str | None = None):
    """Возвращает (ids, weights): weights=1 на том, что модель должна выдать сама."""
    prompt = prompt_ids(bpe, history, think=False)
    target = []
    if think_text:
        target += [THINK] + bpe.encode(think_text.strip()) + [ENDTHINK]
    target += bpe.encode(answer.strip()) + [EOS]
    return prompt + target, [0] * len(prompt) + [1] * len(target)
