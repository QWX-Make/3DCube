package min2phase;

/**
 * A→B 路径求解：给定状态 A 和状态 B 的 54 面 facelet 字符串，
 * 返回把 A 变成 B 的转动序列（不动原有 Search 的任何逻辑）。
 *
 * 约定：本库中状态与转动的合成是“状态 · 转动”（见 CubieCube 的 CornMult/EdgeMult 用法）。
 * 要找 m 使得 A · m = B，则 m = A^-1 · B = (B^-1 · A)^-1。
 * 因此构造虚拟状态 V = B^-1 · A，再让 Search 求 V 的逆序列，即得到 A→B 的解法。
 */
public final class ABPathSolver {

    private ABPathSolver() {
    }

    /** 默认参数与桌面版一致：maxDepth=21, probeMax=1e8, probeMin=1e4, verbose=0 */
    public static String solve(String stateA_Facelet, String stateB_Facelet) {
        return solve(stateA_Facelet, stateB_Facelet, 21, 100000000L, 10000, 0);
    }

    public static String solve(String stateA_Facelet, String stateB_Facelet,
                               int maxDepth, long probeMax, long probeMin, int verbose) {
        ensureInit();

        CubieCube cubeA = parseFacelet(stateA_Facelet, "A");
        CubieCube cubeB = parseFacelet(stateB_Facelet, "B");

        // B 的逆
        CubieCube cubeB_inv = new CubieCube(cubeB);
        cubeB_inv.invCubieCube();

        // 虚拟起点 V = B^-1 · A
        CubieCube virtualCube = new CubieCube();
        CubieCube.CornMult(cubeB_inv, cubeA, virtualCube);
        CubieCube.EdgeMult(cubeB_inv, cubeA, virtualCube);

        String virtualFacelet = Util.toFaceCube(virtualCube);

        // 用原有求解器求 V 的逆序列 = A→B 的解法
        Search search = new Search();
        return search.solution(virtualFacelet, maxDepth, probeMax, probeMin, verbose);
    }

    /** 只做一次全量建表，避免首次调用的抖动 */
    private static volatile boolean inited = false;

    private static synchronized void ensureInit() {
        if (!inited) {
            Search.init();
            inited = true;
        }
    }

    /**
     * 把 54 面 facelet 字符串解析成 CubieCube。
     * 解析规则与 Search.verify 完全一致：用六个中心块确定颜色到 0..5 的映射。
     */
    private static CubieCube parseFacelet(String facelets, String which) {
        if (facelets == null) {
            throw new IllegalArgumentException(which + " 状态为 null");
        }
        String s = facelets.trim().replaceAll("\\s+", "").toUpperCase();
        if (s.length() != 54) {
            throw new IllegalArgumentException(which + " 状态长度必须是 54，实际 " + s.length());
        }

        String center = new String(new char[]{
                s.charAt(Util.U5), s.charAt(Util.R5), s.charAt(Util.F5),
                s.charAt(Util.D5), s.charAt(Util.L5), s.charAt(Util.B5)
        });

        byte[] f = new byte[54];
        int count = 0;
        for (int i = 0; i < 54; i++) {
            int idx = center.indexOf(s.charAt(i));
            if (idx < 0) {
                throw new IllegalArgumentException(which + " 状态含非法字符：" + s.charAt(i));
            }
            f[i] = (byte) idx;
            count += 1 << (f[i] << 2);
        }
        if (count != 0x999999) {
            throw new IllegalArgumentException(which + " 状态每种颜色必须正好 9 格");
        }

        CubieCube cc = new CubieCube();
        Util.toCubieCube(f, cc);
        if (cc.verify() != 0) {
            throw new IllegalArgumentException(which + " 状态不是合法的三阶魔方状态");
        }
        return cc;
    }
}
