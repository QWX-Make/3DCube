package cube.core;

/**
 * 一次“按层转动”的结构化描述（与具体阶数无关）。
 *
 * @param axis        0=x, 1=y, 2=z
 * @param layerMask   位掩码：bit i 表示第 i 层（按坐标从小到大编号；3 阶: 0=-1, 1=0, 2=+1；
 *                    4 阶将是 0=-3,1=-1,2=+1,3=+3）
 * @param quarterTurns 绕 +axis 的右手旋转的 90° 次数，**保留符号**（如 -1 = 逆 90°）。
 *                    不要 floorMod 成 0..3：状态结果等价，但动画 From 0 到 270° 会反着转 3/4 圈。
 */
public record Move(int axis, int layerMask, int quarterTurns) {
    public Move {
        if (axis < 0 || axis > 2) throw new IllegalArgumentException("axis=" + axis);
        // 保留符号：动画的 Rotate 角度要按原方向（-90 就是 -90，不能变成 270）
    }

    public boolean includesLayer(int layerIndex) {
        return layerIndex >= 0 && layerIndex < 31 && (layerMask & (1 << layerIndex)) != 0;
    }

    /** 一步 90° 的单位方向（用于乘 -1 取逆） */
    public Move withTurns(int turns) {
        return new Move(axis, layerMask, turns);
    }
}
