package cube.solver.threephase;

import cube.core.Cube3;
import cube.core.Move;
import cube.core.MoveCodec3;
import cube.solver.SolveRequest;
import cube.solver.SolveResult;
import cube.solver.Solver;
import cube.solver.SolverInfo;
import min2phase.ABPathSolver;
import min2phase.CubieCube;
import min2phase.Search;
import min2phase.Util;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * 三阶「点到群」求解器：
 *   B 是一组约束（只确定部分块，其他块随便），找一条从 A 出发到任一满足约束状态的路径。
 *
 * 做法（Kociemba Phase-1 的泛化）：
 *   把“被确定的块”的状态投影成一个坐标 θ；
 *   在 θ 的抽象图上从目标 θ_B 反向 BFS，得到距离表 D[θ]（可采纳启发式）；
 *   IDA*（f = g + max(D_corner, D_edge)）搜索。
 *
 * 约束较大时只建角/棱其中一张表（h = 该表），或按上限拒绝（见 MAX_PDB）。
 */
public final class ConstraintSolver3 implements Solver {
    public static final String ID = "constraint3";
    public static final int UNKNOWN = PartialStateTarget3.UNKNOWN;

    /** 单张模式表（dist + BFS queue）的最大项数 */
    private static final int MAX_PDB = 4_000_000;
    private static final long NODE_BUDGET = 8_000_000L;

    // 由 CubieCube.moveCube 推出的抽象转移表（一次初始化）
    private static final int[][] C_NEXT = new int[18][8];
    private static final int[][] C_ADD = new int[18][8];
    private static final int[][] E_NEXT = new int[18][12];
    private static final int[][] E_ADD = new int[18][12];
    private static boolean moveTablesReady = false;

    private static synchronized void ensureMoveTables() {
        if (moveTablesReady) return;
        Search.init(); // 也保证 moveCube 已经初始化
        for (int m = 0; m < 18; m++) {
            CubieCube mv = CubieCube.moveCube[m];
            for (int i = 0; i < 8; i++) {
                int oldPos = mv.ca[i] & 7;
                C_NEXT[m][oldPos] = i;
                C_ADD[m][i] = mv.ca[i] >> 3;
            }
            for (int i = 0; i < 12; i++) {
                int oldPos = mv.ea[i] >> 1;
                E_NEXT[m][oldPos] = i;
                E_ADD[m][i] = mv.ea[i] & 1;
            }
        }
        moveTablesReady = true;
    }

    @Override
    public SolverInfo info() {
        return new SolverInfo(ID, "点到群（部分约束）",
                "B 只确定部分块时，从 A 出发到达任一满足 B 约束的状态（Phase-1 泛化：投影 + 距离表 + IDA*）", 3);
    }

    @Override
    public SolveResult solve(SolveRequest request) {
        long t0 = System.currentTimeMillis();
        if (request == null || !(request.state instanceof Cube3)) {
            return SolveResult.fail(ID, "只支持三阶面块状态", System.currentTimeMillis() - t0);
        }
        if (request.target == null) {
            return new Min2PhaseSolver().solve(request);
        }
        if (!(request.target instanceof PartialStateTarget3)) {
            return SolveResult.fail(ID, "目标不是三阶部分约束", System.currentTimeMillis() - t0);
        }
        int[] tgt = ((PartialStateTarget3) request.target).colors();
        boolean full = true;
        for (int c : tgt) if (c == UNKNOWN) { full = false; break; }
        if (full) return solveFull((Cube3) request.state, tgt, request.maxDepth, t0);
        try {
            return solvePartial((Cube3) request.state, tgt, request.maxDepth, t0);
        } catch (IllegalArgumentException ex) {
            return SolveResult.fail(ID, ex.getMessage(), System.currentTimeMillis() - t0);
        } catch (Exception ex) {
            return SolveResult.fail(ID, "求解异常: " + ex, System.currentTimeMillis() - t0);
        }
    }

