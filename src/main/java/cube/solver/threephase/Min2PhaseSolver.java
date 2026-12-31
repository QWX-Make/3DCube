package cube.solver.threephase;

import cube.core.Cube3;
import cube.core.Move;
import cube.core.MoveCodec3;
import cube.solver.SolveRequest;
import cube.solver.SolveResult;
import cube.solver.Solver;
import cube.solver.SolverInfo;

import java.util.ArrayList;
import java.util.List;

/**
 * 3×3 的“近优解”求解器 —— 包住原来 min2phase 的 Search。
 * 这是 Solver 接口的第一个实现：CubeApp 不再直接 new Search()。
 */
public final class Min2PhaseSolver implements Solver {
    public static final String ID = "min2phase-3x3";
    private static volatile boolean warmed = false;

    private static synchronized void warmUp() {
        if (!warmed) {
            min2phase.Search.init(); // 全量剪枝表，只建一次
            warmed = true;
        }
    }

    @Override
    public SolverInfo info() {
        return new SolverInfo(ID, "min2phase（近优解）", "Kociemba 两阶段，三阶还原", 3);
    }

    @Override
    public SolveResult solve(SolveRequest request) {
        long t0 = System.currentTimeMillis();
        if (request == null || request.state == null) {
            return SolveResult.fail(ID, "请求为空", 0);
        }
        if (request.target != null) {
            return SolveResult.fail(ID, "min2phase 只支持还原目标（点到点/点到群的约束请用 constraint3）",
                    System.currentTimeMillis() - t0);
        }
        if (!(request.state instanceof Cube3)) {
            return SolveResult.fail(ID, "min2phase 只支持三阶面块状态", System.currentTimeMillis() - t0);
        }
        warmUp();
        String facelets = request.state.toFaceletString();
        int maxDepth = request.maxDepth > 0 ? request.maxDepth : 21;
        String sol;
        try {
            sol = new min2phase.Search().solution(facelets, maxDepth, 100000000L, 10000, 0);
        } catch (Exception ex) {
            return SolveResult.fail(ID, "求解异常: " + ex.getMessage(), System.currentTimeMillis() - t0);
        }
        if (sol == null) return SolveResult.fail(ID, "无结果", System.currentTimeMillis() - t0);
        if (sol.startsWith("Error")) return SolveResult.fail(ID, sol, System.currentTimeMillis() - t0);
        List<Move> moves = new ArrayList<>();
        for (String tok : sol.trim().split("\\s+")) {
            if (tok.isEmpty()) continue;
            Move m = MoveCodec3.INSTANCE.parse(tok);
            if (m == null) return SolveResult.fail(ID, "无法解析解法 token: " + tok, System.currentTimeMillis() - t0);
            moves.add(m);
        }
        return SolveResult.ok(ID, moves, System.currentTimeMillis() - t0);
    }
}
