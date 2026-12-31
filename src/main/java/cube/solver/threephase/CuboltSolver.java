package cube.solver.threephase;

import cube.core.Cube3;
import cube.core.Move;
import cube.core.MoveCodec3;
import cube.solver.SolveRequest;
import cube.solver.SolveResult;
import cube.solver.Solver;
import cube.solver.SolverInfo;
import min2phase.CubieCube;
import min2phase.Util;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

/**
 * Cubolt（外部 exe）适配器：三阶“不完全魔方”求解器（支持 ? 通配贴纸，最优 HTM）。
 *
 * 转换：先由约束补一个完整 B'（PartialCompletion3），令 V = B'^-1 · A；
 * 在 V 的 54 贴纸串里，只保留下“被确定块（按块身份 K）当前所在位置”的整块贴纸，
 * 其他位置写成 '?' —— 交给 Cubolt 做 incomplete 搜索（它会把 known cubie 还原到 home）。
 * 结果序列 m 同时就是 A 的“点到群”解。
 *
 * Cubolt 位置（含 tables）由系统属性 cubolt.dir / 环境变量 CUBOLT_DIR 指定，
 * 默认 D:\Users\deepseek-harness\default-workspace\cubolt。
 */
public final class CuboltSolver implements Solver {
    public static final String ID = "cubolt-3x3";
    public static final long DEFAULT_TIMEOUT_MS = 5_000L;

    @Override
    public SolverInfo info() {
        return new SolverInfo(ID, "Cubolt（约束态·最优）",
                "外部 C 求解器：支持 ? 的不完全三阶魔方，可搜索最多 2/3 不确定的点到群", 3);
    }

    public static Path cuboltHome() {
        String p = System.getProperty("cubolt.dir");
        if (p == null || p.isEmpty()) p = System.getenv("CUBOLT_DIR");
        if (p == null || p.isEmpty()) p = "D:\\Users\\deepseek-harness\\default-workspace\\cubolt";
        return Path.of(p);
    }

    /** 单次 Cubolt 调用的超时（可用 -Dcubolt.timeoutMs=... 调，测试/试验用） */
    public static long timeoutMs() {
        String p = System.getProperty("cubolt.timeoutMs");
        if (p != null) {
            try { return Long.parseLong(p.trim()); } catch (Exception ignored) {}
        }
        return DEFAULT_TIMEOUT_MS;
    }

    @Override
    public SolveResult solve(SolveRequest request) {
        long t0 = System.currentTimeMillis();
        if (request == null || !(request.state instanceof Cube3)) {
            return SolveResult.fail(ID, "只支持三阶状态", System.currentTimeMillis() - t0);
        }
        if (!(request.target instanceof PartialStateTarget3)) {
            return SolveResult.fail(ID, "Cubolt 适配器只处理三阶部分约束目标", System.currentTimeMillis() - t0);
        }
        PartialStateTarget3 target = (PartialStateTarget3) request.target;
        int[] tgt = target.colors();
        if (target.isFull()) {
            // 全确定：直接走原来的 A→B，不需要 Cubolt
            return new ConstraintSolver3().solve(request);
        }

        try {
            PartialCompletion3.Completion comp = PartialCompletion3.complete(tgt);
            CubieCube b = comp.cube;
            CubieCube aCube = toCubieCube((Cube3) request.state);
            CubieCube invB = new CubieCube(b);
            invB.invCubieCube();
            CubieCube v = new CubieCube();
            CubieCube.CornMult(invB, aCube, v);
            CubieCube.EdgeMult(invB, aCube, v);
            String vs = Util.toFaceCube(v);
            // 注意：需要“被确定的位置 P 上的 home 块 p”归位，而不是 B 在那里的块 K。
            // V = B^-1 A 后条件变成“V·m 在位置 P 上是 solved（piece p 在 home 位、朝向 0）”。
            // Cubolt 会把它认识的块送回 home，所以 mask 要挑“piece id ∈ P”的块（它们现在可能在任何位置）。
            boolean[] cPiece = new boolean[8];
            for (int c = 0; c < 8; c++) {
                boolean all = true;
                for (int k = 0; k < 3; k++) if (tgt[Util.cornerFacelet[c][k]] == PartialStateTarget3.UNKNOWN) all = false;
                cPiece[c] = all;
            }
            boolean[] ePiece = new boolean[12];
            for (int e = 0; e < 12; e++) {
                boolean all = true;
                for (int k = 0; k < 2; k++) if (tgt[Util.edgeFacelet[e][k]] == PartialStateTarget3.UNKNOWN) all = false;
                ePiece[e] = all;
            }
            String masked = maskForKnownPieces(v, cPiece, ePiece);

            Path home = cuboltHome();
            Path exe = home.resolve("search.exe");
            if (!Files.isRegularFile(exe)) {
                return SolveResult.fail(ID, "找不到 Cubolt：请设置 -Dcubolt.dir=<含 search.exe 的目录>（当前 "
                        + home + "）", System.currentTimeMillis() - t0);
            }

            // 注意：不要放系统 TEMP（沙箱可能不让 Cubolt 子进程写）；放到 cubolt 自己的目录下
            Path tmp = Files.createTempDirectory(home, "cube-cubolt-");
            Path outDir = Files.createDirectories(tmp.resolve("out"));
            Path log = tmp.resolve("run.log");
            String name = "q";
            int depth = request.maxDepth > 0 ? request.maxDepth : 14;
            List<String> cmd = new ArrayList<>(List.of(
                    exe.toString(), name, String.valueOf(depth), "URFDLB",
                    "--cubestring", masked, "--out", outDir.toString(),
                    "--optimal", "--quiet"));
            ProcessBuilder pb = new ProcessBuilder(cmd);
            pb.directory(home.toFile());
            pb.redirectErrorStream(true);
            pb.redirectOutput(log.toFile());
            Process proc = pb.start();
            long timeoutMs = timeoutMs();
            boolean finished = proc.waitFor(timeoutMs, TimeUnit.MILLISECONDS);
            if (!finished) {
                proc.destroyForcibly();
                return SolveResult.fail(ID, "Cubolt 超时（" + (timeoutMs / 1000) + " s）",
                        System.currentTimeMillis() - t0);
            }
            int exit = proc.exitValue();
            String logText = readTail(log, 600);
            Path solFile = outDir.resolve(name + ".txt");
            if (exit != 0 || !Files.isRegularFile(solFile)) {
                return SolveResult.fail(ID, "Cubolt 失败 exit=" + exit + " " + logText,
                        System.currentTimeMillis() - t0);
            }
            String solText = Files.readString(solFile, StandardCharsets.UTF_8).trim();
            if (solText.isEmpty()) {
                return SolveResult.fail(ID, "Cubolt 没有给出解（可能该约束无解）", System.currentTimeMillis() - t0);
            }
            String[] tokArr = solText.split("\\s+");
            List<Move> moves = new ArrayList<>();
            for (String tok : tokArr) {
                Move m = MoveCodec3.INSTANCE.parse(tok);
                if (m == null) return SolveResult.fail(ID, "Cubolt 解里有无法解析的 token: " + tok,
                        System.currentTimeMillis() - t0);
                moves.add(m);
            }
            Cube3 chk = (Cube3) request.state.copy();
            for (Move m : moves) chk.apply(m);
            if (!target.isSatisfiedBy(chk)) {
                return SolveResult.fail(ID, "Cubolt 返回的序列未通过回放校验", System.currentTimeMillis() - t0);
            }
            deleteRecursive(tmp);
            return SolveResult.ok(ID, moves, System.currentTimeMillis() - t0);
        } catch (IllegalArgumentException ex) {
            return SolveResult.fail(ID, ex.getMessage(), System.currentTimeMillis() - t0);
        } catch (Exception ex) {
            return SolveResult.fail(ID, "Cubolt 适配异常: " + ex, System.currentTimeMillis() - t0);
        } catch (Error ex) {
            return SolveResult.fail(ID, "Cubolt 适配错误: " + ex, System.currentTimeMillis() - t0);
        }
    }