    /** 全确定：退化成原来的点到点 A→B（E = B^-1 A，交给 min2phase） */
    private SolveResult solveFull(Cube3 a, int[] target, int maxDepth, long t0) {
        try {
            Cube3 b = new Cube3();
            b.setColors(target);
            int md = maxDepth > 0 ? maxDepth : 21;
            String sol = ABPathSolver.solve(a.toFaceletString(), b.toFaceletString(),
                    md, 100000000L, 10000, 0);
            if (sol == null) return SolveResult.fail(ID, "无结果", System.currentTimeMillis() - t0);
            if (sol.startsWith("Error")) return SolveResult.fail(ID, sol, System.currentTimeMillis() - t0);
            List<Move> moves = parseTokens(sol);
            if (moves == null) return SolveResult.fail(ID, "解法 token 解析失败", System.currentTimeMillis() - t0);
            return SolveResult.ok(ID, moves, System.currentTimeMillis() - t0);
        } catch (Exception ex) {
            return SolveResult.fail(ID, "A→B 求解异常：" + ex.getMessage(), System.currentTimeMillis() - t0);
        }
    }

    private static List<Move> parseTokens(String sol) {
        List<Move> moves = new ArrayList<>();
        if (sol == null) return null;
        for (String tok : sol.trim().split("\\s+")) {
            if (tok.isEmpty()) continue;
            Move m = MoveCodec3.INSTANCE.parse(tok);
            if (m == null) return null;
            moves.add(m);
        }
        return moves;
    }

    // ------------------------------------------------------------------ 部分约束

