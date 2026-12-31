/**
 * ab-partial.js — 网页端 A→“部分 B”（点到群）求解器。
 *
 * 对应桌面 Java 版：
 *   PartialCompletionEnum3  ->  enumerateCompletions()
 *   EnumerationSolver3      ->  solveEnum()
 *   ConstraintSolver3       ->  constraint3Solve()
 *
 * 约束规则和桌面一致：中心块固定；一个块要么整块确定，要么整块未知（灰）。
 * 目标用 54 字符表示，'?' = 未知。
 */
import {
  CubieCube, cornerFacelet, edgeFacelet, toCubieCube, toFaceCube,
  solveFaceletsABOpt, ensureSearchReady,
} from './min2phase.js?v=14';

export const UNKNOWN = 6;
export const MAX_FREE_BLOCKS = 10;
export const ENUM_FIRST_MAX_FREE = 7;
export const DEFAULT_CAP = 20000;
export const DEFAULT_BUDGET_MS = 8000;
export const MAX_TRIES = 50;
export const SAMPLE_TRIES = 1000;

const FACES = 'URFDLB';
const TOKENS = [];
for (const f of FACES) { TOKENS.push(f, f + '2', f + "'"); }

const MAX_PDB = 4000000;
const NODE_BUDGET = 8000000;

// ------------------------------------------------------------------ target

export function targetToInts(s) {
  if (typeof s !== 'string' || s.length !== 54) throw new Error('B 约束长度必须是 54');
  const t = new Int8Array(54);
  for (let i = 0; i < 54; i++) {
    const ch = s[i];
    if (ch === '?') { t[i] = UNKNOWN; continue; }
    const k = FACES.indexOf(ch);
    if (k < 0) throw new Error('B 约束含非法字符：' + ch);
    t[i] = k;
  }
  return t;
}

/** 校验并分析 B 约束。非法时 throw Error(message)。 */
export function analyzePartialTarget(s) {
  const t = targetToInts(s);
  for (let f = 0; f < 6; f++) {
    const c = t[4 + f * 9];
    if (c === UNKNOWN) throw new Error('中心块不能是灰色（中心色用来确定颜色命名）');
    if (c !== f) throw new Error('中心块颜色非法或重复');
  }
  const cdet = new Array(8).fill(false);
  for (let c = 0; c < 8; c++) {
    let unk = 0;
    for (let k = 0; k < 3; k++) if (t[cornerFacelet[c][k]] === UNKNOWN) unk++;
    if (unk > 0 && unk < 3) throw new Error('角块 #' + c + ' 只有部分格子灰色（请整块涂灰）');
    cdet[c] = unk === 0;
  }
  const edet = new Array(12).fill(false);
  for (let e = 0; e < 12; e++) {
    let unk = 0;
    for (let k = 0; k < 2; k++) if (t[edgeFacelet[e][k]] === UNKNOWN) unk++;
    if (unk > 0 && unk < 2) throw new Error('棱块 #' + e + ' 只有部分格子灰色（请整块涂灰）');
    edet[e] = unk === 0;
  }
  const f = new Uint8Array(54);
  for (let i = 0; i < 54; i++) f[i] = t[i] === UNKNOWN ? 0 : t[i];
  const ccT = new CubieCube();
  toCubieCube(f, ccT);

  const cTpos = new Array(8).fill(-1), cTori = new Array(8).fill(0);
  let kc = 0;
  for (let c = 0; c < 8; c++) {
    if (!cdet[c]) continue;
    const v = ccT.ca[c] & 0xff, p = v & 7, ori = (v >> 3) & 3;
    let ok = ori < 3;
    if (ok) for (let n = 0; n < 3; n++) {
      if (f[cornerFacelet[c][(n + ori) % 3]] !== Math.floor(cornerFacelet[p][n] / 9)) { ok = false; break; }
    }
    if (!ok) throw new Error('角块 #' + c + ' 的颜色组合不是真实存在的角块');
    if (cTpos[p] !== -1) throw new Error('同一个角块在 B 里出现了两次');
    cTpos[p] = c; cTori[p] = ori; kc++;
  }
  const eTpos = new Array(12).fill(-1), eTori = new Array(12).fill(0);
  let ke = 0;
  for (let e = 0; e < 12; e++) {
    if (!edet[e]) continue;
    const v = ccT.ea[e] & 0xff, p = v >> 1, ori = v & 1;
    let ok = true;
    for (let n = 0; n < 2; n++) {
      if (f[edgeFacelet[e][(n + ori) % 2]] !== Math.floor(edgeFacelet[p][n] / 9)) { ok = false; break; }
    }
    if (!ok) throw new Error('棱块 #' + e + ' 的颜色组合不是真实存在的棱块');
    if (eTpos[p] !== -1) throw new Error('同一个棱块在 B 里出现了两次');
    eTpos[p] = e; eTori[p] = ori; ke++;
  }
  if (kc === 0 && ke === 0) throw new Error('至少要确定一块（不能全是灰色）');
  return { t, f, ccT, cdet, edet, cTpos, cTori, eTpos, eTori, kc, ke };
}