    /** 保留“确定块 K 当前所在位置”的整块贴纸（其余 '?'），六个中心都保留。 */
    private static String maskForKnownPieces(CubieCube v, boolean[] cPiece, boolean[] ePiece) {
        boolean[] keep = new boolean[54];
        for (int i : new int[]{4, 13, 22, 31, 40, 49}) keep[i] = true;
        for (int slot = 0; slot < 8; slot++) {
            int piece = v.ca[slot] & 7;
            if (cPiece[piece]) for (int k = 0; k < 3; k++) keep[Util.cornerFacelet[slot][k]] = true;
        }
        for (int slot = 0; slot < 12; slot++) {
            int piece = v.ea[slot] >> 1;
            if (ePiece[piece]) for (int k = 0; k < 2; k++) keep[Util.edgeFacelet[slot][k]] = true;
        }
        String vs = Util.toFaceCube(v);
        char[] m = new char[54];
        for (int i = 0; i < 54; i++) m[i] = keep[i] ? vs.charAt(i) : '?';
        return new String(m);
    }

    private static CubieCube toCubieCube(Cube3 state) {
        int[] colors = state.colors();
        int[] centerIdx = {4, 13, 22, 31, 40, 49};
        int[] cls = new int[6];
        java.util.Arrays.fill(cls, -1);
        for (int f = 0; f < 6; f++) {
            int c = colors[centerIdx[f]];
            if (c < 0 || c > 5 || cls[c] != -1) throw new IllegalArgumentException("中心块颜色非法或重复");
            cls[c] = f;
        }
        byte[] f = new byte[54];
        for (int i = 0; i < 54; i++) {
            int c = colors[i];
            if (c < 0 || c > 5 || cls[c] == -1) throw new IllegalArgumentException("状态含非法颜色");
            f[i] = (byte) cls[c];
        }
        CubieCube cc = new CubieCube();
        Util.toCubieCube(f, cc);
        if (cc.verify() != 0) throw new IllegalArgumentException("A 不是合法的三阶魔方状态");
        return cc;
    }

    private static String readTail(Path log, int maxChars) {
        try {
            String s = Files.readString(log, StandardCharsets.UTF_8);
            return s.length() <= maxChars ? s : s.substring(s.length() - maxChars);
        } catch (Exception e) {
            return "";
        }
    }

    private static void deleteRecursive(Path p) {
        try (Stream<Path> s = Files.walk(p)) {
            s.sorted(Comparator.reverseOrder()).forEach(q -> {
                try { Files.deleteIfExists(q); } catch (IOException ignored) {}
            });
        } catch (Exception ignored) {}
    }
}
