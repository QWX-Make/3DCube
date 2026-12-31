#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
公式指纹扫描：给每条宏打上"群论指纹"，用于判断"不同写法是否同一逻辑"。

指纹包含三部分：
  1. 置换结构（cycle type）—— 角块/棱块各被怎么循环
  2. 朝向变化（twist / flip 总和）
  3. 阶数（order）—— 重复多少次回到原状

两个公式若"效果相同"，其指纹必然相同（反之不一定）。
配合最长/最短写法，就能把"同一逻辑的不同写法"归成一组。

用法：
    python tools/fingerprint_scan.py
    python tools/fingerprint_scan.py --top 20
"""

import os
import re
import sys
import json
import argparse
import subprocess
from collections import Counter


def shape_of(cycles, order):
    """
    把 CYCLES 输出归一化成"形状"：
      C: 角块各环长度（排序，忽略具体编号）
      E: 棱块各环长度（排序）
      T/F: 朝向
      O: 阶数
    这样 T-perm(2角+2棱) 和另一条 22 步的同型公式会归为一类。
    """
    m = re.match(r"CORNERS (.*?) \| EDGES (.*?) \| TWIST (\d+) \| FLIP (\d+)(?: \| ORDER (-?\d+))?", cycles)
    if not m:
        return cycles, order
    corn, edge, twist, flip = m.group(1), m.group(2), m.group(3), m.group(4)
    java_order = int(m.group(5)) if m.group(5) else order
    if java_order is not None and java_order > 0:
        order = java_order

    def lens(text):
        if "identity" in text:
            return []
        return sorted(len(c.split()) for c in re.findall(r"\(([\d ]+)\)", text))

    cs = "+".join(str(x) for x in lens(corn)) or "id"
    es = "+".join(str(x) for x in lens(edge)) or "id"
    return f"C[{cs}] E[{es}] T{twist} F{flip} O{order}", order

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

PROJECT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLASSES = os.environ.get("CUBE_CLASSES", os.path.join(PROJECT, "target", "classes"))
DEFAULT_DICT = os.path.join(PROJECT, "tools", "_work", "macro_dict.json")
SOLVED = "U" * 9 + "R" * 9 + "F" * 9 + "D" * 9 + "L" * 9 + "B" * 9


class Cli:
    def __init__(self):
        self.p = subprocess.Popen(
            ["java", "-cp", CLASSES, "min2phase.ABPathCli"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", bufsize=1,
        )
        if len(self.send("SOLVED")) != 54:
            raise SystemExit(f"无法启动求解器，请检查 CLASSES={CLASSES}")

    def send(self, line):
        self.p.stdin.write(line + "\n")
        self.p.stdin.flush()
        return (self.p.stdout.readline() or "").strip()

    def close(self):
        try:
            self.send("QUIT")
        finally:
            self.p.terminate()


def order_of(cli, seq, limit=120):
    """阶数直接从 CYCLES 输出里取（Java 内部已算好）"""
    cyc = cli.send("CYCLES " + " ".join(seq))
    for part in cyc.split("|"):
        part = part.strip()
        if part.startswith("ORDER"):
            try:
                return int(part.split()[1])
            except (IndexError, ValueError):
                return None
    return None


def fingerprint(cli, seq):
    cyc = cli.send("CYCLES " + " ".join(seq))
    return cyc, order_of(cli, seq)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dict", default=DEFAULT_DICT)
    ap.add_argument("--top", type=int, default=15)
    args = ap.parse_args()

    if not os.path.exists(args.dict):
        raise SystemExit(f"找不到 {args.dict}，先跑 python tools/macro_scan.py")

    data = json.load(open(args.dict, encoding="utf-8"))
    macros = sorted(data.get("macros", []), key=lambda m: (-m["count"], -m["len"]))
    if not macros:
        raise SystemExit("字典为空")

    cli = Cli()
    rows = []
    try:
        for m in macros[:args.top]:
            seq = m["pattern"].split()
            cyc, order = fingerprint(cli, seq)
            rows.append({"pattern": m["pattern"], "len": len(seq), "count": m["count"],
                         "cycles": cyc, "order": order})
    finally:
        cli.close()

    print(f"{'次数':>5} {'步数':>5} {'阶':>4}   {'形状':<34} 公式")
    print("-" * 118)
    for r in rows:
        r["shape"], _ = shape_of(r["cycles"], r["order"])
        print(f"{r['count']:>5} {r['len']:>5} {str(r['order']):>4}   {r['shape']:<34} {r['pattern']}")

    # 按"形状"聚类：同一形状 = 同一类代数结构（忽略具体块位置）
    groups = Counter(r["shape"] for r in rows)
    print(f"\n按形状聚类：{len(rows)} 条公式 → {len(groups)} 种结构")
    for shape, n in groups.most_common():
        if n > 1:
            members = [r["pattern"] for r in rows if r["shape"] == shape]
            print(f"\n  {n} 条共享 [{shape}]：")
            for mem in members:
                print(f"    - {mem}")


if __name__ == "__main__":
    main()
