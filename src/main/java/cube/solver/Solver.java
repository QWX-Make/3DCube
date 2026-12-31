package cube.solver;

/** 求解器统一接口：核心只依赖这个接口，具体求解器是可插拔实现。 */
public interface Solver {
    SolverInfo info();

    SolveResult solve(SolveRequest request);
}
