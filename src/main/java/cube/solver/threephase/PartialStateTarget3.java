package cube.solver.threephase;

import cube.core.CubeState;
import cube.solver.SolveTarget;

/**
 * 三阶的“部分确定 B”约束：54 格颜色里，6 = UNKNOWN（灰格），其它 0..5 为必须匹配的颜色。
 */
public final class PartialStateTarget3 implements SolveTarget {
    public static final int UNKNOWN = 6;
    private final int[] colors;

    public PartialStateTarget3(int[] colors) {
        if (colors == null || colors.length != 54) {
            throw new IllegalArgumentException("B 约束必须是 54 个颜色");
        }
        this.colors = colors.clone();
    }

    public int[] colors() {
        return colors.clone();
    }

    public boolean isFull() {
        for (int c : colors) if (c == UNKNOWN) return false;
        return true;
    }

    /** 已确定的格数 */
    public int knownCount() {
        int n = 0;
        for (int c : colors) if (c != UNKNOWN) n++;
        return n;
    }

    @Override
    public boolean isSatisfiedBy(CubeState state) {
        int[] c = state.colors();
        if (c.length != 54) return false;
        for (int i = 0; i < 54; i++) {
            if (colors[i] != UNKNOWN && colors[i] != c[i]) return false;
        }
        return true;
    }

    @Override
    public String describe() {
        return "部分确定 B（已确定 " + knownCount() + "/54 格）";
    }
}
