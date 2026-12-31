package cube.solver;

import cube.solver.threephase.ConstraintSolver3;
import cube.solver.threephase.CuboltSolver;
import cube.solver.threephase.EnumerationSolver3;
import cube.solver.threephase.Min2PhaseSolver;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * 求解器注册表。界面只通过它找求解器，不 import 任何具体实现。
 * 以后加 4×4 求解器 / 外部文件插件，只要在这里 register 一个 Solver 实现。
 */
public final class SolverRegistry {
    private static final List<Solver> SOLVERS = new CopyOnWriteArrayList<>();

    static {
        register(new Min2PhaseSolver());
        register(new ConstraintSolver3());
        register(new EnumerationSolver3());
        register(new CuboltSolver());
    }

    private SolverRegistry() {
    }

    public static void register(Solver solver) {
        SOLVERS.add(solver);
    }

    public static List<Solver> all() {
        return List.copyOf(SOLVERS);
    }

    public static List<Solver> forOrder(int order) {
        List<Solver> out = new ArrayList<>();
        for (Solver s : SOLVERS) if (s.info().order() == order) out.add(s);
        return out;
    }

    public static Solver byId(String id) {
        for (Solver s : SOLVERS) if (s.info().id().equals(id)) return s;
        throw new IllegalArgumentException("未注册的求解器: " + id);
    }
}
