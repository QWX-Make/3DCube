#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
用「人类解法长路径」挖公式重写字典

样本来源：
  · 层先法 / CFOP / 桥式  —— 复用网页端 cube-web/vendor 里的三个求解器（经 Node 桥接）
  · 最优路径              —— Java 侧 min2phase（ABPathCli 的 SOLVE）

流程：
  1. 随机打乱生成 N 个状态；
  2. Node 调用三个求解器，得到人类风格长路径（人类路径里会反复出现固定手法）；
  3. Java 求出每个状态的最优路径；
  4. difflib 比对「人类路径 vs 最优路径」，抽出冗余片段（按原始需求）；
  5. 对人类路径做 2~8 元 n-gram 统计，逐个用求解器验证是否有更短等价写法，
     按「出现次数 × 可省步数」排序，输出 Top10 重写字典。

前置条件：
  · Java 侧已编译（target/classes 里有 min2phase/ABPathCli.class）
  · node 可用（或设置环境变量 NODE_BIN）
  · cube-web/vendor/ 下有 lbl.js / cfop.js / roux.js
"""

import os
import sys
import json
import random
import difflib
import subprocess
from collections import Counter

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

# ---------------------------------------------------------------- 配置
PROJECT = r"C:\Users\DELL\IdeaProjects\reconstruct"
CLASSES = os.environ.get("CUBE_CLASSES", os.path.join(PROJECT, "target", "classes"))
NODE = os.environ.get("NODE_BIN", "node")
BRIDGE = os.path.join(PROJECT, "tools", "human_solutions.mjs")
WORK = os.path.join(PROJECT, "tools", "_work")

CASES = 40                     # 状态数（每个状态 3 条人类路径）
SCRAMBLE_LEN = (20, 25)
NGRAM_RANGE = range(2, 9)      # 2~8 元片段
VERIFY_LIMIT = 150             # 最多验证多少个候选片段（控制耗时）

FACES = ["U", "R", "F", "D", "L", "B"]
MODS = ["", "'", "2"]
SOLVED = "U" * 9 + "R" * 9 + "F" * 9 + "D" * 9 + "L" * 9 + "B" * 9
HUMAN = [("lbl", "层先法"), ("cfop", "CFOP"), ("roux", "桥式")]


# ---------------------------------------------------------------- Java 行协议
class CubeCli:
    def __init__(self):
        self.proc = subprocess.Popen(
            ["java", "-cp", CLASSES, "min2phase.ABPathCli"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", bufsize=1,
        )
        if len(self._send("SOLVED")) != 54:
            raise RuntimeError(f"无法启动求解器，请检查 CLASSES={CLASSES}")

    def _send(self, line):
        self.proc.stdin.write(line + "\n")
        self.proc.stdin.flush()
        return (self.proc.stdout.readline() or "").strip()

    def solved(self):
        return self._send("SOLVED")

    def apply(self, facelets, moves):
        return self._send(f"APPLY {facelets} {moves}".strip())

    def solve(self, a, b):
        return self._send(f"SOLVE {a} {b}")

    def close(self):
        try:
            self._send("QUIT")
        finally:
            self.proc.terminate()


# ---------------------------------------------------------------- 工具
def random_moves(n):
    out, last = [], None
    for _ in range(n):
        f = random.choice([x for x in FACES if x != last])
        last = f
        out.append(f + random.choice(MODS))
    return out


def ngrams(tokens, n):
    return [tuple(tokens[i:i + n]) for i in range(len(tokens) - n + 1)]


def hd_show(pat, width=60):
    return pat if len(pat) <= width else pat[:width] + "…"


# ---------------------------------------------------------------- 主流程
def main():
    random.seed(20261204)
    os.makedirs(WORK, exist_ok=True)
    cli = CubeCli()
    solved_f = cli.solved()

    # 1) 生成状态
    states, scrambles = [], []
    for _ in range(CASES):
        sc = random_moves(random.randint(*SCRAMBLE_LEN))
        st = cli.apply(solved_f, " ".join(sc))
        if len(st) != 54:
            continue
        scrambles.append(" ".join(sc))
        states.append(st)
    print(f"已生成状态 {len(states)} 个", file=sys.stderr)

    # 2) Node 求三种人类解法
    states_file = os.path.join(WORK, "states.json")
    human_file = os.path.join(WORK, "human.json")
    with open(states_file, "w", encoding="utf-8") as f:
        json.dump(states, f, ensure_ascii=False)
    print("调用 Node 求解层先/CFOP/桥式 …", file=sys.stderr)
    r = subprocess.run([NODE, BRIDGE, states_file, human_file],
                       capture_output=True, text=True, encoding="utf-8")
    if r.returncode != 0:
        print(r.stdout, r.stderr, file=sys.stderr)
        raise RuntimeError("Node 桥接失败")
    human = json.load(open(human_file, encoding="utf-8"))

    # 3) Java 求最优路径
    print("调用 Java 求最优路径 …", file=sys.stderr)
    best = []
    for st in states:
        sol = cli.solve(st, solved_f)
        best.append(sol.split() if sol and not sol.startswith("Error") else [])

    # 收集所有人类路径
    human_paths = []          # [(kind_label, tokens)]
    for row, opt in zip(human, best):
        for key, label in HUMAN:
            text = row.get(key) or ""
            toks = text.split()
            if toks:
                human_paths.append((label, toks))

    avg_opt = sum(len(b) for b in best) / max(1, len(best))
    by_kind = {}
    for label, toks in human_paths:
        by_kind.setdefault(label, []).append(len(toks))
    print(f"\n=== 样本 ===")
    print(f"状态数 {len(states)}，最优路径平均 {avg_opt:.1f} 步")
    for label, lens in by_kind.items():
        print(f"  {label:<6} 路径 {len(lens):3d} 条，平均 {sum(lens)/len(lens):6.1f} 步")

    # 4) difflib：人类路径 vs 最优路径
    segments = []
    for row, opt in zip(human, best):
        if not opt:
            continue
        for key, label in HUMAN:
            toks = (row.get(key) or "").split()
            if not toks:
                continue
            sm = difflib.SequenceMatcher(a=toks, b=opt, autojunk=False)
            for tag, i1, i2, j1, j2 in sm.get_opcodes():
                if tag in ("delete", "replace") and i2 > i1:
                    segments.append((label, tuple(toks[i1:i2])))

    print(f"\n=== difflib 比对（人类路径 vs 最优路径）===")
    print(f"冗余片段 {len(segments)} 个（长度≥2 的 {sum(1 for _, s in segments if len(s) >= 2)} 个）")
    seg_counter = Counter(" ".join(s) for _, s in segments if len(s) >= 2)
    for rank, (pat, cnt) in enumerate(seg_counter.most_common(10), 1):
        print(f"{rank:2d}. 频次 {cnt:3d}   {hd_show(pat)}")

    # 5) n-gram 挖掘 + 等价性验证
    counts = Counter()
    for _, toks in human_paths:
        for n in NGRAM_RANGE:
            for g in ngrams(toks, n):
                counts[g] += 1

    print(f"\n共统计到 {len(counts)} 个不同片段（2~8 元），开始用求解器验证等价性 …", file=sys.stderr)

    candidates = []
    for gram, cnt in counts.most_common(VERIFY_LIMIT):
        if cnt < 2:
            break
        pattern = " ".join(gram)
        effect = cli.apply(solved_f, pattern)
        if len(effect) != 54:
            continue
        repl = cli.solve(effect, solved_f)
        if not repl or repl.startswith("Error"):
            continue
        rep = repl.split()
        saved = len(gram) - len(rep)
        if saved <= 0:
            continue
        candidates.append({
            "pattern": pattern,
            "replacement": " ".join(rep) if rep else "（恒等）",
            "len": len(gram), "new_len": len(rep), "saved": saved,
            "count": cnt, "score": cnt * saved,
        })

    cli.close()
    candidates.sort(key=lambda x: (-x["score"], -x["saved"], -x["count"]))

    # ---- 高频宏（人类解法里反复出现的公式块）----
    macros = []
    for gram, cnt in counts.items():
        if cnt >= 3 and 3 <= len(gram) <= 8:
            macros.append((cnt, len(gram), " ".join(gram)))
    macros.sort(key=lambda x: (-(x[0] * x[1]), -x[0]))

    print(f"\n=== 高频宏 Top 10（出现 ≥3 次、长度 3~8，按 次数×长度 排序）===")
    if not macros:
        print("（没有达到门槛的宏：样本还太少）")
    for rank, (cnt, ln, pat) in enumerate(macros[:10], 1):
        print(f"{rank:2d}. 出现 {cnt:3d} 次 × {ln} 步 = 权重 {cnt*ln:4d}   {pat}")

    # 宏覆盖度：按路径贪心匹配（不重叠），统计被宏覆盖的步数
    macro_set = {pat: ln for cnt, ln, pat in macros}
    covered = 0
    for _, toks in human_paths:
        i = 0
        while i < len(toks):
            hit = 0
            for ln in range(min(8, len(toks) - i), 2, -1):
                if " ".join(toks[i:i + ln]) in macro_set:
                    hit = ln
                    break
            if hit:
                covered += hit
                i += hit
            else:
                i += 1
    total_steps = sum(len(t) for _, t in human_paths)
    print(f"\n宏覆盖度：{covered}/{total_steps} 步（{covered / max(1, total_steps) * 100:.1f}%）")

    print(f"\n=== 公式重写字典 Top 10（频次 × 可省步数）===")
    if not candidates:
        print("（没有候选：可能样本还太小，或片段全部已是最短写法）")
    for rank, c in enumerate(candidates[:10], 1):
        print(f"{rank:2d}. {c['pattern']}")
        print(f"    → {c['replacement']}")
        print(f"    {c['len']} 步 → {c['new_len']} 步（省 {c['saved']}）｜"
              f"出现 {c['count']} 次｜得分 {c['score']}")

    # 输出可直接落盘的字典
    dict_file = os.path.join(WORK, "rewrite_dict.json")
    with open(dict_file, "w", encoding="utf-8") as f:
        json.dump([{"pattern": c["pattern"], "replacement": c["replacement"],
                    "saved": c["saved"], "count": c["count"], "score": c["score"]}
                   for c in candidates[:50]], f, ensure_ascii=False, indent=2)
    print(f"\n完整候选已写入：{dict_file}")


if __name__ == "__main__":
    main()
