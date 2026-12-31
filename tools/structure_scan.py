#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
公式结构拆解：验证「长公式 = 共轭(S) · 交换子(A,B) · S⁻¹」这一底层规律。

输入：tools/_work/macro_dict.json（macro_scan.py 的输出）
输出：
  1. 每条宏的结构拆解（setup / A / B / 长度）
  2. 统计：多少条能被识别为纯交换子、共轭交换子、纯共轭

用法：
    python tools/structure_scan.py
    python tools/structure_scan.py --top 15 --max-setup 8 --max-ab 8

说明：
  · 共轭：S · C · S⁻¹     —— setup + 核心 + 反向 setup
  · 交换子：A B A⁻¹ B⁻¹   —— 魔方里绝大多数短公式的骨架
  · 逆序：把序列倒过来，每个转动取逆（R↔R'，R2↔R2）
"""

import os
import json
import argparse

PROJECT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DICT = os.path.join(PROJECT, "tools", "_work", "macro_dict.json")


def inv_token(tok):
    face, mod = tok[0], tok[1:]
    if mod == "":
        return face + "'"
    if mod == "'":
        return face
    return face + "2"            # R2 的逆还是 R2


def inv_seq(seq):
    return [inv_token(t) for t in reversed(seq)]


def find_conjugation(seq, max_setup=8):
    """若 seq == S + core + S⁻¹，返回 (S, core)"""
    n = len(seq)
    for k in range(1, min(max_setup, n // 2) + 1):
        if seq[n - k:] == inv_seq(seq[:k]):
            return seq[:k], seq[k:n - k]
    return None


def find_commutator(seq, max_ab=8):
    """若 seq == A B A⁻¹ B⁻¹，返回 (A, B)"""
    n = len(seq)
    for la in range(1, min(max_ab, n // 3) + 1):
        A = seq[:la]
        invA = inv_seq(A)
        for lb in range(1, min(max_ab, (n - 2 * la) // 1) + 1):
            if la + lb + la + lb != n:
                continue
            B = seq[la:la + lb]
            if seq[la + lb:la + lb + la] == invA and seq[la + lb + la:] == inv_seq(B):
                return A, B
    return None


def analyze(seq, max_setup=8, max_ab=8):
    """递归拆解，返回结构化描述"""
    node = {"seq": seq, "kind": "raw", "setup": None, "inner": None, "A": None, "B": None}

    cm = find_commutator(seq, max_ab)
    if cm:
        node["kind"] = "commutator"
        node["A"], node["B"] = cm
        return node

    cj = find_conjugation(seq, max_setup)
    if cj:
        S, core = cj
        node["kind"] = "conjugate"
        node["setup"] = S
        node["inner"] = analyze(core, max_setup, max_ab)
        if node["inner"]["kind"] == "commutator":
            node["kind"] = "conjugate_commutator"
        return node

    return node


def render(node, indent=0):
    pad = " " * indent
    kind = node["kind"]
    seq = " ".join(node["seq"])
    if kind == "commutator":
        A = " ".join(node["A"])
        B = " ".join(node["B"])
        return [f"{pad}交换子  [{A}] , [{B}]"]
    if kind in ("conjugate", "conjugate_commutator"):
        S = " ".join(node["setup"])
        lines = [f"{pad}共轭    S = [{S}]   （核心长度 {len(node['inner']['seq'])} 步）"]
        lines += render(node["inner"], indent + 2)
        return lines
    return [f"{pad}未识别（{len(node['seq'])} 步）：{seq}"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dict", default=DEFAULT_DICT)
    ap.add_argument("--top", type=int, default=12)
    ap.add_argument("--max-setup", type=int, default=8)
    ap.add_argument("--max-ab", type=int, default=8)
    args = ap.parse_args()

    if not os.path.exists(args.dict):
        raise SystemExit(f"找不到字典文件：{args.dict}\n先跑 python tools/macro_scan.py")

    data = json.load(open(args.dict, encoding="utf-8"))
    macros = data.get("macros", [])
    if not macros:
        raise SystemExit("字典里没有宏")

    macros.sort(key=lambda m: (-m["count"], -m["len"]))

    stats = {"conjugate_commutator": 0, "commutator": 0, "conjugate": 0, "raw": 0}
    print(f"共 {len(macros)} 条宏，取前 {args.top} 条做结构拆解\n")
    print("=" * 78)

    for m in macros[:args.top]:
        seq = m["pattern"].split()
        node = analyze(seq, args.max_setup, args.max_ab)
        stats[node["kind"]] = stats.get(node["kind"], 0) + 1

        print(f"\n【{m['count']} 次 × {m['len']} 步】 {' '.join(seq)}")
        for line in render(node):
            print("   " + line)

    print("\n" + "=" * 78)
    total = sum(stats.values())
    print(f"结构统计（前 {args.top} 条）：")
    for k, label in [("conjugate_commutator", "共轭 + 交换子"), ("commutator", "纯交换子"),
                     ("conjugate", "纯共轭"), ("raw", "未识别")]:
        if stats.get(k):
            print(f"  {label:<12} {stats[k]:>3} 条（{stats[k]/total*100:.0f}%）")


if __name__ == "__main__":
    main()