    private SolveResult solvePartial(Cube3 a, int[] tgt, int maxDepth, long t0) {
        ensureMoveTables();

        // ---- 1) 中心块颜色 → 颜色类别映射 ----
        int[] centerIdx = {4, 13, 22, 31, 40, 49};
        int[] classOfColor = new int[6];
        Arrays.fill(classOfColor, -1);
        for (int f = 0; f < 6; f++) {
            int col = tgt[centerIdx[f]];
            if (col == UNKNOWN) {
                return SolveResult.fail(ID, "B 约束的中心块不能是灰色（中心色用来确定颜色命名）",
                        System.currentTimeMillis() - t0);
            }
            if (col < 0 || col > 5) {
                return SolveResult.fail(ID, "B 约束含非法颜色值 " + col, System.currentTimeMillis() - t0);
            }
            if (classOfColor[col] != -1) {
                return SolveResult.fail(ID, "B 约束的中心块颜色重复", System.currentTimeMillis() - t0);
            }
            classOfColor[col] = f;
        }
        byte[] f = new byte[54];
        for (int i = 0; i < 54; i++) {
            int c = tgt[i];
            if (c == UNKNOWN) { f[i] = 0; continue; }
            if (c < 0 || c > 5 || classOfColor[c] == -1) {
                return SolveResult.fail(ID, "B 约束里有颜色不在任何中心块上（非法颜色）",
                        System.currentTimeMillis() - t0);
            }
            f[i] = (byte) classOfColor[c];
        }

        // ---- 2) 逐块检查：整块确定 / 整块灰色；半灰半彩要拒绝 ----
        boolean[] cdet = new boolean[8];
        for (int c = 0; c < 8; c++) {
            int unk = 0;
            for (int k = 0; k < 3; k++) if (tgt[Util.cornerFacelet[c][k]] == UNKNOWN) unk++;
            if (unk > 0 && unk < 3) {
                return SolveResult.fail(ID, "B 约束的角块 #" + c + " 只有部分格子是灰色。"
                        + "请按“整块”涂灰（一块要么全确定，要么全灰）", System.currentTimeMillis() - t0);
            }
            cdet[c] = unk == 0;
        }
        boolean[] edet = new boolean[12];
        for (int e = 0; e < 12; e++) {
            int unk = 0;
            for (int k = 0; k < 2; k++) if (tgt[Util.edgeFacelet[e][k]] == UNKNOWN) unk++;
            if (unk > 0 && unk < 2) {
                return SolveResult.fail(ID, "B 约束的棱块 #" + e + " 只有部分格子是灰色。"
                        + "请按“整块”涂灰（一块要么全确定，要么全灰）", System.currentTimeMillis() - t0);
            }
            edet[e] = unk == 0;
        }

        // 把确定颜色的位置解析成 cubie（未知位置填 0，解析后只读确定位置）
        CubieCube ccT = new CubieCube();
        Util.toCubieCube(f, ccT);

        int[] cTpos = new int[8];
        int[] cTori = new int[8];
        Arrays.fill(cTpos, -1);
        int kc = 0;
        for (int c = 0; c < 8; c++) {
            if (!cdet[c]) continue;
            int v = ccT.ca[c] & 0xff;
            int p = v & 7, ori = (v >> 3) & 3;
            boolean ok = ori < 3;
            if (ok) for (int n = 0; n < 3; n++) {
                if (f[Util.cornerFacelet[c][(n + ori) % 3]] != Util.cornerFacelet[p][n] / 9) { ok = false; break; }
            }
            if (!ok) return SolveResult.fail(ID, "B 约束的角块 #" + c + " 颜色组合不合法（不是真实存在的角块）",
                    System.currentTimeMillis() - t0);
            if (cTpos[p] != -1) return SolveResult.fail(ID, "B 约束里同一个角块出现了两次", System.currentTimeMillis() - t0);
            cTpos[p] = c;
            cTori[p] = ori;
            kc++;
        }

        int[] eTpos = new int[12];
        int[] eTori = new int[12];
        Arrays.fill(eTpos, -1);
        int ke = 0;
        for (int e = 0; e < 12; e++) {
            if (!edet[e]) continue;
            int v = ccT.ea[e] & 0xff;
            int p = v >> 1, ori = v & 1;
            boolean ok = true;
            for (int n = 0; n < 2; n++) {
                if (f[Util.edgeFacelet[e][(n + ori) % 2]] != Util.edgeFacelet[p][n] / 9) { ok = false; break; }
            }
            if (!ok) return SolveResult.fail(ID, "B 约束的棱块 #" + e + " 颜色组合不合法（不是真实存在的棱块）",
                    System.currentTimeMillis() - t0);
            if (eTpos[p] != -1) return SolveResult.fail(ID, "B 约束里同一个棱块出现了两次", System.currentTimeMillis() - t0);
            eTpos[p] = e;
            eTori[p] = ori;
            ke++;
        }

        if (kc == 0 && ke == 0) {
            return SolveResult.fail(ID, "B 约束没有确定任何一块（全是灰色）", System.currentTimeMillis() - t0);
        }

        int[] cPieces = new int[kc], cPos = new int[kc], cOri = new int[kc];
        for (int p = 0, i = 0; p < 8; p++) if (cTpos[p] >= 0) {
            cPieces[i] = p; cPos[i] = cTpos[p]; cOri[i] = cTori[p]; i++;
        }
        int[] ePieces = new int[ke], ePos = new int[ke], eOri = new int[ke];
        for (int p = 0, i = 0; p < 12; p++) if (eTpos[p] >= 0) {
            ePieces[i] = p; ePos[i] = eTpos[p]; eOri[i] = eTori[p]; i++;
        }

        // ---- 3) 投影距离表（从 θ_B 反向 BFS） ----
        PDB cdb = kc > 0 ? new PDB(true, cPieces, cPos, cOri) : null;
        PDB edb = ke > 0 ? new PDB(false, ePieces, ePos, eOri) : null;

        // ---- 4) 起点 A → CubieCube ----
        CubieCube ccA = toCubieCube(a.colors());
        Seek seek = new Seek(cdb, edb);
        int h0 = seek.h(ccA);
        if (h0 < 0) {
            return SolveResult.fail(ID, "B 约束在魔方群中不可达（或约束彼此矛盾）", System.currentTimeMillis() - t0);
        }
        if (h0 == 0) {
            return SolveResult.ok(ID, List.of(), System.currentTimeMillis() - t0);
        }

        int md = maxDepth > 0 ? maxDepth : 30;
        int foundDepth = -1;
        for (int bound = h0; bound <= md; bound++) {
            seek.nodes = 0;
            seek.exceeded = false;
            if (seek.dfs(ccA, 0, bound, -1)) { foundDepth = seek.foundDepth; break; }
            if (seek.exceeded) break;
        }
        if (foundDepth < 0) {
            String why = seek.exceeded ? "搜索节点超预算（约束太多/太松，PDB 启发式过弱）"
                    : "在 maxDepth=" + md + " 内未找到解";
            return SolveResult.fail(ID, why, System.currentTimeMillis() - t0);
        }

        List<Move> moves = new ArrayList<>();
        String[] toks = MoveCodec3.allTokens();
        for (int i = 0; i < foundDepth; i++) moves.add(MoveCodec3.INSTANCE.parse(toks[seek.path[i]]));
        return SolveResult.ok(ID, moves, System.currentTimeMillis() - t0);
    }

