package min2phase;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;

/**
 * 供外部脚本（Python 等）调用的行协议入口。
 *
 * 协议（每行一条命令，读一行答一行）：
 *   SOLVED                        -> 输出已还原状态的 54 面 facelet 串
 *   APPLY <facelet> [moves...]    -> 在给定状态上依次执行转动，输出结果 facelet 串
 *   SOLVE <faceletA> <faceletB>   -> 输出 A→B 的解法串（失败时以 Error 开头）
 *   QUIT                          -> 退出
 */
public final class ABPathCli {

    private static final String[] FACES = {"U", "R", "F", "D", "L", "B"};

    public static void main(String[] args) throws Exception {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, "UTF-8"));
        PrintStream out = new PrintStream(System.out, true, "UTF-8");
        Search.init();   // 建表只做一次

        String line;
        while ((line = in.readLine()) != null) {
            line = line.trim();
            if (line.isEmpty()) {
                continue;
            }
            try {
                if ("SOLVED".equals(line)) {
                    out.println(Tools.fromScramble(""));
                } else if ("QUIT".equals(line)) {
                    break;
                } else if (line.startsWith("APPLY ")) {
                    String[] p = line.split("\\s+", 3);
                    String base = p[1];
                    String moves = p.length > 2 ? p[2] : "";
                    out.println(applyMoves(base, moves));
                } else if (line.startsWith("SOLVE ")) {
                    String[] p = line.split("\\s+", 3);
                    out.println(ABPathSolver.solve(p[1], p[2]));
                } else if (line.startsWith("CYCLES ")) {
                    out.println(cycles(line.substring(7).trim()));
                } else if (line.startsWith("GENCOMM ")) {
                    String[] p = line.split("\\s+");
                    String file = p[1];
                    int maxA = p.length > 2 ? Integer.parseInt(p[2]) : 3;
                    int maxB = p.length > 3 ? Integer.parseInt(p[3]) : 1;
                    out.println(genCommutators(file, maxA, maxB));
                } else {
                    out.println("ERR unknown command");
                }
            } catch (Exception e) {
                out.println("ERR " + e.getClass().getSimpleName() + ": " + e.getMessage());
            }
        }
    }

    /** 在已还原状态上执行给定转动，输出角块/棱块置换环与朝向统计 */
    private static String cycles(String moves) {
        CubieCube cc = new CubieCube();   // 已还原
        if (moves != null && !moves.trim().isEmpty()) {
            for (String tok : moves.trim().split("\\s+")) {
                int idx = moveIndex(tok);
                if (idx < 0) {
                    return "ERR 非法转动: " + tok;
                }
                CubieCube next = new CubieCube();
                CubieCube.CornMult(cc, CubieCube.moveCube[idx], next);
                CubieCube.EdgeMult(cc, CubieCube.moveCube[idx], next);
                cc = next;
            }
        }
        int[] cp = new int[8], co = new int[8];
        for (int i = 0; i < 8; i++) {
            cp[i] = cc.ca[i] % 8;
            co[i] = cc.ca[i] / 8;
        }
        int[] ep = new int[12], eo = new int[12];
        for (int i = 0; i < 12; i++) {
            ep[i] = cc.ea[i] / 2;
            eo[i] = cc.ea[i] % 2;
        }
        int twist = 0, flip = 0;
        for (int i = 0; i < 8; i++) twist += co[i];
        for (int i = 0; i < 12; i++) flip += eo[i];

        return "CORNERS " + cycleString(cp) + " | EDGES " + cycleString(ep)
                + " | TWIST " + twist + " | FLIP " + flip + " | ORDER " + orderOf(cc);
    }

    /** 公式的阶数：反复作用多少次回到还原态（上限 120） */
    private static int orderOf(CubieCube base) {
        CubieCube acc = new CubieCube();
        for (int k = 1; k <= 120; k++) {
            CubieCube next = new CubieCube();
            CubieCube.CornMult(acc, base, next);
            CubieCube.EdgeMult(acc, base, next);
            acc = next;
            if (isSolved(acc)) {
                return k;
            }
        }
        return -1;
    }

    private static boolean isSolved(CubieCube cc) {
        for (int i = 0; i < 8; i++) {
            if (cc.ca[i] != i) {
                return false;
            }
        }
        for (int i = 0; i < 12; i++) {
            if (cc.ea[i] != 2 * i) {
                return false;
            }
        }
        return true;
    }

    /** 把置换写成环形式，如 (1 3)(2 5 7) */
    private static String cycleString(int[] perm) {
        int n = perm.length;
        boolean[] seen = new boolean[n];
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < n; i++) {
            if (seen[i]) {
                continue;
            }
            int j = perm[i];
            if (j == i) {
                seen[i] = true;
                continue;
            }
            sb.append('(');
            int cur = i;
            while (!seen[cur]) {
                seen[cur] = true;
                sb.append(cur);
                cur = perm[cur];
                if (cur != i) {
                    sb.append(' ');
                }
            }
            sb.append(')');
        }
        return sb.length() == 0 ? "(identity)" : sb.toString();
    }

    private static final String[] MOVE_NAMES = buildMoveNames();

    private static String[] buildMoveNames() {
        String[] names = new String[18];
        String[] faces = {"U", "R", "F", "D", "L", "B"};
        String[] mods = {"", "2", "'"};
        for (int i = 0; i < 18; i++) {
            names[i] = faces[i / 3] + mods[i % 3];
        }
        return names;
    }

    /** 枚举短交换子 [A,B] = A B A⁻¹ B⁻¹，按"效果"去重，按形状聚合，写入文件 */
    private static String genCommutators(String file, int maxA, int maxB) {
        java.util.List<int[]> aList = new java.util.ArrayList<>();
        for (int len = 1; len <= maxA; len++) {
            genWords(len, new int[len], 0, aList);
        }
        java.util.List<int[]> bList = new java.util.ArrayList<>();
        for (int len = 1; len <= maxB; len++) {
            genWords(len, new int[len], 0, bList);
        }

        // 效果 key -> 最短生成式
        java.util.Map<String, String[]> best = new java.util.HashMap<>();
        java.util.Map<String, Integer> shapeCount = new java.util.HashMap<>();

        for (int[] A : aList) {
            for (int[] B : bList) {
                // comm = A B A⁻¹ B⁻¹
                int[] seq = new int[A.length * 2 + B.length * 2];
                int k = 0;
                for (int m : A) seq[k++] = m;
                for (int m : B) seq[k++] = m;
                for (int i = A.length - 1; i >= 0; i--) seq[k++] = invMove(A[i]);
                for (int i = B.length - 1; i >= 0; i--) seq[k++] = invMove(B[i]);

                CubieCube st = applySeq(new CubieCube(), seq);
                String key = stateKey(st);
                int[] simple = simplify(seq);
                String[] cur = best.get(key);
                if (cur == null || simple.length < Integer.parseInt(cur[2])) {
                    best.put(key, new String[]{word(simple), shapeOf(st), String.valueOf(simple.length)});
                }
            }
        }

        for (String[] v : best.values()) {
            shapeCount.merge(v[1], 1, Integer::sum);
        }

        try (java.io.PrintWriter pw = new java.io.PrintWriter(file, "UTF-8")) {
            pw.println("# effectKey|shape|len|word");
            for (java.util.Map.Entry<String, String[]> e : best.entrySet()) {
                String[] v = e.getValue();
                pw.println(e.getKey() + "|" + v[1] + "|" + v[0].split(" ").length + "|" + v[0]);
            }
        } catch (java.io.IOException ex) {
            return "ERR 写文件失败: " + ex.getMessage();
        }
        return "OK 生成 " + aList.size() + "x" + bList.size() + " 个交换子，去重后 " + best.size()
                + " 种不同效果，涉及 " + shapeCount.size() + " 种形状";
    }

    /** 同面相邻转动合并：R R'→删除，R R→R2，R2 R→R' */
    private static int[] simplify(int[] seq) {
        java.util.List<int[]> out = new java.util.ArrayList<>();
        for (int m : seq) {
            int face = m / 3;
            int q = m % 3 + 1;                     // 1..3 个 90 度
            if (!out.isEmpty() && out.get(out.size() - 1)[0] == face) {
                int[] last = out.remove(out.size() - 1);
                int total = (last[1] + q) % 4;
                if (total != 0) {
                    out.add(new int[]{face, total});
                }
            } else {
                out.add(new int[]{face, q});
            }
        }
        int[] res = new int[out.size()];
        for (int i = 0; i < out.size(); i++) {
            res[i] = out.get(i)[0] * 3 + (out.get(i)[1] - 1);
        }
        return res;
    }

    private static void genWords(int len, int[] buf, int pos, java.util.List<int[]> out) {
        if (pos == len) {
            out.add(buf.clone());
            return;
        }
        for (int m = 0; m < 18; m++) {
            buf[pos] = m;
            genWords(len, buf, pos + 1, out);
        }
    }

    private static int invMove(int m) {
        int face = m / 3, power = m % 3;
        if (power == 1) {
            return m;                       // *2 的逆还是 *2
        }
        return face * 3 + (power == 0 ? 2 : 0);
    }

    private static CubieCube applySeq(CubieCube start, int[] seq) {
        CubieCube cur = start;
        for (int m : seq) {
            CubieCube next = new CubieCube();
            CubieCube.CornMult(cur, CubieCube.moveCube[m], next);
            CubieCube.EdgeMult(cur, CubieCube.moveCube[m], next);
            cur = next;
        }
        return cur;
    }

    private static String stateKey(CubieCube cc) {
        StringBuilder sb = new StringBuilder(60);
        for (int i = 0; i < 8; i++) {
            sb.append(cc.ca[i]).append(',');
        }
        sb.append(';');
        for (int i = 0; i < 12; i++) {
            sb.append(cc.ea[i]).append(',');
        }
        return sb.toString();
    }

    private static String word(int[] seq) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < seq.length; i++) {
            if (i > 0) {
                sb.append(' ');
            }
            sb.append(MOVE_NAMES[seq[i]]);
        }
        return sb.toString();
    }

    /** 与 Python 端一致的形状串：C[..] E[..] T.. F.. O.. */
    private static String shapeOf(CubieCube cc) {
        int[] cp = new int[8], co = new int[8];
        int[] ep = new int[12], eo = new int[12];
        int twist = 0, flip = 0;
        for (int i = 0; i < 8; i++) {
            cp[i] = cc.ca[i] % 8;
            co[i] = cc.ca[i] / 8;
            twist += co[i];
        }
        for (int i = 0; i < 12; i++) {
            ep[i] = cc.ea[i] / 2;
            eo[i] = cc.ea[i] % 2;
            flip += eo[i];
        }
        return "C[" + lengths(cp) + "] E[" + lengths(ep) + "] T" + twist + " F" + flip
                + " O" + orderOf(cc);
    }

    private static String lengths(int[] perm) {
        int n = perm.length;
        boolean[] seen = new boolean[n];
        java.util.List<Integer> lens = new java.util.ArrayList<>();
        for (int i = 0; i < n; i++) {
            if (seen[i] || perm[i] == i) {
                seen[i] = true;
                continue;
            }
            int len = 0, cur = i;
            while (!seen[cur]) {
                seen[cur] = true;
                cur = perm[cur];
                len++;
            }
            lens.add(len);
        }
        if (lens.isEmpty()) {
            return "id";
        }
        java.util.Collections.sort(lens);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < lens.size(); i++) {
            if (i > 0) {
                sb.append('+');
            }
            sb.append(lens.get(i));
        }
        return sb.toString();
    }

    /** 在任意状态上依次执行转动序列 */
    private static String applyMoves(String baseFacelet, String moves) {
        CubieCube cur = new CubieCube();
        Util.toCubieCube(toFaceletBytes(baseFacelet), cur);

        if (moves != null && !moves.trim().isEmpty()) {
            for (String tok : moves.trim().split("\\s+")) {
                int idx = moveIndex(tok);
                if (idx < 0) {
                    throw new IllegalArgumentException("非法转动: " + tok);
                }
                CubieCube next = new CubieCube();
                CubieCube.CornMult(cur, CubieCube.moveCube[idx], next);
                CubieCube.EdgeMult(cur, CubieCube.moveCube[idx], next);
                cur = next;
            }
        }
        return Util.toFaceCube(cur);
    }

    /** U/U'/U2 … -> moveCube 下标 0..17 */
    private static int moveIndex(String tok) {
        if (tok == null || tok.isEmpty()) {
            return -1;
        }
        int face = -1;
        for (int i = 0; i < FACES.length; i++) {
            if (FACES[i].charAt(0) == Character.toUpperCase(tok.charAt(0))) {
                face = i;
                break;
            }
        }
        if (face < 0) {
            return -1;
        }
        int power = 0;
        if (tok.length() > 1) {
            if (tok.charAt(1) == '2') {
                power = 1;
            } else if (tok.charAt(1) == '\'' || tok.charAt(1) == '3') {
                power = 2;
            } else {
                return -1;
            }
        }
        return face * 3 + power;
    }

    /** 54 字符串 -> 面片字节数组（颜色由中心块自动映射，规则同 Search.verify） */
    private static byte[] toFaceletBytes(String facelets) {
        String s = facelets.trim().replaceAll("\\s+", "").toUpperCase();
        if (s.length() != 54) {
            throw new IllegalArgumentException("facelet 长度必须为 54，实际 " + s.length());
        }
        String center = new String(new char[]{
                s.charAt(Util.U5), s.charAt(Util.R5), s.charAt(Util.F5),
                s.charAt(Util.D5), s.charAt(Util.L5), s.charAt(Util.B5)
        });
        byte[] f = new byte[54];
        for (int i = 0; i < 54; i++) {
            int idx = center.indexOf(s.charAt(i));
            if (idx < 0) {
                throw new IllegalArgumentException("非法字符: " + s.charAt(i));
            }
            f[i] = (byte) idx;
        }
        return f;
    }
}