export function validatePartialTarget(s) {
  try { analyzePartialTarget(s); return null; } catch (e) { return e.message; }
}

export function freeBlockCount(s) {
  const t = targetToInts(s);
  let n = 0;
  for (let c = 0; c < 8; c++) {
    let free = true;
    for (let k = 0; k < 3; k++) if (t[cornerFacelet[c][k]] !== UNKNOWN) free = false;
    if (free) n++;
  }
  for (let e = 0; e < 12; e++) {
    let free = true;
    for (let k = 0; k < 2; k++) if (t[edgeFacelet[e][k]] !== UNKNOWN) free = false;
    if (free) n++;
  }
  return n;
}

// -------------------------------------------------- completion enumeration

function parity(p) {
  let v = 0;
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[i] > p[j]) v ^= 1;
  return v;
}

class EnumState {
  constructor(cap) {
    this.cap = cap;
    this.cp = new Int8Array(8); this.co = new Int8Array(8);
    this.ep = new Int8Array(12); this.eo = new Int8Array(12);
    this.usedC = new Array(8).fill(false); this.usedE = new Array(12).fill(false);
    this.freeC = []; this.freeE = [];
    this.out = []; this.capped = false; this.initSumE = 0;
  }
  recC(k, sum) {
    if (this.capped) return;
    if (k === this.freeC.length) { this.recE(0, this.initSumE, sum); return; }
    const slot = this.freeC[k];
    const last = k === this.freeC.length - 1;
    for (let p = 0; p < 8; p++) {
      if (this.usedC[p]) continue;
      this.usedC[p] = true; this.cp[slot] = p;
      if (last) {
        this.co[slot] = (3 - sum) % 3;
        this.recC(k + 1, 0);
      } else {
        for (let ori = 0; ori < 3; ori++) {
          this.co[slot] = ori;
          this.recC(k + 1, (sum + ori) % 3);
          if (this.capped) break;
        }
      }
      this.usedC[p] = false;
      if (this.capped) return;
    }
  }
  recE(k, sumE, sumC) {
    if (this.capped) return;
    if (k === this.freeE.length) {
      if (sumC % 3 !== 0 || sumE !== 0) return;
      if (parity(this.cp) !== parity(this.ep)) return;
      const cc = new CubieCube();
      for (let i = 0; i < 8; i++) cc.ca[i] = (this.cp[i] | (this.co[i] << 3)) & 0xff;
      for (let i = 0; i < 12; i++) cc.ea[i] = ((this.ep[i] << 1) | this.eo[i]) & 0xff;
      this.out.push(cc);
      if (this.out.length >= this.cap) this.capped = true;
      return;
    }
    const slot = this.freeE[k];
    const last = k === this.freeE.length - 1;
    for (let p = 0; p < 12; p++) {
      if (this.usedE[p]) continue;
      this.usedE[p] = true; this.ep[slot] = p;
      if (last) {
        this.eo[slot] = sumE;
        this.recE(k + 1, 0, sumC);
      } else {
        for (let fl = 0; fl < 2; fl++) {
          this.eo[slot] = fl;
          this.recE(k + 1, sumE ^ fl, sumC);
          if (this.capped) break;
        }
      }
      this.usedE[p] = false;
      if (this.capped) return;
    }
  }
}

