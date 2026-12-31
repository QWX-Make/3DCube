package cube.core;

/**
 * 魔方状态（面块颜色）的通用接口。与 N 无关的方法都在这里。
 */
public interface CubeState {
    /** 阶数 N（3、4、5…） */
    int order();

    /** 面块数量 = 6 * N * N */
    int faceletCount();

    /** 深拷贝 */
    CubeState copy();

    /** 对这个状态施加一个结构化转动 */
    void apply(Move move);

    /** 是否已还原（每面颜色一致） */
    boolean isSolved();

    /**
     * 面块颜色数组视图（长度 faceletCount）。
     * 颜色值 0..5 为六种颜色；部分约束里 6 表示 UNKNOWN。
     */
    int[] colors();

    /** U R F D L B 顺序、每面行优先的 facelet 字符串（含中心块颜色定名） */
    String toFaceletString();
}