    private static CubieCube toCubieCube(int[] colors) {
        int[] centerIdx = {4, 13, 22, 31, 40, 49};
        int[] classOfColor = new int[6];
        Arrays.fill(classOfColor, -1);
        for (int f = 0; f < 6; f++) {
            int col = colors[centerIdx[f]];
            if (col < 0 || col > 5) throw new IllegalArgumentException("中心块颜色非法");
            if (classOfColor[col] != -1) throw new IllegalArgumentException("中心块颜色重复");
            classOfColor[col] = f;
        }
        byte[] f = new byte[54];
        for (int i = 0; i < 54; i++) {
            int c = colors[i];
            if (c < 0 || c > 5 || classOfColor[c] == -1) throw new IllegalArgumentException("状态含非法颜色");
            f[i] = (byte) classOfColor[c];
        }
        CubieCube cc = new CubieCube();
        Util.toCubieCube(f, cc);
        if (cc.verify() != 0) throw new IllegalArgumentException("状态不是合法的三阶魔方状态");
        return cc;
    }

    // ------------------------------------------------------------------ 搜索

    /** IDA* 的一层（持有 PDB 与路径） */
    private static final class Seek {
        final PDB cdb, edb;
        final int[] path = new int[64];
        long nodes = 0;
        boolean exceeded = false;
        int foundDepth = -1;

        Seek(PDB cdb, PDB edb) { this.cdb = cdb; this.edb = edb; }

        int h(CubieCube cc) {
            int hh = 0;
            if (cdb != null) {
                int d = cdb.lookup(cc);
                if (d < 0) return -1;
                if (d > hh) hh = d;
            }
            if (edb != null) {
                int d = edb.lookup(cc);
                if (d < 0) return -1;
                if (d > hh) hh = d;
            }
            return hh;
        }

        boolean dfs(CubieCube cc, int g, int bound, int lastFace) {
            nodes++;
            if (nodes > NODE_BUDGET) { exceeded = true; return false; }
            int hh = h(cc);
            if (hh < 0) return false;
            if (hh == 0) { foundDepth = g; return true; }
            if (g + hh > bound) return false;

            for (int m = 0; m < 18; m++) {
                int face = m / 3;
                if (!allowedLast(lastFace, face)) continue;
                CubieCube nx = new CubieCube(cc);
                CubieCube.CornMult(cc, CubieCube.moveCube[m], nx);
                CubieCube.EdgeMult(cc, CubieCube.moveCube[m], nx);
                path[g] = m;
                if (dfs(nx, g + 1, bound, face)) return true;
                if (exceeded) return false;
            }
            return false;
        }

        /** 同面不连续；相对面互换的规范序（U D、R L、F B 组合只留一个次序） */
        static boolean allowedLast(int lastFace, int face) {
            if (lastFace < 0) return true;
            if (face == lastFace) return false;
            int opp = (lastFace + 3) % 6;
            if (face == opp && face < lastFace) return false;
            return true;
        }
    }

    // ------------------------------------------------------------------ 投影距离表

    /**
     * 由“若干确定块（piece id 列表）”的位置/朝向构成的投影坐标的 BFS 距离表。
     * 表 = 从目标 θ_B 出发，沿 18 个基本转动做 BFS。
     */
    private static final class PDB {
        final boolean corner;
        final int n, k, base, oriCount, total;
        final int[] pieces;
        final byte[] dist;
        final int[][] next, add;

