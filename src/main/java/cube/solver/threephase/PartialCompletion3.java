package cube.solver.threephase;

import cube.core.Cube3;
import min2phase.CubieCube;
import min2phase.Util;

import java.util.Arrays;

/**
 * 给“部分确定的 B 约束”补全出一个合法完整状态（任意一个完成即可）。
 * 用于把 A→部分B 的“点到群”转成 Cubolt 的 “不完全魔方 → 已还原” 输入。
 */
public final class PartialCompletion3 {
    public static final class Completion {
        public CubieCube cube;
        /** 被确定（按块身份）的角/棱块 */
        public final boolean[] cornerKnown = new boolean[8];
        public final boolean[] edgeKnown = new boolean[12];

        Completion(CubieCube cube) {
            this.cube = cube;
        }
    }

    public static Completion complete(int[] tgt) {
        int[] centerIdx = {4, 13, 22, 31, 40, 49};
        int[] cls = new int[6];
        Arrays.fill(cls, -1);
        for (int f = 0; f < 6; f++) {
            int col = tgt[centerIdx[f]];
            if (col == PartialStateTarget3.UNKNOWN) throw new IllegalArgumentException("中心块不能是灰色");
            if (col < 0 || col > 5 || cls[col] != -1) throw new IllegalArgumentException("中心块颜色非法或重复");
            cls[col] = f;
        }
        byte[] f = new byte[54];
        for (int i = 0; i < 54; i++) {
            if (tgt[i] == PartialStateTarget3.UNKNOWN) f[i] = 0;
            else if (tgt[i] < 0 || tgt[i] > 5 || cls[tgt[i]] == -1) throw new IllegalArgumentException("非法颜色");
            else f[i] = (byte) cls[tgt[i]];
        }

        boolean[] cdet = new boolean[8];
        for (int c = 0; c < 8; c++) {
            int unk = 0;
            for (int k = 0; k < 3; k++) if (tgt[Util.cornerFacelet[c][k]] == PartialStateTarget3.UNKNOWN) unk++;
            if (unk > 0 && unk < 3) throw new IllegalArgumentException("角块 #" + c + " 只确定了部分贴纸");
            cdet[c] = unk == 0;
        }
        boolean[] edet = new boolean[12];
        for (int e = 0; e < 12; e++) {
            int unk = 0;
            for (int k = 0; k < 2; k++) if (tgt[Util.edgeFacelet[e][k]] == PartialStateTarget3.UNKNOWN) unk++;
            if (unk > 0 && unk < 2) throw new IllegalArgumentException("棱块 #" + e + " 只确定了部分贴纸");
            edet[e] = unk == 0;
        }

        CubieCube ccT = new CubieCube();
        Util.toCubieCube(f, ccT);

        int[] cp = new int[8], co = new int[8];
        boolean[] usedC = new boolean[8];
        Completion out = new Completion(null);
        for (int c = 0; c < 8; c++) {
            if (!cdet[c]) continue;
            int v = ccT.ca[c] & 0xff;
            int p = v & 7, ori = (v >> 3) & 3;
            if (ori > 2 || usedC[p]) throw new IllegalArgumentException("B 的角块约束矛盾或含非法角块");
            boolean ok = ori < 3;
            if (ok) for (int n = 0; n < 3; n++)
                if (f[Util.cornerFacelet[c][(n + ori) % 3]] != Util.cornerFacelet[p][n] / 9) { ok = false; break; }
            if (!ok) throw new IllegalArgumentException("B 的角块颜色组合不合法");
            cp[c] = p; co[c] = ori; usedC[p] = true; out.cornerKnown[p] = true;
        }
        int[] ep = new int[12], eo = new int[12];
        boolean[] usedE = new boolean[12];
        for (int e = 0; e < 12; e++) {
            if (!edet[e]) continue;
            int v = ccT.ea[e] & 0xff;
            int p = v >> 1, ori = v & 1;
            if (usedE[p]) throw new IllegalArgumentException("B 的棱块约束矛盾或含非法棱块");
            boolean ok = true;
            for (int n = 0; n < 2; n++)
                if (f[Util.edgeFacelet[e][(n + ori) % 2]] != Util.edgeFacelet[p][n] / 9) { ok = false; break; }
            if (!ok) throw new IllegalArgumentException("B 的棱块颜色组合不合法");
            ep[e] = p; eo[e] = ori; usedE[p] = true; out.edgeKnown[p] = true;
        }

        // --- 填自由角块：按剩余顺序填；最后一个自由角块负责把朝向和补成 0 mod 3 ---
        int nextC = 0;
        int freeC = 0;
        int lastC = -1;
        for (int c = 0; c < 8; c++) {
            if (cdet[c]) continue;
            while (nextC < 8 && usedC[nextC]) nextC++;
            if (nextC >= 8) throw new IllegalArgumentException("角块约束矛盾");
            cp[c] = nextC; co[c] = 0; usedC[nextC] = true; freeC++; lastC = c;
        }
        int sumC = 0;
        for (int c = 0; c < 8; c++) sumC = (sumC + co[c]) % 3;
        if (freeC > 0) co[lastC] = (3 - sumC) % 3;
        else if (sumC != 0) throw new IllegalArgumentException("B 的角块朝向和不是 0（无解）");

        // --- 填自由棱块 ---
        int nextE = 0;
        int freeE = 0;
        int lastE = -1;
        for (int e = 0; e < 12; e++) {
            if (edet[e]) continue;
            while (nextE < 12 && usedE[nextE]) nextE++;
            if (nextE >= 12) throw new IllegalArgumentException("棱块约束矛盾");
            ep[e] = nextE; eo[e] = 0; usedE[nextE] = true; freeE++; lastE = e;
        }
        int sumE = 0;
        for (int e = 0; e < 12; e++) sumE ^= (eo[e] & 1);
        if (freeE > 0) eo[lastE] = sumE;
        else if (sumE != 0) throw new IllegalArgumentException("B 的棱块翻转和不是 0（无解）");

        // --- 奇偶性：角排列奇偶 == 棱排列奇偶；否则换两个自由块 ---
        if (parity(cp) != parity(ep)) {
            int a = -1, b = -1;
            for (int c = 0; c < 8; c++) if (!cdet[c]) { if (a < 0) a = c; else { b = c; break; } }
            if (a >= 0 && b >= 0) {
                int t = cp[a]; cp[a] = cp[b]; cp[b] = t;
            } else {
                a = b = -1;
                for (int e = 0; e < 12; e++) if (!edet[e]) { if (a < 0) a = e; else { b = e; break; } }
                if (a >= 0 && b >= 0) {
                    int t = ep[a]; ep[a] = ep[b]; ep[b] = t;
                } else {
                    throw new IllegalArgumentException("B 的约束奇偶性矛盾（无解）");
                }
            }
        }

        CubieCube res = new CubieCube();
        for (int c = 0; c < 8; c++) res.ca[c] = (byte) (cp[c] | (co[c] << 3));
        for (int e = 0; e < 12; e++) res.ea[e] = (byte) (ep[e] << 1 | (eo[e] & 1));
        if (res.verify() != 0) throw new IllegalArgumentException("B 的约束无法补全成合法魔方（verify=" + res.verify() + "）");
        out.cube = res;
        return out;
    }

    private static int parity(int[] p) {
        int parity = 0;
        for (int i = 0; i < p.length; i++)
            for (int j = i + 1; j < p.length; j++) if (p[i] > p[j]) parity ^= 1;
        return parity;
    }
}
