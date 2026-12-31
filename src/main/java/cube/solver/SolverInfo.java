package cube.solver;

/** 求解器元数据（界面显示 + 支持阶数过滤用）。 */
public record SolverInfo(String id, String displayName, String description, int order) {
}