        PDB(boolean corner, int[] pieces, int[] tpos, int[] tori) {
            this.corner = corner;
            this.n = corner ? 8 : 12;
            this.base = corner ? 3 : 2;
            this.k = pieces.length;
            this.pieces = pieces.clone();
            this.next = corner ? C_NEXT : E_NEXT;
            this.add = corner ? C_ADD : E_ADD;

            long pc = 1;
            for (int i = 0; i < k; i++) pc *= (n - i);
            long oc = 1;
            for (int i = 0; i < k; i++) oc *= base;
            long totalL = pc * oc;
            String what = corner ? "角块" : "棱块";
            if (totalL > MAX_PDB) {
                throw new IllegalArgumentException("B 确定的" + what + "太多：坐标表 " + totalL
                        + " 项，超过上限 " + MAX_PDB + "。请少确定几" + what + "（例如角块≤5、棱块≤4）");
            }
            this.total = (int) totalL;
            this.oriCount = (int) oc;
            this.dist = new byte[total];
            Arrays.fill(dist, (byte) -1);

            int start = encode(tpos, tori);
            dist[start] = 0;
            int[] q = new int[total];
            q[0] = start;
            int head = 0, tail = 1;
            int[] pos = new int[k], ori = new int[k], np = new int[k], no = new int[k];
            while (head < tail) {
                int idx = q[head++];
                int d = dist[idx] & 0xff;
                decode(idx, pos, ori);
                for (int m = 0; m < 18; m++) {
                    int[] nx = next[m], ad = add[m];
                    for (int t = 0; t < k; t++) {
                        int np2 = nx[pos[t]];
                        np[t] = np2;
                        no[t] = corner ? (ori[t] + ad[np2]) % 3 : (ori[t] ^ ad[np2]);
                    }
                    int nidx = encode(np, no);
                    if (dist[nidx] == -1) {
                        dist[nidx] = (byte) (d + 1);
                        q[tail++] = nidx;
                    }
                }
            }
        }

        int encode(int[] pos, int[] ori) {
            int perm = 0, used = 0;
            for (int i = 0; i < k; i++) {
                int low = Integer.bitCount(used & ((1 << pos[i]) - 1));
                perm = perm * (n - i) + (pos[i] - low);
                used |= 1 << pos[i];
            }
            int o = 0;
            for (int i = 0; i < k; i++) o = o * base + ori[i];
            return perm * oriCount + o;
        }

        void decode(int idx, int[] pos, int[] ori) {
            int o = idx % oriCount;
            int perm = idx / oriCount;
            for (int i = k - 1; i >= 0; i--) { ori[i] = o % base; o /= base; }
            int[] ranks = new int[k];
            for (int i = k - 1; i >= 0; i--) {
                int radix = n - i;
                ranks[i] = perm % radix;
                perm /= radix;
            }
            int used = 0;
            for (int i = 0; i < k; i++) {
                int r = ranks[i], c = 0;
                for (; c < n; c++) {
                    if ((used & (1 << c)) == 0) {
                        if (r == 0) break;
                        r--;
                    }
                }
                pos[i] = c;
                used |= 1 << c;
            }
        }

        int lookup(CubieCube cc) {
            int[] pos = new int[k], ori = new int[k];
            if (corner) {
                for (int i = 0; i < 8; i++) {
                    int v = cc.ca[i] & 0xff;
                    int p = v & 7;
                    for (int t = 0; t < k; t++) if (pieces[t] == p) {
                        pos[t] = i; ori[t] = v >> 3; break;
                    }
                }
            } else {
                for (int i = 0; i < 12; i++) {
                    int v = cc.ea[i] & 0xff;
                    int p = v >> 1;
                    for (int t = 0; t < k; t++) if (pieces[t] == p) {
                        pos[t] = i; ori[t] = v & 1; break;
                    }
                }
            }
            int d = dist[encode(pos, ori)] & 0xff;
            return d == 255 ? -1 : d;
        }
    }
}
