"""part-mini: декодерный трансформер в стиле Llama (то, из чего устроены локальные модели на 6 ГБ — только крошечный).

    токены -> эмбеддинги -> N x [RMSNorm -> внимание (RoPE) -> +  RMSNorm -> SwiGLU -> +] -> RMSNorm -> логиты

Всё без bias-ов, эмбеддинги входа и выхода общие (tie), 0 слоёв допустимо (тогда это биграммная сеть).
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass

import torch
import torch.nn as nn
import torch.nn.functional as F


@dataclass
class Config:
    vocab: int = 3072
    dim: int = 256
    layers: int = 6
    heads: int = 4
    ff: int = 704
    ctx: int = 384
    rope_theta: float = 10000.0
    eps: float = 1e-5
    tie: bool = True
    final_norm: bool = True

    def to_dict(self):
        return asdict(self)

    @staticmethod
    def from_dict(d):
        return Config(**{k: v for k, v in d.items() if k in Config.__dataclass_fields__})


class RMSNorm(nn.Module):
    def __init__(self, dim, eps):
        super().__init__()
        self.eps = eps
        self.weight = nn.Parameter(torch.ones(dim))

    def forward(self, x):
        xf = x.float()
        xf = xf * torch.rsqrt(xf.pow(2).mean(-1, keepdim=True) + self.eps)
        return xf.type_as(x) * self.weight.type_as(x)


def rope_tables(head_dim, ctx, theta, device=None):
    half = head_dim // 2
    freqs = theta ** (-torch.arange(0, half, dtype=torch.float32, device=device) / half)
    ang = torch.arange(ctx, dtype=torch.float32, device=device)[:, None] * freqs[None, :]
    return torch.cos(ang), torch.sin(ang)  # [ctx, half]


def apply_rope(x, cos, sin):
    # x: [B, H, T, hd]; «половинная» схема Llama: пары (i, i + hd/2)
    half = x.shape[-1] // 2
    x1, x2 = x[..., :half], x[..., half:]
    c, s = cos[: x.shape[2]][None, None], sin[: x.shape[2]][None, None]
    return torch.cat([x1 * c - x2 * s, x1 * s + x2 * c], dim=-1)


class Block(nn.Module):
    def __init__(self, cfg: Config):
        super().__init__()
        d = cfg.dim
        self.heads = cfg.heads
        self.attn_norm = RMSNorm(d, cfg.eps)
        self.wq = nn.Linear(d, d, bias=False)
        self.wk = nn.Linear(d, d, bias=False)
        self.wv = nn.Linear(d, d, bias=False)
        self.wo = nn.Linear(d, d, bias=False)
        self.ffn_norm = RMSNorm(d, cfg.eps)
        self.w_gate = nn.Linear(d, cfg.ff, bias=False)
        self.w_up = nn.Linear(d, cfg.ff, bias=False)
        self.w_down = nn.Linear(cfg.ff, d, bias=False)

    def forward(self, x, cos, sin):
        B, T, D = x.shape
        H = self.heads
        h = self.attn_norm(x)
        q = self.wq(h).view(B, T, H, -1).transpose(1, 2)
        k = self.wk(h).view(B, T, H, -1).transpose(1, 2)
        v = self.wv(h).view(B, T, H, -1).transpose(1, 2)
        q, k = apply_rope(q, cos, sin), apply_rope(k, cos, sin)
        a = F.scaled_dot_product_attention(q, k, v, is_causal=True)
        x = x + self.wo(a.transpose(1, 2).reshape(B, T, D))
        h = self.ffn_norm(x)
        return x + self.w_down(F.silu(self.w_gate(h)) * self.w_up(h))


class PartLM(nn.Module):
    def __init__(self, cfg: Config):
        super().__init__()
        self.cfg = cfg
        self.tok_emb = nn.Embedding(cfg.vocab, cfg.dim)
        self.layers = nn.ModuleList([Block(cfg) for _ in range(cfg.layers)])
        self.final_norm = RMSNorm(cfg.dim, cfg.eps) if cfg.final_norm else nn.Identity()
        self.lm_head = None if cfg.tie else nn.Linear(cfg.dim, cfg.vocab, bias=False)
        cos, sin = rope_tables(cfg.dim // cfg.heads, cfg.ctx, cfg.rope_theta)
        self.register_buffer("cos", cos, persistent=False)
        self.register_buffer("sin", sin, persistent=False)
        self.apply(self._init)
        # «глубинная» инициализация: выходные проекции остатков делаем меньше
        for blk in self.layers:
            for lin in (blk.wo, blk.w_down):
                nn.init.normal_(lin.weight, 0.0, 0.02 / math.sqrt(2 * max(cfg.layers, 1)))

    @staticmethod
    def _init(m):
        if isinstance(m, (nn.Linear, nn.Embedding)):
            nn.init.normal_(m.weight, 0.0, 0.02)

    def n_params(self):
        return sum(p.numel() for p in self.parameters())

    def hidden(self, idx):
        x = self.tok_emb(idx)
        for blk in self.layers:
            x = blk(x, self.cos, self.sin)
        return self.final_norm(x)

    def head(self, h):
        w = self.tok_emb.weight if self.lm_head is None else self.lm_head.weight
        return F.linear(h, w)

    def forward(self, idx, targets=None, weights=None):
        """targets/weights: [B,T]; weight 0 = не учим на этом токене (промпт пользователя, паддинг)."""
        h = self.hidden(idx)
        if targets is None:
            return self.head(h)
        # форма тензоров постоянна (B*T): выбирать позиции по маске нельзя — у oneDNN на каждую новую форму
        # создаётся новое ядро, и память растёт без остановки
        logits = self.head(h).float()
        loss = F.cross_entropy(logits.reshape(-1, logits.size(-1)), targets.reshape(-1), reduction="none").view_as(weights)
        w = weights.float()
        return (loss * w).sum() / w.sum().clamp(min=1.0)

    @torch.no_grad()
    def generate(self, ids, max_new=200, temperature=0.8, top_k=50, top_p=0.95, stop=(2, 3), generator=None):
        """Простая выборка без KV-кэша (для оценки при обучении; в браузере всё быстрее)."""
        self.eval()
        ids = list(ids)
        for _ in range(max_new):
            ctx = torch.tensor([ids[-self.cfg.ctx:]])
            logits = self(ctx)[0, -1].float()
            logits[:2] = -1e9
            logits[5 + 2:16] = -1e9  # служебные «резервные» токены
            if temperature <= 0:
                nxt = int(logits.argmax())
            else:
                logits = logits / temperature
                if top_k:
                    v, _ = torch.topk(logits, min(top_k, logits.numel()))
                    logits[logits < v[-1]] = -1e9
                probs = F.softmax(logits, -1)
                if top_p < 1.0:
                    sp, si = torch.sort(probs, descending=True)
                    cum = torch.cumsum(sp, 0)
                    sp[cum - sp > top_p] = 0
                    probs = torch.zeros_like(probs).scatter_(0, si, sp)
                    probs /= probs.sum()
                nxt = int(torch.multinomial(probs, 1, generator=generator))
            ids.append(nxt)
            if nxt in stop:
                break
        return ids
