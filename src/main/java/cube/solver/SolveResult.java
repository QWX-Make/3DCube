package cube.solver;

import cube.core.Move;

import java.util.List;

/** 求解结果。成功时 moves 是从 state 出发的转动序列。 */
public final class SolveResult {
    public final boolean success;
    public final String solverId;
    public final List<Move> moves;
    public final long timeMs;
    public final String message;

    private SolveResult(boolean success, String solverId, List<Move> moves, long timeMs, String message) {
        this.success = success;
        this.solverId = solverId;
        this.moves = moves == null ? List.of() : moves;
        this.timeMs = timeMs;
        this.message = message == null ? "" : message;
    }

    public static SolveResult ok(String solverId, List<Move> moves, long timeMs) {
        return new SolveResult(true, solverId, moves, timeMs, "");
    }

    public static SolveResult fail(String solverId, String message, long timeMs) {
        return new SolveResult(false, solverId, List.of(), timeMs, message);
    }
}
