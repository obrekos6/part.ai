"""Обучение part-mini «с нуля» по рецепту.

    cd model && python -m pm.train recipes/v2.json

Рецепт (JSON) описывает всё: архитектуру, источники данных, гиперпараметры. Результат —
model/runs/<id>/ (токенайзер, лог, примеры) и public/model/part-<id>.pmb (файл для сайта).
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import os
import random
import time

import numpy as np
import torch

from .bpe import BPE, load_tokenizer, train_bpe
from .chat import train_example
from .data import Dialogue, approx_params, augment_user, fmt_layers, fmt_params, load_golden, load_jsonl, subst
from .export import export_pmb
from .net import Config, PartLM

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MODEL_DIR = os.path.join(ROOT, "model")


def p(path):  # путь из рецепта -> абсолютный (относительно model/)
    return path if os.path.isabs(path) else os.path.join(MODEL_DIR, path)


def load_sources(recipe, rng):
    """-> (train_plan, val_plan): списки (history, answer, think_text)."""
    train, val = [], []
    think_fn = None
    if recipe.get("think"):
        from importlib import import_module

        think_fn = import_module(recipe.get("think_module", "data.humor.think")).make_think
    subs = recipe["_subs"]
    for src in recipe["data"]:
        if "golden" in src:
            dialogues = load_golden(p(src["golden"]))
        else:
            dialogues = load_jsonl(p(src["jsonl"]))
        repeat, aug = src.get("repeat", 1), src.get("augment", False)
        for k, d in enumerate(dialogues):
            is_val = (k % 25 == 7) and src.get("val", True)
            copies = 1 if is_val else repeat
            for _ in range(copies):
                turns = [(r, subst(t, subs)) for r, t in d.turns]
                if aug:
                    turns = [(r, augment_user(t, rng) if r == "user" else t) for r, t in turns]
                bi = 0
                for i, (r, t) in enumerate(turns):
                    if r != "bot":
                        continue
                    hist = turns[:i]
                    th = None
                    if recipe.get("think"):
                        th = d.think[bi] if bi < len(d.think) and d.think[bi] else None
                        if th is None:
                            th = think_fn(d.intent, hist, t, rng)
                        th = subst(th, subs)
                    (val if is_val else train).append((hist, t, th))
                    bi += 1
    return train, val


def plan_texts(plan):
    for hist, ans, th in plan:
        for _, t in hist:
            yield t
        yield ans
        if th:
            yield th


PAD_TO = 16  # длины батчей кратны 16: мало разных форм тензоров -> память не пухнет, ядра oneDNN переиспользуются


def make_batches(examples, max_tokens, rng):
    """-> список (индексы, длина L); внутри батча похожие по длине примеры."""
    order = sorted(range(len(examples)), key=lambda i: len(examples[i][0]))
    out, cur, cur_L = [], [], 0
    for i in order:
        L = ((len(examples[i][0]) - 1 + PAD_TO - 1) // PAD_TO) * PAD_TO
        if cur and L * (len(cur) + 1) > max_tokens:
            out.append((cur, cur_L))
            cur = []
        cur.append(i)
        cur_L = L
    if cur:
        out.append((cur, cur_L))
    rng.shuffle(out)
    return out


def collate(examples, idxs, L):
    B = len(idxs)
    x = np.zeros((B, L), dtype=np.int64)
    y = np.zeros((B, L), dtype=np.int64)
    w = np.zeros((B, L), dtype=np.float32)
    for b, i in enumerate(idxs):
        ids, ww = examples[i]
        n = len(ids) - 1
        x[b, :n] = ids[:-1]
        y[b, :n] = ids[1:]
        w[b, :n] = ww[1:]
    return torch.from_numpy(x), torch.from_numpy(y), torch.from_numpy(w)


@torch.no_grad()
def evaluate(model, examples, max_tokens, use_bf16):
    if not examples:
        return float("nan")
    model.eval()
    tot, cnt = 0.0, 0.0
    for idxs, L in make_batches(examples, max_tokens, random.Random(0)):
        x, y, w = collate(examples, idxs, L)
        with torch.autocast("cpu", dtype=torch.bfloat16, enabled=use_bf16):
            loss = model(x, y, w)
        n = float((w > 0).sum())
        tot += loss.item() * n
        cnt += n
    return tot / max(cnt, 1)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("recipe")
    ap.add_argument("--steps", type=int, default=None, help="переопределить число шагов (для проверки)")
    ap.add_argument("--no-export", action="store_true")
    args = ap.parse_args(argv)

    with open(p(args.recipe), encoding="utf-8") as f:
        recipe = json.load(f)
    rid = recipe["id"]
    tr = dict(recipe["train"])
    if args.steps:
        tr["steps"] = args.steps
    torch.manual_seed(tr.get("seed", 1))
    rng = random.Random(tr.get("seed", 1))
    torch.set_num_threads(os.cpu_count() or 4)
    run_dir = os.path.join(MODEL_DIR, "runs", rid)
    os.makedirs(run_dir, exist_ok=True)
    log = open(os.path.join(run_dir, "train.log"), "w", encoding="utf-8")

    def say(*a):
        s = " ".join(str(x) for x in a)
        print(s, flush=True)
        log.write(s + "\n")
        log.flush()

    t0 = time.time()
    mcfg = dict(recipe["model"])
    mcfg["vocab"] = 272 + recipe["bpe_merges"]
    recipe["_subs"] = {
        "%P%": fmt_params(approx_params(mcfg)),
        "%VER%": recipe["nick"],
        "%CTX%": str(mcfg["ctx"]),
        "%L%": fmt_layers(mcfg["layers"]),
    }
    say(f"== {rid} «{recipe['nick']}»: данные...")
    train_plan, val_plan = load_sources(recipe, rng)
    say(f"   примеров: train {len(train_plan)}, val {len(val_plan)}; подстановки {recipe['_subs']}")

    init = recipe.get("init_from")  # дообучение: берём токенайзер и веса прошлой версии
    if init:
        say(f"   токенайзер: берём у {init}")
        bpe = load_tokenizer(os.path.join(MODEL_DIR, "runs", init, "tokenizer.json"))
    else:
        say("   токенайзер (BPE)...")
        bpe = train_bpe(plan_texts(train_plan), recipe["bpe_merges"], verbose=False)
    with open(os.path.join(run_dir, "tokenizer.json"), "w", encoding="utf-8") as f:  # сразу, чтобы можно было продолжить прерванный запуск
        json.dump(bpe.to_json(), f, ensure_ascii=False)
    cfg = Config(vocab=bpe.vocab_size, **{k: v for k, v in recipe["model"].items()})
    cfg.tie = recipe["model"].get("tie", True)
    ctx = cfg.ctx

    def encode_plan(plan):
        out = []
        for hist, ans, th in plan:
            ids, w = train_example(bpe, hist, ans, th)
            if len(ids) <= ctx:
                out.append((np.asarray(ids, dtype=np.int32), np.asarray(w, dtype=np.float32)))
        return out

    train_ex, val_ex = encode_plan(train_plan), encode_plan(val_plan)
    ntok = sum(len(i) for i, _ in train_ex)
    n_plan = len(train_plan)
    del train_plan, val_plan
    say(f"   токенов в train: {ntok:,}; словарь: {bpe.vocab_size}; пропущено длинных: {n_plan - len(train_ex)}")

    model = PartLM(cfg)
    if init:
        ck = torch.load(os.path.join(MODEL_DIR, "runs", init, "ckpt.pt"), map_location="cpu")
        model.load_state_dict(ck["model"])
        say(f"   веса загружены из {init}")
    n_params = model.n_params()
    say(f"   модель: {n_params:,} параметров ({cfg.layers} слоёв, dim {cfg.dim}); P-подстановка: {recipe['_subs']['%P%']}")
    ema = copy.deepcopy(model) if tr.get("ema", 0) > 0 else None

    decay, nodecay = [], []
    for n, prm in model.named_parameters():
        (decay if prm.ndim >= 2 else nodecay).append(prm)
    try:
        opt = torch.optim.AdamW([{"params": decay, "weight_decay": tr.get("wd", 0.1)}, {"params": nodecay, "weight_decay": 0.0}],
                                lr=tr["lr"], betas=(0.9, 0.95), fused=True)
    except Exception:
        opt = torch.optim.AdamW([{"params": decay, "weight_decay": tr.get("wd", 0.1)}, {"params": nodecay, "weight_decay": 0.0}],
                                lr=tr["lr"], betas=(0.9, 0.95))
    steps, warm, lr_max = tr["steps"], tr.get("warmup", 100), tr["lr"]
    min_frac = tr.get("min_lr_frac", 0.1)
    use_bf16 = tr.get("bf16", True)
    max_tokens = tr.get("batch_tokens", 8192)

    def lr_at(s):
        if s < warm:
            return lr_max * (s + 1) / warm
        pr = (s - warm) / max(1, steps - warm)
        return lr_max * (min_frac + (1 - min_frac) * 0.5 * (1 + math.cos(math.pi * pr)))

    step, epoch, seen, loss_ema = 0, 0, 0, None
    say(f"== обучение: {steps} шагов, ~{max_tokens} токенов на батч, bf16={use_bf16}")
    while step < steps:
        for idxs, L in make_batches(train_ex, max_tokens, rng):
            if step >= steps:
                break
            model.train()
            x, y, w = collate(train_ex, idxs, L)
            for g in opt.param_groups:
                g["lr"] = lr_at(step)
            with torch.autocast("cpu", dtype=torch.bfloat16, enabled=use_bf16):
                loss = model(x, y, w)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            if ema is not None:
                d = min(tr["ema"], (1 + step) / (10 + step))
                with torch.no_grad():
                    torch._foreach_mul_(list(ema.parameters()), d)
                    torch._foreach_add_(list(ema.parameters()), list(model.parameters()), alpha=1 - d)
            step += 1
            seen += int((w > 0).sum())
            lv = loss.item()
            loss_ema = lv if loss_ema is None else 0.98 * loss_ema + 0.02 * lv
            if step % tr.get("log_every", 50) == 0 or step == 1:
                say(f"шаг {step:5d}/{steps}  loss {loss_ema:.3f}  lr {lr_at(step):.5f}  эпоха {epoch}  {time.time() - t0:5.0f}с")
            if step % tr.get("eval_every", 500) == 0 or step == steps:
                tgt = ema if ema is not None else model
                say(f"   val loss: {evaluate(tgt, val_ex, max_tokens, use_bf16):.3f}" + ("  (EMA)" if ema is not None else ""))
                torch.save({"model": tgt.state_dict(), "cfg": cfg.to_dict(), "step": step}, os.path.join(run_dir, "ckpt_last.pt"))
        epoch += 1

    final = ema if ema is not None else model
    val_loss = evaluate(final, val_ex, max_tokens, use_bf16)
    say(f"== готово за {time.time() - t0:.0f}с; val loss {val_loss:.3f}")
    torch.save({"model": final.state_dict(), "cfg": cfg.to_dict()}, os.path.join(run_dir, "ckpt.pt"))
    with open(os.path.join(run_dir, "tokenizer.json"), "w", encoding="utf-8") as f:
        json.dump(bpe.to_json(), f, ensure_ascii=False)

    meta = {
        "name": f"part-mini {rid} «{recipe['nick']}»", "id": rid, "version": recipe.get("version"), "nick": recipe["nick"],
        "think": bool(recipe.get("think")), "params": n_params, "sampling": recipe.get("sampling", {}),
        "trained": {"steps": steps, "val_loss": round(val_loss, 4), "tokens": ntok, "examples": len(train_ex),
                    "minutes": round((time.time() - t0) / 60, 1), "ema": tr.get("ema", 0)},
        "description": recipe.get("description", ""),
    }
    with open(os.path.join(run_dir, "summary.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    if not args.no_export:
        out = os.path.join(ROOT, "public", "model", f"part-{rid}.pmb")
        os.makedirs(os.path.dirname(out), exist_ok=True)
        info = export_pmb(final, bpe.to_json(), out, meta)
        say(f"   экспорт: {out}  ({info['bytes'] / 1e6:.2f} МБ)")

    # несколько ответов прямо сейчас — чтобы сразу видеть, что получилось
    say("== примеры (температура 0.8):")
    final.eval()
    from .bpe import BOT, THINK
    from .chat import prompt_ids

    for q in recipe.get("preview", ["привет", "расскажи анекдот", "сколько будет 2+2?", "что такое борщ?", "ты кто?"]):
        ids = prompt_ids(bpe, [("user", q)], think=bool(recipe.get("think")))
        out = final.generate(ids, max_new=140, temperature=0.8, top_k=50, top_p=0.95)
        say(f"Q: {q}\nA: {bpe.decode(out[len(ids):])}\n")


if __name__ == "__main__":
    main()
