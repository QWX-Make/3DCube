package cube.core;

import java.util.ArrayList;
import java.util.List;

/** 三阶的公式符号：U/R/F/D/L/B + ' 或 2（18 个基础按键）。 */
public final class MoveCodec3 implements MoveCodec {
    public static final MoveCodec3 INSTANCE = new MoveCodec3();

    public static final String[] FACES = {"U", "R", "F", "D", "L", "B"};

    // 每面：{axis, layerIndex(0..2), baseQuarterTurns}
    private static final int[][] FACE_MOVE = {
            {1, 0, +1},   // U：绕 y 轴，层 y=-1，+90°
            {0, 2, -1},   // R：绕 x 轴，层 x=+1，-90°
            {2, 0, +1},   // F
            {1, 2, -1},   // D
            {0, 0, +1},   // L
            {2, 2, -1}    // B
    };

    private MoveCodec3() {}

    @Override
    public Move parse(String token) {
        if (token == null) return null;
        String s = token.trim().toUpperCase();
        if (s.isEmpty()) return null;
        int fi = "URFDLB".indexOf(s.charAt(0));
        if (fi < 0) return null;
        int t = 1;
        String mod = s.substring(1);
        if (mod.equals("'") || mod.equals("3") || mod.equals("i")) t = -1;
        else if (mod.equals("2")) t = 2;
        else if (!mod.isEmpty()) return null;
        int axis = FACE_MOVE[fi][0];
        int layer = FACE_MOVE[fi][1];
        int q = FACE_MOVE[fi][2] * t;
        return new Move(axis, 1 << layer, q);
    }

    @Override
    public String format(Move move) {
        for (String t : basicTokens()) {
            Move p = parse(t);
            if (p.equals(move)) return t;
        }
        return null;
    }

    @Override
    public List<String> basicTokens() {
        List<String> out = new ArrayList<>(18);
        for (String f : FACES) {
            out.add(f);
            out.add(f + "2");
            out.add(f + "'");
        }
        return out;
    }

    /** 3 阶 18 个 move 下标（与 min2phase 的 moveCube 下标完全一致）的 token 列表 */
    public static String[] allTokens() {
        return new String[]{
                "U", "U2", "U'", "R", "R2", "R'", "F", "F2", "F'",
                "D", "D2", "D'", "L", "L2", "L'", "B", "B2", "B'"
        };
    }
}
