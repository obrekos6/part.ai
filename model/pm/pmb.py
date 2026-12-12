"""PMB1 — «Part Model Binary», наш мини-GGUF.

Как устроены локальные модели (GGUF и т.п.): один файл = метаданные + таблица тензоров + сами веса,
часто в квантованном виде (4–8 бит вместо 32). Здесь то же самое, только крошечное:

    "PMB1" | u32 длина_заголовка | JSON-заголовок (архитектура, токенайзер, таблица тензоров) | выравнивание | данные

Матрицы хранятся как int8 с отдельным множителем на каждую строку (симметричное квантование),
небольшие векторы (нормы) — как float32. В браузере int8 читается напрямую, без распаковки в float32.
"""
from __future__ import annotations

import hashlib
import json
import struct

import numpy as np

MAGIC = b"PMB1"


def quantize_rows(w: np.ndarray):
    w = np.asarray(w, dtype=np.float32)
    amax = np.abs(w).max(axis=1)
    scale = np.where(amax > 0, amax / 127.0, 1.0).astype(np.float32)
    q = np.clip(np.rint(w / scale[:, None]), -127, 127).astype(np.int8)
    return q, scale


def _pad(n, a=16):
    return (-n) % a


def write_pmb(path, arch: dict, tokenizer: dict, tensors: dict, meta: dict | None = None, quant="q8"):
    """tensors: имя -> np.ndarray float32. Матрицы (2D) -> q8, векторы (1D) -> f32."""
    blobs, table, off = [], [], 0

    def add(raw: bytes):
        nonlocal off
        start = off
        blobs.append(raw)
        off += len(raw)
        p = _pad(off)
        if p:
            blobs.append(b"\0" * p)
            off += p
        return start

    for name, arr in tensors.items():
        arr = np.asarray(arr, dtype=np.float32)
        if arr.ndim == 2 and quant == "q8":
            q, s = quantize_rows(arr)
            o = add(q.tobytes())
            so = add(s.tobytes())
            table.append({"name": name, "shape": list(arr.shape), "dtype": "q8", "offset": o, "scale_offset": so})
        else:
            o = add(arr.astype("<f4").tobytes())
            table.append({"name": name, "shape": list(arr.shape), "dtype": "f32", "offset": o})
    data = b"".join(blobs)
    header = {"format": "PMB1", "arch": arch, "tokenizer": tokenizer, "meta": meta or {}, "tensors": table}
    hj = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    hj += b" " * _pad(8 + len(hj))
    blob = MAGIC + struct.pack("<I", len(hj)) + hj + data
    with open(path, "wb") as f:
        f.write(blob)
    return {"bytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest()}


def read_pmb(path):
    """Возвращает (header, {имя: np.float32}) — q8 разворачивается в float32 (как это делает браузерный движок)."""
    with open(path, "rb") as f:
        raw = f.read()
    assert raw[:4] == MAGIC, "не PMB1"
    (hl,) = struct.unpack("<I", raw[4:8])
    header = json.loads(raw[8 : 8 + hl].decode("utf-8"))
    base = 8 + hl
    out = {}
    for t in header["tensors"]:
        shape = tuple(t["shape"])
        n = int(np.prod(shape))
        if t["dtype"] == "q8":
            q = np.frombuffer(raw, dtype=np.int8, count=n, offset=base + t["offset"]).reshape(shape)
            s = np.frombuffer(raw, dtype="<f4", count=shape[0], offset=base + t["scale_offset"])
            out[t["name"]] = q.astype(np.float32) * s[:, None]
        else:
            out[t["name"]] = np.frombuffer(raw, dtype="<f4", count=n, offset=base + t["offset"]).reshape(shape).copy()
    return header, out


def dump(path):
    """Аналог `gguf-dump`: показывает, что внутри модели."""
    header, tensors = read_pmb(path)
    a = header["arch"]
    total = sum(int(np.prod(t["shape"])) for t in header["tensors"])
    import os

    print(f"файл: {path}  ({os.path.getsize(path) / 1e6:.2f} МБ)")
    print(f"модель: {header.get('meta', {}).get('name', '?')}")
    print("архитектура:", ", ".join(f"{k}={v}" for k, v in a.items()))
    print(f"токенайзер: {header['tokenizer']['type']}, слияний: {len(header['tokenizer'].get('merges', []))}")
    print(f"всего параметров: {total:,}".replace(",", " "))
    print(f"{'тензор':34s} {'форма':>14s}  тип   параметров")
    for t in header["tensors"]:
        n = int(np.prod(t["shape"]))
        print(f"{t['name']:34s} {str(tuple(t['shape'])):>14s}  {t['dtype']:4s}  {n:>9,}".replace(",", " "))


if __name__ == "__main__":
    import sys

    dump(sys.argv[1])
