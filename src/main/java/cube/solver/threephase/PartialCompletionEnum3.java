package cube.solver.threephase;

import min2phase.CubieCube;
import min2phase.Util;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * 把“部分确定 B 约束”的所有合法补全枚举出来（带上限）。
 * 用于“自由块少”的强约束：对每个补全做一次点对点 A→B（min2phase）。
 */
public final class PartialCompletionEnum3 {
    public static final class Result {
        public final List<CubieCube> list;
        /** true = 枚举到 cap 就停了（还有更多，未穷尽） */
        public final boolean capped;
        Result(List<CubieCube> list, boolean capped) { this.list = list; this.capped = capped; }
    }

    public static Result enumerate(int[] tgt, int cap) {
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
        Enum e = new Enum(cap);
        e.cdet = cdet; e.edet = edet;
        for (int c = 0; c < 8; c++) if (cdet[c]) {
            int v = ccT.ca[c] & 0xff;
            e.cp[c] = v & 7; e.co[c] = (v >> 3) & 3;
            if (e.co[c] > 2 || e.usedC[e.cp[c]]) throw new IllegalArgumentException("B 角块约束矛盾");
            e.usedC[e.cp[c]] = true;
        }
        for (int x = 0; x < 12; x++) if (edet[x]) {
            int v = ccT.ea[x] & 0xff;
            e.ep[x] = v >> 1; e.eo[x] = v & 1;
            if (e.usedE[e.ep[x]]) throw new IllegalArgumentException("B 棱块约束矛盾");
            e.usedE[e.ep[x]] = true;
        }
        for (int c = 0; c < 8; c++) if (!cdet[c]) e.freeC.add(c);
        for (int x = 0; x < 12; x++) if (!edet[x]) e.freeE.add(x);
        int sumC = 0; for (int c = 0; c < 8; c++) if (cdet[c]) sumC = (sumC + e.co[c]) % 3;
        int sumE = 0; for (int x = 0; x < 12; x++) if (edet[x]) sumE ^= e.eo[x];
        e.initSumE = sumE;
        e.recC(0, sumC);
        return new Result(e.out, e.capped);
    }

    private static final class Enum {
        final int cap;
        final int[] cp = new int[8], co = new int[8], ep = new int[12], eo = new int[12];
        boolean[] cdet, edet;
        final boolean[] usedC = new boolean[8], usedE = new boolean[12];
        final List<Integer> freeC = new ArrayList<>(), freeE = new ArrayList<>();
        final List<CubieCube> out = new ArrayList<>();
        boolean capped = false;
        int initSumE = 0;

        Enum(int cap) { this.cap = cap; }

        void recC(int k, int sum) {
            if (capped) return;
            if (k == freeC.size()) {
                recE(0, initSumE, sum);
                return;
            }
            int slot = freeC.get(k);
            boolean last = k == freeC.size() - 1;
            for (int p = 0; p < 8; p++) {
                if (usedC[p]) continue;
                usedC[p] = true;
                cp[slot] = p;
                if (last) {
                    co[slot] = (3 - sum) % 3;
                    recC(k + 1, 0);
                } else {
                    for (int ori = 0; ori < 3; ori++) {
                        co[slot] = ori;
                        recC(k + 1, (sum + ori) % 3);
                        if (capped) break;
                    }
                }
                usedC[p] = false;
                if (capped) return;
            }
        }

        void recE(int k, int sumE, int sumC) {
            if (capped) return;
            if (k == freeE.size()) {
                if (sumC % 3 != 0 || sumE != 0) return;
                if (parity(cp) != parity(ep)) return;
                CubieCube cc = new CubieCube();
                for (int i = 0; i < 8; i++) cc.ca[i] = (byte) (cp[i] | (co[i] << 3));
                for (int i = 0; i < 12; i++) cc.ea[i] = (byte) (ep[i] << 1 | eo[i]);
                out.add(cc);
                if (out.size() >= cap) capped = true;
                return;
            }
            int slot = freeE.get(k);
            boolean last = k == freeE.size() - 1;
            for (int p = 0; p < 12; p++) {
                if (usedE[p]) continue;
                usedE[p] = true;
                ep[slot] = p;
                if (last) {
                    eo[slot] = sumE;
                    recE(k + 1, 0, sumC);
                } else {
                    for (int fl = 0; fl < 2; fl++) {
                        eo[slot] = fl;
                        recE(k + 1, sumE ^ fl, sumC);
                        if (capped) break;
                    }
                }
                usedE[p] = false;
                if (capped) return;
            }
        }

        static int parity(int[] p) {
            int v = 0;
            for (int i = 0; i < p.length; i++)
                for (int j = i + 1; j < p.length; j++) if (p[i] > p[j]) v ^= 1;
            return v;
        }
    }
}