/**
 * 枚举 B 约束的合法补全（最多 cap 个）。
 * @returns {{list: CubieCube[], capped: boolean}}
 */
export function enumerateCompletions(s, cap = DEFAULT_CAP) {
  const info = analyzePartialTarget(s);
  const ccT = info.ccT;
  const e = new EnumState(cap);
  for (let c = 0; c < 8; c++) if (info.cdet[c]) {
    const v = ccT.ca[c] & 0xff;
    e.cp[c] = v & 7; e.co[c] = (v >> 3) & 3;
    if (e.co[c] > 2 || e.usedC[e.cp[c]]) throw new Error('B 角块约束矛盾');
    e.usedC[e.cp[c]] = true;
  }
  for (let x = 0; x < 12; x++) if (info.edet[x]) {
    const v = ccT.ea[x] & 0xff;
    e.ep[x] = v >> 1; e.eo[x] = v & 1;
    if (e.usedE[e.ep[x]]) throw new Error('B 棱块约束矛盾');
    e.usedE[e.ep[x]] = true;
  }
  for (let c = 0; c < 8; c++) if (!info.cdet[c]) e.freeC.push(c);
  for (let x = 0; x < 12; x++) if (!info.edet[x]) e.freeE.push(x);
  let sumC = 0;
  for (let c = 0; c < 8; c++) if (info.cdet[c]) sumC = (sumC + e.co[c]) % 3;
  let sumE = 0;
  for (let x = 0; x < 12; x++) if (info.edet[x]) sumE ^= e.eo[x];
  e.initSumE = sumE;
  e.recC(0, sumC);
  return { list: e.out, capped: e.capped };
}

