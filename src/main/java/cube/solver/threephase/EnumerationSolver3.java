package cube.solver.threephase;

import cube.core.Cube3;
import cube.core.Move;
import cube.core.MoveCodec3;
import cube.solver.SolveRequest;
import cube.solver.SolveResult;
import cube.solver.Solver;
import cube.solver.SolverInfo;
import min2phase.ABPathSolver;
import min2phase.CubieCube;
import min2phase.Util;

import java.util.ArrayList;
import java.util.List;

/**
 * “自由块少”的强约束分支：枚举合法补全（限 cap），每个补全用 min2phase 做一次
 * 点对点 A→B_i；**只试前 MAX_TRIES 个补全，取其中最短**（速度优先，允许比最短解多 1~3 步）。
 *
 * 速度参数：每补全的 min2phase 用 probeMin=0（找到首解即停）；
 * 自由块 ≤7 时最多尝试前 MAX_TRIES 个补全（取其中最短）；
 * 自由块 8~10 时：枚举到 cap=20000 就停（capped=true），把这份候选池打乱后
 * 抽样 SAMPLE_TRIES=1000 个做点对点，取最短（兜底用，只在前面的高质量求解器失败后）。
 */
public final class EnumerationSolver3 implements Solver {
    public static final String ID = "enum-3x3";
    public static final int DEFAULT_CAP = 20000;
    public static final long DEFAULT_BUDGET_MS = 8_000L;
    /** 每次求解最多尝试多少个补全（随机抽样，不再遍历全部） */
    public static final int MAX_TRIES = 50;
    /** 自由块 8~10 时：候选池（枚举到 cap）随机抽样这么多个补全来试 */
    public static final int SAMPLE_TRIES = 1000;
    /** 自由块超过这个数就不尝试枚举（否则只是白跑一大段 DFS） */
    public static final int MAX_FREE_BLOCKS = 10;
    /** 自由块 ≤此值才把枚举放在最前面（质量优先）；8~10 只在其它求解器失败后兜底 */
    public static final int ENUM_FIRST_MAX_FREE = 7;

    @Override
    public SolverInfo info() {
        return new SolverInfo(ID, "补全枚举（强约束）",
                "自由块少时：枚举补全 → 每个用 min2phase 求 A→B_i（近优）", 3);
    }

    public static long budgetMs() {
        String p = System.getProperty("enum.timeoutMs");
        if (p != null) try { return Long.parseLong(p.trim()); } catch (Exception ignored) {}
        return DEFAULT_BUDGET_MS;
    }

    /** 数一数还有多少个角/棱块是“全灰 = 自由”的 */
    public static int freeBlockCount(int[] tgt) {
        int n = 0;
        for (int c = 0; c < 8; c++) {
            boolean free = true;
            for (int k = 0; k < 3; k++) if (tgt[Util.cornerFacelet[c][k]] != PartialStateTarget3.UNKNOWN) free = false;
            if (free) n++;
        }
        for (int e = 0; e < 12; e++) {
            boolean free = true;
            for (int k = 0; k < 2; k++) if (tgt[Util.edgeFacelet[e][k]] != PartialStateTarget3.UNKNOWN) free = false;
            if (free) n++;
        }
        return n;
    }

    @Override
    public SolveResult solve(SolveRequest request) {
        long t0 = System.currentTimeMillis();
        if (request == null || !(request.state instanceof Cube3)) {
            return SolveResult.fail(ID, "只支持三阶状态", System.currentTimeMillis() - t0);
        }
        if (!(request.target instanceof PartialStateTarget3)) {
            return SolveResult.fail(ID, "只支持三阶部分约束目标", System.currentTimeMillis() - t0);
        }
        PartialStateTarget3 target = (PartialStateTarget3) request.target;
        int[] tgt = target.colors();
        if (target.isFull()) {
            return new ConstraintSolver3().solve(request);
        }
        int freeBlocks = freeBlockCount(tgt);
        if (freeBlocks > MAX_FREE_BLOCKS) {
            return SolveResult.fail(ID, "自由块太多（" + freeBlocks + " > " + MAX_FREE_BLOCKS
                    + "），跳过枚举分支", System.currentTimeMillis() - t0);
        }
        try {
            PartialCompletionEnum3.Result er = PartialCompletionEnum3.enumerate(tgt, DEFAULT_CAP);
            if (er.list.isEmpty()) {
                return SolveResult.fail(ID, "B 约束没有合法补全", System.currentTimeMillis() - t0);
            }
            // 自由块 8~10（capped：只枚举到 cap，还有更多补全）→ 把候选池打乱后抽样
            if (er.capped) {
                java.util.Collections.shuffle(er.list, new java.util.Random(0x5EED + 131L * freeBlocks));
            }
            String af = ((Cube3) request.state).toFaceletString();
            int maxDepth = request.maxDepth > 0 ? request.maxDepth : 21;
            long budget = budgetMs();
            if (target.isSatisfiedBy(request.state)) return SolveResult.ok(ID, List.of(), 0L);
            int tryCap = freeBlocks <= ENUM_FIRST_MAX_FREE ? MAX_TRIES : SAMPLE_TRIES;
            int maxTries = Math.min(er.list.size(), tryCap);
            int tried = 0;
            SolveResult best = null;
            int bestLen = Integer.MAX_VALUE;
            for (int ci = 0; ci < maxTries; ci++) {
                if (System.currentTimeMillis() - t0 > budget) break;
                tried++;
                CubieCube cc = er.list.get(ci);
                String bf;
                try { bf = Util.toFaceCube(cc); } catch (Exception ex) { continue; }
                String sol;
                try {
                    // probeMin=0：找到第一个解就停，不再探索更短解
                    sol = ABPathSolver.solve(af, bf, maxDepth, 100000000L, 0, 0);
                } catch (Exception ex) { continue; }
                if (sol == null || sol.startsWith("Error")) continue;
                List<Move> moves = new ArrayList<>();
                boolean ok = true;
                for (String tok : sol.trim().split("\\s+")) {
                    if (tok.isEmpty()) continue;
                    Move mv = MoveCodec3.INSTANCE.parse(tok);
                    if (mv == null) { ok = false; break; }
                    moves.add(mv);
                }
                if (!ok) continue;
                if (!moves.isEmpty()) {
                    Cube3 chk = (Cube3) request.state.copy();
                    for (Move m : moves) chk.apply(m);
                    if (!target.isSatisfiedBy(chk)) continue;
                }
                if (moves.size() < bestLen) {
                    bestLen = moves.size();
                    best = SolveResult.ok(ID, moves, System.currentTimeMillis() - t0);
                }
            }
            if (best != null) return best;
            return SolveResult.fail(ID, "尝试了 " + tried + "/" + er.list.size() + " 个补全，预算内没有解",
                    System.currentTimeMillis() - t0);
        } catch (IllegalArgumentException ex) {
            return SolveResult.fail(ID, ex.getMessage(), System.currentTimeMillis() - t0);
        } catch (Exception ex) {
            return SolveResult.fail(ID, "枚举异常: " + ex, System.currentTimeMillis() - t0);
        }
    }
}
