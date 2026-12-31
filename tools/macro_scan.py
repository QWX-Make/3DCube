#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
渐进式宏提取：从"短片段打乱"一路加长到"完整打乱→还原"，看宏字典如何收敛。

用法（在项目根目录）：
    python tools/macro_scan.py
    python tools/macro_scan.py --cases 40 --lengths 5 10 15 20 25
    python tools/macro_scan.py --cases 60 --lengths 25 --min-len 8 --min-count 5

参数：
    --cases N        每个长度生成多少个状态（默认 40）
    --lengths L ...  打乱步数序列（默认 5 10 15 20 25）
    --min-len        宏的最短长度（默认 8）
    --max-len        宏的最长长度（默认 14）
    --min-count      宏的最少出现次数（默认 5）
    --top            打印多少个宏（默认 10）
    --out            字典输出文件（默认 tools/_work/macro_dict.json）

依赖：node（运行网页端三求解器）+ 已编译的 Java（生成打乱状态）。
"""

import os
import sys
import json
import argparse
import random
import subprocess
import time
from collections import Counter

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

PROJECT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLASSES = os.environ.get("CUBE_CLASSES", os.path.join(PROJECT, "target", "classes"))
NODE = os.environ.get("NODE_BIN", "node")
BRIDGE = os.path.join(PROJECT, "tools", "human_solutions.mjs")
WORK = os.path.join(PROJECT, "tools", "_work")

FACES = ["U", "R", "F", "D", "L", "B"]
MODS = ["", "'", "2"]
SOLVED = "U" * 9 + "R" * 9 + "F" * 9 + "D" * 9 + "L" * 9 + "B" * 9
HUMAN = ["lbl", "cfop", "roux"]


# ---------------------------------------------------------------- Java 行协议
class CubeCli:
    def __init__(self):
        self.proc = subprocess.Popen(
            ["java", "-cp", CLASSES, "min2phase.ABPathCli"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", bufsize=1,
        )
        if len(self._send("SOLVED")) != 54:
            raise RuntimeError(f"无法启动 Java 求解器，请检查 CLASSES={CLASSES}")

    def _send(self, line):
        self.proc.stdin.write(line + "\n")
        self.proc.stdin.flush()
        return (self.proc.stdout.readline() or "").strip()

    def solved(self):
        return self._send("SOLVED")

    def apply(self, facelets, moves):
        return self._send(f"APPLY {facelets} {moves}".strip())

    def close(self):
        try:
            self._send("QUIT")
        finally:
            self.proc.terminate()


def random_moves(n, rnd):
    out, last = [], None
    for _ in range(n):
        f = rnd.choice([x for x in FACES if x != last])
        last = f
        out.append(f + rnd.choice(MODS))
    return out


def get_human_solutions(states, tag):
    """调用 Node 桥接，返回每个状态的三条人类解法路径（token 列表）"""
    os.makedirs(WORK, exist_ok=True)
    sf = os.path.join(WORK, f"states_{tag}.json")
    hf = os.path.join(WORK, f"human_{tag}.json")
    with open(sf, "w", encoding="utf-8") as f:
        json.dump(states, f, ensure_ascii=False)
    r = subprocess.run([NODE, BRIDGE, sf, hf], capture_output=True, text=True, encoding="utf-8")
    if r.returncode != 0:
        raise RuntimeError("Node 桥接失败：\n" + (r.stdout or "") + (r.stderr or ""))
    rows = json.load(open(hf, encoding="utf-8"))

    paths = []
    for row in rows:
        for key in HUMAN:
            toks = (row.get(key) or "").split()
            paths.append((key, toks))
    return paths


def maximal_fixpoint(macros):
    """
    反复剔除"非极大"片段直到不动点：
    若 g 左右各扩一步后仍是宏且次数不降，则 g 只是更长块的窗口。
    迭代后剩下的才是真正的极大重复块（每段公式只留最长的那条）。
    """
    cur = dict(macros)
    while True:
        drop = set()
        for g, c in cur.items():
            n = len(g)
            for h, hc in cur.items():
                if len(h) == n + 1 and hc >= c and (h[:n] == g or h[1:] == g):
                    drop.add(g)
                    break
        if not drop:
            return cur
        for g in drop:
            cur.pop(g, None)


def dedupe_macros(macros, ratio=0.8):
    """
    去掉"同一公式的错位窗口"：
    若片段 g 是更长片段 kg 的连续子串，且出现次数接近（>= ratio * kg 的次数），
    则 g 视为 kg 的窗口变体，丢弃。
    """
    items = sorted(macros.items(), key=lambda kv: (-len(kv[0]), -kv[1]))
    kept = []
    for g, c in items:
        is_window = False
        for kg, kc in kept:
            if len(g) < len(kg) and c >= ratio * kc:
                n = len(g)
                for i in range(len(kg) - n + 1):
                    if kg[i:i + n] == g:
                        is_window = True
                        break
            if is_window:
                break
        if not is_window:
            kept.append((g, c))
    return kept


def collect_macros(paths, min_len, max_len, min_count):
    counts = Counter()
    for _, toks in paths:
        n_max = min(max_len, len(toks))
        for n in range(min_len, n_max + 1):
            for i in range(len(toks) - n + 1):
                counts[tuple(toks[i:i + n])] += 1
    return {g: c for g, c in counts.items() if c >= min_count}


def greedy_coverage(paths, macro_set):
    """贪心（最长优先、不重叠）统计宏覆盖的步数"""
    covered = 0
    total = 0
    max_len = max((len(g) for g in macro_set), default=0)
    for _, toks in paths:
        total += len(toks)
        i = 0
        while i < len(toks):
            hit = 0
            for n in range(min(max_len, len(toks) - i), 0, -1):
                if tuple(toks[i:i + n]) in macro_set:
                    hit = n
                    break
            if hit:
                covered += hit
                i += hit
            else:
                i += 1
    return covered, total


def main():
    ap = argparse.ArgumentParser(description="渐进式魔方宏提取")
    ap.add_argument("--cases", type=int, default=40)
    ap.add_argument("--lengths", type=int, nargs="+", default=[5, 10, 15, 20, 25])
    ap.add_argument("--min-len", type=int, default=8)
    ap.add_argument("--max-len", type=int, default=14)
    ap.add_argument("--min-count", type=int, default=5)
    ap.add_argument("--top", type=int, default=10)
    ap.add_argument("--seed", type=int, default=-1,
                    help="随机种子；-1 表示每次运行都换一组数据（会打印实际种子，便于复现）")
    ap.add_argument("--out", default=os.path.join(WORK, "macro_dict.json"))
    args = ap.parse_args()

    if args.seed is None or args.seed < 0:
        args.seed = random.randrange(1, 1 << 30)
    print(f"随机种子 seed={args.seed}（想复现这一组数据就加 --seed {args.seed}）")

    rnd = random.Random(args.seed)
    cli = CubeCli()
    solved_f = cli.solved()

    print(f"配置：每档 {args.cases} 个状态｜宏长度 {args.min_len}~{args.max_len}｜"
          f"出现 ≥{args.min_count} 次｜打乱长度 {args.lengths}\n")
    header = f"{'打乱步数':>8} {'样本路径':>8} {'总步数':>8} {'平均步数':>8} {'宏数量':>6} {'覆盖率':>8} {'耗时':>7}"
    print(header)
    print("-" * len(header.encode("gbk", errors="ignore")) if False else "-" * 66)

    summary = []
    last_macros = None
    last_paths = None

    for L in args.lengths:
        t0 = time.time()
        states = []
        for _ in range(args.cases):
            sc = random_moves(L, rnd)
            st = cli.apply(solved_f, " ".join(sc))
            if len(st) == 54:
                states.append(st)

        paths = get_human_solutions(states, f"L{L}")
        macro_map = collect_macros(paths, args.min_len, args.max_len, args.min_count)
        cov, total = greedy_coverage(paths, set(macro_map.keys()))
        avg = total / max(1, len(paths))
        dt = time.time() - t0

        print(f"{L:>8} {len(paths):>8} {total:>8} {avg:>8.1f} {len(macro_map):>6} "
              f"{cov / max(1, total) * 100:>7.1f}% {dt:>6.1f}s")

        summary.append({"scramble_len": L, "paths": len(paths), "steps": total,
                        "avg_steps": avg, "macros": len(macro_map),
                        "coverage": cov / max(1, total)})
        last_macros = macro_map
        last_paths = paths

    cli.close()

    if last_macros:
        maximal = maximal_fixpoint(last_macros)
        print(f"\n=== 最长档（打乱 {args.lengths[-1]} 步）的宏 ===")
        print(f"原始 {len(last_macros)} 个 → 迭代到不动点后 {len(maximal)} 个极大重复块\n")
        ranked = sorted(maximal.items(), key=lambda kc: (-kc[1], -len(kc[0])))
        for rank, (g, c) in enumerate(ranked[:args.top], 1):
            print(f"{rank:2d}. 出现 {c:3d} 次 × {len(g):2d} 步   {' '.join(g)}")

        os.makedirs(os.path.dirname(args.out), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump({
                "config": vars(args),
                "summary": summary,
                "macros": [{"pattern": " ".join(g), "len": len(g), "count": c}
                           for g, c in ranked],
            }, f, ensure_ascii=False, indent=2)
        print(f"\n字典已写入：{args.out}")


if __name__ == "__main__":
    main()