// ------------------------------------------------------------- solve helpers

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, seed) {
  const r = rng(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
}

function cubieFromFacelets(fc) {
  if (typeof fc !== 'string' || fc.length !== 54) throw new Error('A 状态长度必须是 54');
  const f = new Uint8Array(54);
  for (let i = 0; i < 54; i++) {
    const k = FACES.indexOf(fc[i]);
    if (k < 0) throw new Error('A 状态含非法字符：' + fc[i]);
    f[i] = k;
  }
  const cc = new CubieCube();
  toCubieCube(f, cc);
  if (cc.verify() !== 0) throw new Error('A 状态不是合法的三阶魔方状态');
  return cc;
}

function applyTokens(cc, moves) {
  let cur = new CubieCube(cc);
  for (const tok of moves) {
    const mi = TOKENS.indexOf(tok);
    if (mi < 0) continue;
    const nx = new CubieCube();
    CubieCube.CornMult(cur, CubieCube.moveCube[mi], nx);
    CubieCube.EdgeMult(cur, CubieCube.moveCube[mi], nx);
    cur = nx;
  }
  return cur;
}

function solutionTokens(sol) {
  if (!sol || sol.startsWith('Error')) return null;
  const s = sol.trim();
  if (!s) return [];
  return s.split(/\s+/);
}

function verifySolution(aFacelets, moves, t) {
  const a = cubieFromFacelets(aFacelets);
  const end = applyTokens(a, moves);
  const fc = toFaceCube(end);
  for (let i = 0; i < 54; i++) {
    if (t[i] !== UNKNOWN && fc[i] !== FACES[t[i]]) return false;
  }
  return true;
}

// ------------------------------------------------------------------ enum

function solveEnum(aFacelets, t, free, maxDepth, budgetMs, deadline) {
  const t0 = Date.now();
  if (free > MAX_FREE_BLOCKS) {
    return { ok: false, err: '自由块太多（' + free + ' > ' + MAX_FREE_BLOCKS + '），跳过枚举分支' };
  }
  let er;
  try {
    er = enumerateCompletions(Array.prototype.map.call(t, c => c === UNKNOWN ? '?' : FACES[c]).join(''), DEFAULT_CAP);
  } catch (e) {
    return { ok: false, err: e.message };
  }
  if (!er.list.length) return { ok: false, err: 'B 约束没有合法补全' };
  if (er.capped) shuffle(er.list, 0x5EED + 131 * free);
  const tryCap = free <= ENUM_FIRST_MAX_FREE ? MAX_TRIES : SAMPLE_TRIES;
  const maxTries = Math.min(er.list.length, tryCap);
  let best = null, bestLen = Infinity, tried = 0;
  for (let ci = 0; ci < maxTries; ci++) {
    if (Date.now() - t0 > budgetMs || (deadline && Date.now() > deadline)) break;
    tried++;
    const cc = er.list[ci];
    let sol;
    try { sol = solveFaceletsABOpt(aFacelets, toFaceCube(cc), maxDepth, 0); } catch (e) { continue; }
    const mv = solutionTokens(sol);
    if (mv === null) continue;
    if (mv.length < bestLen) {
      if (verifySolution(aFacelets, mv, t)) { best = mv; bestLen = mv.length; }
    }
  }
  if (best) return { ok: true, moves: best, solver: 'enum' };
  return { ok: false, err: '尝试了 ' + tried + '/' + er.list.length + ' 个补全，预算内没有解' };
}

// ----------------------------------------------------------- constraint3

let _moveTablesReady = false;
const C_NEXT = Array.from({ length: 18 }, () => new Int32Array(8));
const C_ADD = Array.from({ length: 18 }, () => new Int32Array(8));
const E_NEXT = Array.from({ length: 18 }, () => new Int32Array(12));
const E_ADD = Array.from({ length: 18 }, () => new Int32Array(12));

function ensureMoveTables() {
  if (_moveTablesReady) return;
  ensureSearchReady();
  for (let m = 0; m < 18; m++) {
    const mv = CubieCube.moveCube[m];
    for (let i = 0; i < 8; i++) {
      const oldPos = mv.ca[i] & 7;
      C_NEXT[m][oldPos] = i;
      C_ADD[m][i] = mv.ca[i] >> 3;
    }
    for (let i = 0; i < 12; i++) {
      const oldPos = mv.ea[i] >> 1;
      E_NEXT[m][oldPos] = i;
      E_ADD[m][i] = mv.ea[i] & 1;
    }
  }
  _moveTablesReady = true;
}

function popcount(x) {
  x = x - ((x >> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >> 2) & 0x33333333);
  x = (x + (x >> 4)) & 0x0f0f0f0f;
  return (x * 0x01010101) >> 24;
}

class PDB {
  constructor(corner, pieces, tpos, tori) {
    this.corner = corner;
    this.n = corner ? 8 : 12;
    this.base = corner ? 3 : 2;
    this.k = pieces.length;
    this.pieces = pieces.slice();
    this.next = corner ? C_NEXT : E_NEXT;
    this.add = corner ? C_ADD : E_ADD;
    let pc = 1, oc = 1;
    for (let i = 0; i < this.k; i++) { pc *= (this.n - i); oc *= this.base; }
    const totalL = pc * oc;
    if (totalL > MAX_PDB) {
      const what = corner ? '角块' : '棱块';
      throw new Error('B 确定的' + what + '太多：坐标表 ' + totalL + ' 项，超过上限 ' + MAX_PDB
        + '。请少确定几' + what + '（例如角块≤5、棱块≤4）');
    }
    this.total = totalL;
    this.oriCount = oc;
    this.dist = new Uint8Array(totalL).fill(255);
    const start = this.encode(tpos, tori);
    this.dist[start] = 0;
    const q = new Int32Array(totalL);
    let head = 0, tail = 1;
    q[0] = start;
    const pos = new Int32Array(this.k), ori = new Int32Array(this.k);
    const np = new Int32Array(this.k), no = new Int32Array(this.k);
    while (head < tail) {
      const idx = q[head++];
      const d = this.dist[idx];
      this.decode(idx, pos, ori);
      for (let m = 0; m < 18; m++) {
        const nx = this.next[m], ad = this.add[m];
        for (let t = 0; t < this.k; t++) {
          const np2 = nx[pos[t]];
          np[t] = np2;
          no[t] = corner ? (ori[t] + ad[np2]) % 3 : (ori[t] ^ ad[np2]);
        }
        const nidx = this.encode(np, no);
        if (this.dist[nidx] === 255) {
          this.dist[nidx] = d + 1;
          q[tail++] = nidx;
        }
      }
    }
    this._pos = new Int32Array(this.k);
    this._ori = new Int32Array(this.k);
    this._pIndex = new Int8Array(this.n).fill(-1);
    for (let t = 0; t < this.k; t++) this._pIndex[this.pieces[t]] = t;
  }

  encode(pos, ori) {
    let perm = 0, used = 0;
    const n = this.n, k = this.k;
    for (let i = 0; i < k; i++) {
      const pi = pos[i];
      const low = popcount(used & ((1 << pi) - 1));
      perm = perm * (n - i) + (pi - low);
      used |= 1 << pi;
    }
    let o = 0;
    for (let i = 0; i < k; i++) o = o * this.base + ori[i];
    return perm * this.oriCount + o;
  }

  decode(idx, pos, ori) {
    let o = idx % this.oriCount;
    let perm = Math.floor(idx / this.oriCount);
    const n = this.n, k = this.k;
    for (let i = k - 1; i >= 0; i--) { ori[i] = o % this.base; o = Math.floor(o / this.base); }
    const ranks = new Int32Array(k);
    for (let i = k - 1; i >= 0; i--) {
      const radix = n - i;
      ranks[i] = perm % radix;
      perm = Math.floor(perm / radix);
    }
    let used = 0;
    for (let i = 0; i < k; i++) {
      let r = ranks[i], c = 0;
      for (; c < n; c++) {
        if ((used & (1 << c)) === 0) {
          if (r === 0) break;
          r--;
        }
      }
      pos[i] = c;
      used |= 1 << c;
    }
  }

  lookup(cc) {
    const pos = this._pos, ori = this._ori, pIndex = this._pIndex;
    if (this.corner) {
      for (let i = 0; i < 8; i++) {
        const v = cc.ca[i] & 0xff;
        const t = pIndex[v & 7];
        if (t >= 0) { pos[t] = i; ori[t] = v >> 3; }
      }
    } else {
      for (let i = 0; i < 12; i++) {
        const v = cc.ea[i] & 0xff;
        const t = pIndex[v >> 1];
        if (t >= 0) { pos[t] = i; ori[t] = v & 1; }
      }
    }
    const d = this.dist[this.encode(pos, ori)];
    return d === 255 ? -1 : d;
  }
}

class Seek {
  constructor(cdb, edb) {
    this.cdb = cdb; this.edb = edb;
    this.path = new Int32Array(64);
    this.nodes = 0; this.exceeded = false; this.foundDepth = -1;
    this.stack = [];
  }
  h(cc) {
    let hh = 0;
    if (this.cdb) { const d = this.cdb.lookup(cc); if (d < 0) return -1; if (d > hh) hh = d; }
    if (this.edb) { const d = this.edb.lookup(cc); if (d < 0) return -1; if (d > hh) hh = d; }
    return hh;
  }
  dfs(cc, g, bound, lastFace) {
    this.nodes++;
    if (this.nodes > NODE_BUDGET) { this.exceeded = true; return false; }
    const hh = this.h(cc);
    if (hh < 0) return false;
    if (hh === 0) { this.foundDepth = g; return true; }
    if (g + hh > bound) return false;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (!allowedLast(lastFace, face)) continue;
      let nx = this.stack[g + 1];
      if (!nx) nx = this.stack[g + 1] = new CubieCube();
      CubieCube.CornMult(cc, CubieCube.moveCube[m], nx);
      CubieCube.EdgeMult(cc, CubieCube.moveCube[m], nx);
      this.path[g] = m;
      if (this.dfs(nx, g + 1, bound, face)) return true;
      if (this.exceeded) return false;
    }
    return false;
  }
}

