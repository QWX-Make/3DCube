package cube.solver;

import cube.core.CubeState;

/** 一次求解请求：起点状态 + 目标（null 表示还原到六面同色）+ 限制。 */
public final class SolveRequest {
    public final CubeState state;
    public final SolveTarget target;   // null = 还原
    public final int maxDepth;         // 最多步数（<=0 用求解器默认）

    public SolveRequest(CubeState state, SolveTarget target, int maxDepth) {
        this.state = state;
        this.target = target;
        this.maxDepth = maxDepth;
    }

    public SolveRequest(CubeState state, int maxDepth) {
        this(state, null, maxDepth);
    }

    public boolean isSolvedTarget() {
        return target == null;
    }
}
