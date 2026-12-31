package cube.core;

/**
 * 三阶魔方的“贴纸状态”：54 个面块颜色（U R F D L B 顺序，每面 3×3 行优先）。
 *
 * 这里只放纯逻辑（无 JavaFX 依赖）：坐标 ↔ 面块索引、按层转动、有无还原判定。
 * 原来这些代码都在 CubeApp 的 applyMoveToState / indexToPosDir / faceletIndex / rot90 里。
 */
public final class Cube3 implements CubeState {
    public static final int N = 3;
    public static final int FACELETS = 54;
    public static final int UNKNOWN = 6;

    private final int[] colors = new int[FACELETS];

    public Cube3() {
        setSolved();
    }

    private Cube3(int[] src) {
        System.arraycopy(src, 0, colors, 0, FACELETS);
    }

    /** 还原态的 54 色（U=0 白, R=3 橙, F=4 蓝, D=1 黄, L=2 红, B=5 绿） */
    public static int[] solvedColors() {
        int[] faceInit = {0, 3, 4, 1, 2, 5};
        int[] c = new int[FACELETS];
        for (int f = 0; f < 6; f++) {
            for (int i = 0; i < 9; i++) c[f * 9 + i] = faceInit[f];
        }
        return c;
    }

    public void setSolved() {
        System.arraycopy(solvedColors(), 0, colors, 0, FACELETS);
    }

    public Cube3 setColors(int[] src) {
        if (src.length != FACELETS) throw new IllegalArgumentException("need 54 colors");
        System.arraycopy(src, 0, colors, 0, FACELETS);
        return this;
    }

    @Override public int order() { return N; }
    @Override public int faceletCount() { return FACELETS; }
    @Override public CubeState copy() { return new Cube3(colors); }
    @Override public int[] colors() { return colors; }

    @Override
    public boolean isSolved() {
        for (int f = 0; f < 6; f++) {
            int c0 = colors[f * 9 + 4];
            for (int i = 0; i < 9; i++) {
                if (colors[f * 9 + i] != c0) return false;
            }
        }
        return true;
    }

    /** 面块颜色 → URFDLB 字符串；中心块找不到对应字母时用 '?'。 */
    @Override
    public String toFaceletString() {
        char[] c2f = new char[6];
        c2f[colors[4]] = 'U';
        c2f[colors[13]] = 'R';
        c2f[colors[22]] = 'F';
        c2f[colors[31]] = 'D';
        c2f[colors[40]] = 'L';
        c2f[colors[49]] = 'B';
        StringBuilder sb = new StringBuilder(FACELETS);
        for (int i = 0; i < FACELETS; i++) {
            int c = colors[i];
            sb.append(c >= 0 && c < 6 && c2f[c] != 0 ? c2f[c] : '?');
        }
        return sb.toString();
    }

    /** 把 URFDLB 字符串解析回颜色编号（U=白0, R=橙3, F=蓝4, D=黄1, L=红2, B=绿5，与 solvedColors 一致）。 */
    public static int[] colorsFromFaceletString(String s) {
        if (s == null || s.trim().length() != 54) throw new IllegalArgumentException("need 54 facelets");
        s = s.trim();
        String order = "URFDLB";
        int[] faceInit = {0, 3, 4, 1, 2, 5};
        int[] letterToId = new int[26];
        for (int f = 0; f < 6; f++) letterToId[order.charAt(f) - 'A'] = faceInit[f];
        int[] c = new int[54];
        for (int i = 0; i < 54; i++) c[i] = letterToId[s.charAt(i) - 'A'];
        return c;
    }

    // ---------------------------------------------------------------- 转动

    @Override
    public void apply(Move move) {
        int q = move.quarterTurns();
        if (q == 0) return;
        int angle = q * 90;
        int[] old = colors.clone();
        for (int idx = 0; idx < FACELETS; idx++) {
            int[] pd = indexToPosDir(idx);
            int x = pd[0], y = pd[1], z = pd[2];
            int layerIndex = layerIndexOf(move.axis(), x, y, z);
            if (!move.includesLayer(layerIndex)) continue;
            int[] np = rotateVec(move.axis(), angle, x, y, z);
            int[] nd = rotateVec(move.axis(), angle, pd[3], pd[4], pd[5]);
            int ni = faceletIndex(nd[0], nd[1], nd[2], np[0], np[1], np[2]);
            colors[ni] = old[idx];
        }
    }

    /** 3 阶坐标 (-1..1) → 层号 0..2（0 对应坐标 -1） */
    public static int layerIndexOf(int axis, int x, int y, int z) {
        int coord = (axis == 0) ? x : (axis == 1) ? y : z;
        return coord + 1;
    }

    /** 层号 0..2 → 该轴坐标 -1..1 */
    public static int coordOfLayer(int layerIndex) {
        return layerIndex - 1;
    }

    /** 90° 右手螺旋旋转（绕 +X/+Y/+Z 轴） */
    public static int[] rot90(int axis, int x, int y, int z) {
        if (axis == 0) return new int[]{x, -z, y};
        if (axis == 1) return new int[]{z, y, -x};
        return new int[]{-y, x, z};
    }

    /** 把向量绕轴旋转 angleDeg 度（90 的整数倍） */
    public static int[] rotateVec(int axis, int angleDeg, int x, int y, int z) {
        int t = Math.floorMod(angleDeg, 360) / 90;
        int nx = x, ny = y, nz = z;
        for (int i = 0; i < t; i++) {
            int[] r = rot90(axis, nx, ny, nz);
            nx = r[0]; ny = r[1]; nz = r[2];
        }
        return new int[]{nx, ny, nz};
    }

    /** 面块索引 → {x, y, z, dirX, dirY, dirZ}（3 阶，坐标 -1..1） */
    public static int[] indexToPosDir(int idx) {
        int face = idx / 9, i = idx % 9;
        int row = i / 3, col = i % 3;
        int a = row - 1, b = col - 1;
        switch (face) {
            case 0: return new int[]{b, -1, -a, 0, -1, 0};  // U
            case 1: return new int[]{1, a, b, 1, 0, 0};     // R
            case 2: return new int[]{b, a, -1, 0, 0, -1};   // F
            case 3: return new int[]{b, 1, a, 0, 1, 0};     // D
            case 4: return new int[]{-1, a, -b, -1, 0, 0};  // L
            default: return new int[]{-b, a, 1, 0, 0, 1};   // B
        }
    }

    /** 位置 + 朝外方向 → 面块索引（3 阶） */
    public static int faceletIndex(int dx, int dy, int dz, int x, int y, int z) {
        int face, a, b;
        if (dy == -1) { face = 0; a = -z; b = x; }
        else if (dy == 1) { face = 3; a = z; b = x; }
        else if (dx == 1) { face = 1; a = y; b = z; }
        else if (dx == -1) { face = 4; a = y; b = -z; }
        else if (dz == -1) { face = 2; a = y; b = x; }
        else { face = 5; a = y; b = -x; }
        return face * 9 + (a + 1) * 3 + (b + 1);
    }
}