function allowedLast(lastFace, face) {
  if (lastFace < 0) return true;
  if (face === lastFace) return false;
  const opp = (lastFace + 3) % 6;
  if (face === opp && face < lastFace) return false;
  return true;
}

function constraint3Solve(aFacelets, info, maxDepth) {
  const t0 = Date.now();
  try {
    ensureMoveTables();
    const { f, cdet, edet, cTpos, cTori, eTpos, eTori, kc, ke } = info;
    const cPieces = [], cPos = [], cOri = [];
    for (let p = 0; p < 8; p++) if (cTpos[p] >= 0) { cPieces.push(p); cPos.push(cTpos[p]); cOri.push(cTori[p]); }
    const ePieces = [], ePos = [], eOri = [];
    for (let p = 0; p < 12; p++) if (eTpos[p] >= 0) { ePieces.push(p); ePos.push(eTpos[p]); eOri.push(eTori[p]); }

    const cdb = kc > 0 ? new PDB(true, cPieces, cPos, cOri) : null;
    const edb = ke > 0 ? new PDB(false, ePieces, ePos, eOri) : null;
    const ccA = cubieFromFacelets(aFacelets);
    const seek = new Seek(cdb, edb);
    const h0 = seek.h(ccA);
    if (h0 < 0) return { ok: false, err: 'B 约束在魔方群中不可达（或约束彼此矛盾）' };
    if (h0 === 0) return { ok: true, moves: [], solver: 'constraint3' };
    const md = maxDepth > 0 ? maxDepth : 30;
    let foundDepth = -1;
    for (let bound = h0; bound <= md; bound++) {
      seek.nodes = 0; seek.exceeded = false;
      if (seek.dfs(ccA, 0, bound, -1)) { foundDepth = seek.foundDepth; break; }
      if (seek.exceeded) break;
    }
    if (foundDepth < 0) {
      return { ok: false, err: seek.exceeded
        ? '搜索节点超预算（约束太多/太松，PDB 启发式过弱）'
        : '在 maxDepth=' + md + ' 内未找到解' };
    }
    const moves = [];
    for (let i = 0; i < foundDepth; i++) moves.push(TOKENS[seek.path[i]]);
    if (!verifySolution(aFacelets, moves, info.t)) return { ok: false, err: '解未通过回放校验' };
    return { ok: true, moves, solver: 'constraint3' };
  } catch (e) {
    return { ok: false, err: e && e.message ? e.message : String(e) };
  }
}

