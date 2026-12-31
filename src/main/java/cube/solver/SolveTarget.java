package cube.solver;

import cube.core.CubeState;

/**
 * 求解目标：可以是“还原”（用 SolvedTarget），也可以是部分确定的“点到群”约束。
 */
public interface SolveTarget {
    boolean isSatisfiedBy(CubeState state);

    String describe();
}
