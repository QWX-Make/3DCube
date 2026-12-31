#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
随机长路径 vs 最优短路径 —— 冗余片段（宏）挖掘 + 公式重写字典

两段式设计：

【A】按需求做 difflib 序列比对
    生成 N 组 (A, Random_Path, B, Optimal_Path)，用 SequenceMatcher 找出
    Random_Path 中相对 Optimal_Path 被 delete / replace 的片段，统计频次 Top10。

【B】更进一步：真正可用于"公式重写"的字典
    difflib 只能对齐字面 token，长片段极难命中。于是改用"等价性验证"：
      对随机路径里出现的每个 n 元片段 P（n=2..6），
        1) 把 P 作用于已还原状态，得到状态 S；
        2) 询问求解器 S→已还原 的最短序列 Q；
        3) 若 |Q| < |P|，则 P 可重写为 Q（节省 |P|-|Q| 步）；
      再统计 P 在全部随机路径中的出现频次，按「频次 × 节省步数」排序。
    这样得到的 Top10 才是真正可以写进重写字典的条目。

依赖：Java 侧已编译 min2phase（含 ABPathCli），用环境变量 CUBE_CLASSES 指定 class 目录。
"""

import os
import sys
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
JAVA = "java"
CLASSES = os.environ.get(
    "CUBE_CLASSES",
    r"C:\Users\DELL\IdeaProjects\reconstruct\target\classes",
)
MAIN_CLASS = "min2phase.ABPathCli"

CASES = 100
A_SCRAMBLE_LEN = (20, 25)
RANDOM_PATH_LEN = (30, 40)
NGRAM_RANGE = range(2, 7)      # 重写候选的片段长度 2..6

FACES = ["U", "R", "F", "D", "L", "B"]
MODS = ["", "'", "2"]
SOLVED = "U" * 9 + "R" * 9 + "F" * 9 + "D" * 9 + "L" * 9 + "B" * 9


# ---------------------------------------------------------------- Java 行协议
class CubeCli:
    def __init__(self, java=JAVA, classes=CLASSES, main=MAIN_CLASS):
        self.proc = subprocess.Popen(
            [java, "-cp", classes, main],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", bufsize=1,
        )
        if len(self._send("SOLVED")) != 54:
            raise RuntimeError(
                f"无法启动求解器。请先编译 Java 侧（mvn -q compile 或 IDEA Build），"
                f"并确认 CLASSES 里有 min2phase/ABPathCli.class。当前 CLASSES={classes}"
            )

    def _send(self, line):
        self.proc.stdin.write(line + "\n")
        self.proc.stdin.flush()
        out = self.proc.stdout.readline()
        return out.strip() if out else ""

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
def random_moves(n, human_noise=0.15):
    """
    生成 n 步随机转动。
    human_noise：以一定概率紧接着转同一个面（真人手滑），
    这样才会出现 R R' / R R 这类可被抵消的冗余。
    """
    out, last = [], None
    for _ in range(n):
        if last and random.random() < human_noise:
            f = last                      # 同面连转 → 制造冗余
        else:
            f = random.choice([x for x in FACES if x != last])
        last = f
        out.append(f + random.choice(MODS))
    return out


def reduce_moves(tokens):
    """约简：同面相邻合并/抵消（R R' → 空，R R → R2，R2 R → R'…）"""
    power = {"": 1, "2": 2, "'": 3}
    out = []
    for tok in tokens:
        face, mod = tok[0], tok[1:]
        p = power.get(mod, 1)
        if out and out[-1][0] == face:
            pf, pp = out.pop()
            total = (pp + p) % 4
            if total == 1:
                out.append((face, 1))
            elif total == 2:
                out.append((face, 2))
            elif total == 3:
                out.append((face, 3))
        else:
            out.append((face, p))
    rev = {1: "", 2: "2", 3: "'"}
    return [f + rev[p] for f, p in out]


def ngrams(tokens, n):
    return [tuple(tokens[i:i + n]) for i in range(len(tokens) - n + 1)]


# ---------------------------------------------------------------- 主流程
def main():
    random.seed(20261203)
    cli = CubeCli()
    solved_f = cli.solved()
    pairs = []

    try:
        for i in range(CASES):
            a_scramble = random_moves(random.randint(*A_SCRAMBLE_LEN))
            A = cli.apply(solved_f, " ".join(a_scramble))

            random_path = random_moves(random.randint(*RANDOM_PATH_LEN))
            B = cli.apply(A, " ".join(random_path))

            sol = cli.solve(A, B)
            if not sol or sol.startswith("Error"):
                print(f"[{i:03d}] 求解失败 {sol!r}", file=sys.stderr)
                continue
            pairs.append({
                "a_scramble": a_scramble,
                "random_path": random_path,
                "optimal_path": sol.split(),
            })
            if (i + 1) % 20 == 0:
                print(f"  已生成 {i + 1}/{CASES}", file=sys.stderr)
    finally:
        cli.close()

    print(f"\n=== 数据生成：成功 {len(pairs)}/{CASES} 组 ===\n")
    if not pairs:
        return

    avg_rand = sum(len(p["random_path"]) for p in pairs) / len(pairs)
    avg_opt = sum(len(p["optimal_path"]) for p in pairs) / len(pairs)
    print(f"随机长路径平均 {avg_rand:.1f} 步 → 最优路径平均 {avg_opt:.1f} 步，"
          f"压缩率 {(1 - avg_opt / avg_rand) * 100:.1f}%")

    # ---------------- A. difflib 比对（按原始需求） ----------------
    segments = []
    for p in pairs:
        sm = difflib.SequenceMatcher(a=p["random_path"], b=p["optimal_path"], autojunk=False)
        for tag, i1, i2, j1, j2 in sm.get_opcodes():
            if tag in ("delete", "replace") and i2 > i1:
                segments.append(tuple(p["random_path"][i1:i2]))

    print(f"\ndifflib：冗余片段 {len(segments)} 个，平均每对 {len(segments)/len(pairs):.1f} 个")
    multi = [s for s in segments if len(s) >= 2]
    print(f"        其中长度 ≥2 的片段 {len(multi)} 个"
          f"（{len(multi)/max(1,len(segments))*100:.0f}%），其余都是单个转动")

    print("\n" + "=" * 72)
    print("【A】Top 10 冗余片段（difflib，长度 ≥2）")
    print("=" * 72)
    whole = Counter(" ".join(s) for s in multi)
    if not whole:
        print("（没有长度 ≥2 的冗余片段：随机路径与最优路径没有字面对齐的长片段）")
    for rank, (pat, cnt) in enumerate(whole.most_common(10), 1):
        print(f"{rank:2d}. 频次 {cnt:3d}   {pat}")

    # ---------------- B. 公式重写字典（等价性验证） ----------------
    print("\n" + "=" * 72)
    print("【B】Top 10 公式重写候选（频次 × 可省步数）")
    print("=" * 72)

    # 统计所有随机路径里 2..6 元片段的出现次数
    counts = Counter()
    for p in pairs:
        for n in NGRAM_RANGE:
            for g in ngrams(p["random_path"], n):
                counts[g] += 1

    # 只保留高频片段，逐个向求解器求证是否有更短的等价写法
    cli = CubeCli()
    solved_f = cli.solved()
    try:
        candidates = []
        for gram, cnt in counts.most_common(200):
            if cnt < 2:
                break
            pattern = " ".join(gram)
            effect = cli.apply(solved_f, pattern)          # P 作用在已还原状态上
            if len(effect) != 54:
                continue
            replacement = cli.solve(effect, solved_f)      # 该效果的最短写法
            if not replacement or replacement.startswith("Error"):
                continue
            rep = replacement.split()
            saved = len(gram) - len(rep)
            if saved <= 0:
                continue
            candidates.append({
                "pattern": pattern,
                "replacement": " ".join(rep) if rep else "（恒等）",
                "len": len(gram),
                "new_len": len(rep),
                "saved": saved,
                "count": cnt,
                "score": cnt * saved,
            })
    finally:
        cli.close()

    candidates.sort(key=lambda x: (-x["score"], -x["saved"]))
    if not candidates:
        print("（没有发现可压缩片段）")
    for rank, c in enumerate(candidates[:10], 1):
        print(f"{rank:2d}. {c['pattern']}")
        print(f"    → 可重写为：{c['replacement']}")
        print(f"    {c['len']} 步 → {c['new_len']} 步（省 {c['saved']}），"
              f"出现 {c['count']} 次，得分 {c['score']}")

    # ---------------- C. 同面抵消统计 ----------------
    waste = sum(len(p["random_path"]) - len(reduce_moves(p["random_path"])) for p in pairs)
    total = sum(len(p["random_path"]) for p in pairs)
    print(f"\n随机路径中可被同面抵消直接消掉的步数：{waste}/{total}（{waste/total*100:.1f}%）")


if __name__ == "__main__":
    main()