// ------------------------------------------------------------- public entry

/**
 * 求解 A → 部分 B。
 * @returns {{ok:boolean, moves?:string[], len?:number, ms:number, solver?:string,
 *            err?:string, attempts?:Array}}
 */
export function solveABPartial(aFacelets, target, options = {}) {
  const t0 = Date.now();
  const maxDepth = options.maxDepth || 21;
  const budgetMs = options.enumBudgetMs || DEFAULT_BUDGET_MS;
  const attempts = [];
  let info;
  try {
    ensureSearchReady();
    info = analyzePartialTarget(target);
  } catch (e) {
    return { ok: false, err: e.message || String(e), ms: Date.now() - t0, attempts };
  }
  let free = 0;
  for (let c = 0; c < 8; c++) if (!info.cdet[c]) free++;
  for (let e = 0; e < 12; e++) if (!info.edet[e]) free++;
  const order = free <= ENUM_FIRST_MAX_FREE ? ['enum', 'constraint3'] : ['constraint3', 'enum'];
  for (const solver of order) {
    const t1 = Date.now();
    let r;
    if (solver === 'enum') r = solveEnum(aFacelets, info.t, free, maxDepth, budgetMs);
    else r = constraint3Solve(aFacelets, info, maxDepth);
    attempts.push({ solver, ms: Date.now() - t1, ok: !!r.ok, err: r.err });
    if (r.ok) return { ok: true, moves: r.moves, len: r.moves.length, ms: Date.now() - t0,
      solver: r.solver || solver, attempts };
  }
  return { ok: false, err: attempts.map(a => a.solver + '：' + a.err).join('；'),
    ms: Date.now() - t0, attempts };
}

export { TOKENS };
