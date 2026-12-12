"""PyTorch-модель <-> файл PMB1."""
from __future__ import annotations

import torch

from .net import Config, PartLM
from .pmb import read_pmb, write_pmb


def model_tensors(model: PartLM) -> dict:
    sd = {k: v.detach().float().cpu().numpy() for k, v in model.state_dict().items()}
    cfg = model.cfg
    t = {"tok_emb": sd["tok_emb.weight"]}
    for i in range(cfg.layers):
        p = f"layers.{i}."
        t[p + "attn_norm"] = sd[p + "attn_norm.weight"]
        for n in ("wq", "wk", "wv", "wo"):
            t[p + n] = sd[p + n + ".weight"]
        t[p + "ffn_norm"] = sd[p + "ffn_norm.weight"]
        for n in ("w_gate", "w_up", "w_down"):
            t[p + n] = sd[p + n + ".weight"]
    if cfg.final_norm:
        t["final_norm"] = sd["final_norm.weight"]
    if not cfg.tie:
        t["lm_head"] = sd["lm_head.weight"]
    return t


def export_pmb(model: PartLM, tokenizer_json: dict, path: str, meta: dict | None = None, quant: str = "q8"):
    meta = dict(meta or {})
    meta.setdefault("params", model.n_params())
    return write_pmb(path, model.cfg.to_dict(), tokenizer_json, model_tensors(model), meta, quant=quant)


def load_pmb_model(path: str):
    """Загружает PMB обратно в PyTorch (веса — уже «после квантования»), как это видит браузер."""
    header, tensors = read_pmb(path)
    cfg = Config.from_dict(header["arch"])
    model = PartLM(cfg)
    sd = {"tok_emb.weight": tensors["tok_emb"]}
    for i in range(cfg.layers):
        p = f"layers.{i}."
        sd[p + "attn_norm.weight"] = tensors[p + "attn_norm"]
        for n in ("wq", "wk", "wv", "wo"):
            sd[p + n + ".weight"] = tensors[p + n]
        sd[p + "ffn_norm.weight"] = tensors[p + "ffn_norm"]
        for n in ("w_gate", "w_up", "w_down"):
            sd[p + n + ".weight"] = tensors[p + n]
    if cfg.final_norm:
        sd["final_norm.weight"] = tensors["final_norm"]
    if not cfg.tie:
        sd["lm_head.weight"] = tensors["lm_head"]
    model.load_state_dict({k: torch.from_numpy(v) for k, v in sd.items()}, strict=True)
    model.eval()
    return model, header
