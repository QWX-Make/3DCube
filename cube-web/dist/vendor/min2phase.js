/**
 * min2phase.js — faithful ES-module port of the Java min2phase solver
 * (min2phase/Search.java, CubieCube.java, CoordCube.java, Util.java, Tools.java).
 *
 * Behaviour matches `new Search().solution(facelets, 21, 100000000, 10000, 0)`.
 * Only solveFacelets() is exported; every other name is module private.
 *
 * Porting notes (numeric representation only, no algorithm changes):
 *  - Java int[]  -> Int32Array (pruning tables) / Uint16Array (Java `char`) /
 *                   Uint8Array (Java `byte`; values are always in range) /
 *                   plain arrays of numbers where a Java `int[][]` is used.
 *  - Java long   -> number where the value fits in 53 bits (all coordinates,
 *                   the selfSymmetry mask, probe counters).
 *  - The only value that does NOT fit in a double is Util's permutation
 *    constant 0xFEDCBA9876543210L (~1.8e19 > 2^53). It is used only as a table
 *    of nibbles 0..15 from which entries are removed; the port keeps that
 *    nibble list explicitly. Only nibbles 0..11 are ever read and the 64-bit
 *    update only ever moves entries downwards, so this is bit-for-bit
 *    equivalent at every readable position (see setNPerm/getNPerm).
 *  - Java int overflow is reproduced exactly: Int32Array stores wrap like Java
 *    int, and JS bitwise operators coerce to int32 like Java int arithmetic
 *    (e.g. (depth + 1) * 0x11111111 ^ 0xffffffff).
 *  - Java allows a field and a method with the same name (`solution`); JS does
 *    not, so the internal field is called `sol` here. No behaviour change.
 */

/* ====================================================================== */
/* Constants (Search / CoordCube / Util)                                  */
/* ====================================================================== */

const USE_TWIST_FLIP_PRUN = true;

// Options for research purpose.
const MAX_PRE_MOVES = 20;
const TRY_INVERSE = true;
const TRY_THREE_AXES = true;

const USE_COMBP_PRUN = USE_TWIST_FLIP_PRUN;
const USE_CONJ_PRUN = USE_TWIST_FLIP_PRUN;
const MIN_P1LENGTH_PRE = 7;
const MAX_DEPTH2 = 12;

// Verbose masks (Search).
const USE_SEPARATOR = 0x1;
const INVERSE_SOLUTION = 0x2;
const APPEND_LENGTH = 0x4;
const OPTIMAL_SOLUTION = 0x8;

// CoordCube.
const N_MOVES = 18;
const N_MOVES2 = 10;
const N_SLICE = 495;
const N_TWIST = 2187;
const N_TWIST_SYM = 324;
const N_FLIP = 2048;
const N_FLIP_SYM = 336;
const N_PERM = 40320;
const N_PERM_SYM = 2768;
const N_MPERM = 24;
const N_COMB = USE_COMBP_PRUN ? 140 : 70;
const P2_PARITY_MOVE = USE_COMBP_PRUN ? 0xA5 : 0;

// CubieCube.
const SYM_E2C_MAGIC = 0x00DDDD00;

const MOD48 = 281474976710656; // 2^48

/* ====================================================================== */
/* Util                                                                   */
/* ====================================================================== */

// cornerFacelet[8][3] / edgeFacelet[12][2] (facelet indices 0..53, URFDLB).
const cornerFacelet = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const edgeFacelet = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];

// faceOf[i] = i / 9 (integer division, like cornerFacelet[j][1] / 9).
const faceOf = new Uint8Array(54);
for (let i = 0; i < 54; i++) {
  faceOf[i] = (i / 9) | 0;
}

const Cnk = [];
for (let i = 0; i < 13; i++) {
  Cnk.push(new Int32Array(13));
}

const move2str = [
  'U ', 'U2', "U'", 'R ', 'R2', "R'", 'F ', 'F2', "F'",
  'D ', 'D2', "D'", 'L ', 'L2', "L'", 'B ', 'B2', "B'",
];

const ud2std = new Int32Array([0, 1, 2, 4, 7, 9, 10, 11, 13, 16, 3, 5, 6, 8, 12, 14, 15, 17]);
const std2ud = new Int32Array(18);
const ckmv2bit = new Int32Array(11);

function initUtilStatics() {
  for (let i = 0; i < 18; i++) {
    std2ud[ud2std[i]] = i;
  }
  for (let i = 0; i < 10; i++) {
    const ix = (ud2std[i] / 3) | 0;
    ckmv2bit[i] = 0;
    for (let j = 0; j < 10; j++) {
      const jx = (ud2std[j] / 3) | 0;
      ckmv2bit[i] |= ((ix === jx) || ((ix % 3 === jx % 3) && (ix >= jx)) ? 1 : 0) << j;
    }
  }
  ckmv2bit[10] = 0;
  for (let i = 0; i < 13; i++) {
    Cnk[i][0] = Cnk[i][i] = 1;
    for (let j = 1; j < i; j++) {
      Cnk[i][j] = Cnk[i - 1][j - 1] + Cnk[i - 1][j];
    }
  }
}
initUtilStatics();

// getNParity
function getNParity(idx, n) {
  let p = 0;
  for (let i = n - 2; i >= 0; i--) {
    p ^= idx % (n - i);
    idx = Math.floor(idx / (n - i));
  }
  return p & 1;
}

// setVal / getVal (coordinate element <-> byte)
function setVal(val0, val, isEdge) {
  return isEdge ? (val << 1 | val0 & 1) : (val | val0 & ~7);
}

function getVal(val0, isEdge) {
  return isEdge ? val0 >> 1 : val0 & 7;
}

// Scratch nibble list shared by setNPerm/getNPerm (single threaded and
// non-reentrant, exactly like the Java static methods).
const _permNibbles = new Uint8Array(16);
const _nibInit = new Uint8Array(16);
for (let i = 0; i < 16; i++) {
  _nibInit[i] = i;
}

/**
 * Util.setNPerm. Java:
 *     long val = 0xFEDCBA9876543210L;      // nibble k holds value k
 *     extract = extract << 4 | idx % p;
 *     arr[i] = setVal(arr[i], (int)(val >> v & 0xf), isEdge);
 *     long m = (1L << v) - 1;
 *     val = val & m | val >> 4 & ~m;       // drop nibble v/4, shift rest down
 * The nibble list is kept explicitly here (see header note).
 */
function setNPerm(arr, idx, n, isEdge) {
  let extract = 0;
  for (let p = 2; p <= n; p++) {
    extract = extract * 16 + (idx % p);
    idx = Math.floor(idx / p);
  }
  _permNibbles.set(_nibInit);
  for (let i = 0; i < n - 1; i++) {
    const v = extract % 16;
    extract = Math.floor(extract / 16);
    const val = _permNibbles[v];
    for (let k = v; k < 15; k++) {
      _permNibbles[k] = _permNibbles[k + 1];
    }
    arr[i] = setVal(arr[i], val, isEdge);
  }
  arr[n - 1] = setVal(arr[n - 1], _permNibbles[0], isEdge);
}
/**
 * Util.getNPerm. Java:
 *     long val = 0xFEDCBA9876543210L;
 *     idx = (n - i) * idx + (int)(val >> v & 0xf);
 *     val -= 0x1111111111111110L << v;   // decrement nibbles above v/4
 * Again kept as an explicit nibble list. For a valid permutation the nibble
 * just above the read position is >= 1, so the 64-bit subtraction never
 * borrows across nibbles; decrementing is exact.
 */
function getNPerm(arr, n, isEdge) {
  let idx = 0;
  _permNibbles.set(_nibInit);
  for (let i = 0; i < n - 1; i++) {
    const p = getVal(arr[i], isEdge);
    idx = (n - i) * idx + _permNibbles[p];
    for (let k = p + 1; k < 16; k++) {
      _permNibbles[k]--;
    }
  }
  return idx;
}

function getComb(arr, mask, isEdge) {
  const end = arr.length - 1;
  let idxC = 0;
  let r = 4;
  for (let i = end; i >= 0; i--) {
    const perm = getVal(arr[i], isEdge);
    if ((perm & 0xc) === mask) {
      idxC += Cnk[i][r--];
    }
  }
  return idxC;
}

function setComb(arr, idxC, mask, isEdge) {
  const end = arr.length - 1;
  let r = 4;
  let fill = end;
  for (let i = end; i >= 0; i--) {
    if (idxC >= Cnk[i][r]) {
      idxC -= Cnk[i][r--];
      arr[i] = setVal(arr[i], r | mask, isEdge);
    } else {
      if ((fill & 0xc) === mask) {
        fill -= 4;
      }
      arr[i] = setVal(arr[i], fill--, isEdge);
    }
  }
}

// Util.toCubieCube
function toCubieCube(f, ccRet) {
  for (let i = 0; i < 8; i++) {
    ccRet.ca[i] = 0;
  }
  for (let i = 0; i < 12; i++) {
    ccRet.ea[i] = 0;
  }
  for (let i = 0; i < 8; i++) {
    let ori;
    for (ori = 0; ori < 3; ori++) {
      if (f[cornerFacelet[i][ori]] === 0 || f[cornerFacelet[i][ori]] === 3) {
        break;
      }
    }
    const col1 = f[cornerFacelet[i][(ori + 1) % 3]];
    const col2 = f[cornerFacelet[i][(ori + 2) % 3]];
    for (let j = 0; j < 8; j++) {
      if (col1 === faceOf[cornerFacelet[j][1]] && col2 === faceOf[cornerFacelet[j][2]]) {
        ccRet.ca[i] = ori % 3 << 3 | j;
        break;
      }
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      if (f[edgeFacelet[i][0]] === faceOf[edgeFacelet[j][0]]
          && f[edgeFacelet[i][1]] === faceOf[edgeFacelet[j][1]]) {
        ccRet.ea[i] = j << 1;
        break;
      }
      if (f[edgeFacelet[i][0]] === faceOf[edgeFacelet[j][1]]
          && f[edgeFacelet[i][1]] === faceOf[edgeFacelet[j][0]]) {
        ccRet.ea[i] = j << 1 | 1;
        break;
      }
    }
  }
}

// Util.toFaceCube (kept for completeness; not needed by solveFacelets)
function toFaceCube(cc) {
  const f = new Array(54);
  const ts = ['U', 'R', 'F', 'D', 'L', 'B'];
  for (let i = 0; i < 54; i++) {
    f[i] = ts[(i / 9) | 0];
  }
  for (let c = 0; c < 8; c++) {
    const j = cc.ca[c] & 0x7;
    const ori = cc.ca[c] >> 3;
    for (let n = 0; n < 3; n++) {
      f[cornerFacelet[c][(n + ori) % 3]] = ts[faceOf[cornerFacelet[j][n]]];
    }
  }
  for (let e = 0; e < 12; e++) {
    const j = cc.ea[e] >> 1;
    const ori = cc.ea[e] & 1;
    for (let n = 0; n < 2; n++) {
      f[edgeFacelet[e][(n + ori) % 2]] = ts[faceOf[edgeFacelet[j][n]]];
    }
  }
  return f.join('');
}

// Util.Solution
class Solution {
  constructor() {
    this.length = 0;
    this.depth1 = 0;
    this.verbose = 0;
    this.urfIdx = 0;
    this.moves = new Int32Array(31);
  }

  setArgs(verbose, urfIdx, depth1) {
    this.verbose = verbose;
    this.urfIdx = urfIdx;
    this.depth1 = depth1;
  }

  appendSolMove(curMove) {
    if (this.length === 0) {
      this.moves[this.length++] = curMove;
      return;
    }
    const axisCur = (curMove / 3) | 0;
    const axisLast = (this.moves[this.length - 1] / 3) | 0;
    if (axisCur === axisLast) {
      const pow = (curMove % 3 + this.moves[this.length - 1] % 3 + 1) % 4;
      if (pow === 3) {
        this.length--;
      } else {
        this.moves[this.length - 1] = axisCur * 3 + pow;
      }
      return;
    }
    if (this.length > 1
        && axisCur % 3 === axisLast % 3
        && axisCur === ((this.moves[this.length - 2] / 3) | 0)) {
      const pow = (curMove % 3 + this.moves[this.length - 2] % 3 + 1) % 4;
      if (pow === 3) {
        this.moves[this.length - 2] = this.moves[this.length - 1];
        this.length--;
      } else {
        this.moves[this.length - 2] = axisCur * 3 + pow;
      }
      return;
    }
    this.moves[this.length++] = curMove;
  }

  toString() {
    let sb = '';
    const urf = (this.verbose & INVERSE_SOLUTION) !== 0 ? (this.urfIdx + 3) % 6 : this.urfIdx;
    if (urf < 3) {
      for (let s = 0; s < this.length; s++) {
        if ((this.verbose & USE_SEPARATOR) !== 0 && s === this.depth1) {
          sb += '.  ';
        }
        sb += move2str[CubieCube.urfMove[urf][this.moves[s]]] + ' ';
      }
    } else {
      for (let s = this.length - 1; s >= 0; s--) {
        sb += move2str[CubieCube.urfMove[urf][this.moves[s]]] + ' ';
        if ((this.verbose & USE_SEPARATOR) !== 0 && s === this.depth1) {
          sb += '.  ';
        }
      }
    }
    if ((this.verbose & APPEND_LENGTH) !== 0) {
      sb += '(' + this.length + 'f)';
    }
    return sb;
  }
}

/* ====================================================================== */
/* CubieCube                                                              */
/* ====================================================================== */

class CubieCube {
  constructor(cperm, twist, eperm, flip) {
    // Java field initializers: a fresh CubieCube is the SOLVED cube
    //     byte[] ca = {0, 1, 2, 3, 4, 5, 6, 7};
    //     byte[] ea = {0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22};
    this.ca = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
    this.ea = new Uint8Array([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]);
    this.temps = null;
    if (cperm instanceof CubieCube) {
      this.copy(cperm);
    } else if (cperm !== undefined) {
      this.setCPerm(cperm);
      this.setTwist(twist);
      setNPerm(this.ea, eperm, 12, true);
      this.setFlip(flip);
    }
  }

  copy(c) {
    for (let i = 0; i < 8; i++) {
      this.ca[i] = c.ca[i];
    }
    for (let i = 0; i < 12; i++) {
      this.ea[i] = c.ea[i];
    }
  }

  invCubieCube() {
    if (this.temps === null) {
      this.temps = new CubieCube();
    }
    for (let edge = 0; edge < 12; edge++) {
      this.temps.ea[this.ea[edge] >> 1] = edge << 1 | this.ea[edge] & 1;
    }
    for (let corn = 0; corn < 8; corn++) {
      this.temps.ca[this.ca[corn] & 0x7] = corn | 0x20 >> (this.ca[corn] >> 3) & 0x18;
    }
    this.copy(this.temps);
  }

  // prod = a * b, Corner Only.
  static CornMult(a, b, prod) {
    for (let corn = 0; corn < 8; corn++) {
      const oriA = a.ca[b.ca[corn] & 7] >> 3;
      const oriB = b.ca[corn] >> 3;
      prod.ca[corn] = a.ca[b.ca[corn] & 7] & 7 | (oriA + oriB) % 3 << 3;
    }
  }

  // prod = a * b, Corner Only. With mirrored cases considered
  static CornMultFull(a, b, prod) {
    for (let corn = 0; corn < 8; corn++) {
      const oriA = a.ca[b.ca[corn] & 7] >> 3;
      const oriB = b.ca[corn] >> 3;
      let ori = oriA + ((oriA < 3) ? oriB : 6 - oriB);
      ori = ori % 3 + ((oriA < 3) === (oriB < 3) ? 0 : 3);
      prod.ca[corn] = a.ca[b.ca[corn] & 7] & 7 | ori << 3;
    }
  }

  // prod = a * b, Edge Only.
  static EdgeMult(a, b, prod) {
    for (let ed = 0; ed < 12; ed++) {
      prod.ea[ed] = a.ea[b.ea[ed] >> 1] ^ (b.ea[ed] & 1);
    }
  }

  // b = S_idx^-1 * a * S_idx, Corner Only.
  static CornConjugate(a, idx, b) {
    const sinv = CubieCube.CubeSym[CubieCube.SymMultInv[0][idx]];
    const s = CubieCube.CubeSym[idx];
    for (let corn = 0; corn < 8; corn++) {
      const oriA = sinv.ca[a.ca[s.ca[corn] & 7] & 7] >> 3;
      const oriB = a.ca[s.ca[corn] & 7] >> 3;
      const ori = (oriA < 3) ? oriB : (3 - oriB) % 3;
      b.ca[corn] = sinv.ca[a.ca[s.ca[corn] & 7] & 7] & 7 | ori << 3;
    }
  }

  // b = S_idx^-1 * a * S_idx, Edge Only.
  static EdgeConjugate(a, idx, b) {
    const sinv = CubieCube.CubeSym[CubieCube.SymMultInv[0][idx]];
    const s = CubieCube.CubeSym[idx];
    for (let ed = 0; ed < 12; ed++) {
      b.ea[ed] = sinv.ea[a.ea[s.ea[ed] >> 1] >> 1]
                 ^ (a.ea[s.ea[ed] >> 1] & 1) ^ (s.ea[ed] & 1);
    }
  }

  static getPermSymInv(idx, sym, isCorner) {
    let idxi = CubieCube.PermInvEdgeSym[idx];
    if (isCorner) {
      idxi = ESym2CSym(idxi);
    }
    return idxi & 0xfff0 | CubieCube.SymMult[idxi & 0xf][sym];
  }

  static getSkipMoves(ssym) {
    // Pure function of ssym; memoised because phase1 calls it at every node.
    if (ssym < 65536) {
      if (CubieCube._skipSeen[ssym]) {
        return CubieCube._skipMoves[ssym];
      }
      const v = CubieCube._computeSkipMoves(ssym);
      CubieCube._skipMoves[ssym] = v;
      CubieCube._skipSeen[ssym] = 1;
      return v;
    }
    return CubieCube._computeSkipMoves(ssym);
  }

  static _computeSkipMoves(ssym) {
    let ret = 0;
    for (let i = 1; (ssym = Math.floor(ssym / 2)) !== 0; i++) {
      if (ssym % 2 === 1) {
        ret |= CubieCube.firstMoveSym[i];
      }
    }
    return ret;
  }

  // this = S_urf^-1 * this * S_urf.
  URFConjugate() {
    if (this.temps === null) {
      this.temps = new CubieCube();
    }
    CubieCube.CornMult(CubieCube.urf2, this, this.temps);
    CubieCube.CornMult(this.temps, CubieCube.urf1, this);
    CubieCube.EdgeMult(CubieCube.urf2, this, this.temps);
    CubieCube.EdgeMult(this.temps, CubieCube.urf1, this);
  }

  // ++++++++++++++++++++ Phase 1 Coordnates ++++++++++++++++++++

  getFlip() {
    let idx = 0;
    for (let i = 0; i < 11; i++) {
      idx = idx << 1 | this.ea[i] & 1;
    }
    return idx;
  }

  setFlip(idx) {
    let parity = 0;
    let val;
    for (let i = 10; i >= 0; i--, idx = idx >> 1) {
      parity ^= (val = idx & 1);
      this.ea[i] = this.ea[i] & ~1 | val;
    }
    this.ea[11] = this.ea[11] & ~1 | parity;
  }

  getFlipSym() {
    return CubieCube.FlipR2S[this.getFlip()];
  }

  getTwist() {
    let idx = 0;
    for (let i = 0; i < 7; i++) {
      idx += (idx << 1) + (this.ca[i] >> 3);
    }
    return idx;
  }

  setTwist(idx) {
    let twst = 15;
    for (let i = 6; i >= 0; i--, idx = Math.floor(idx / 3)) {
      const val = idx % 3;
      twst -= val;
      this.ca[i] = this.ca[i] & 0x7 | val << 3;
    }
    this.ca[7] = this.ca[7] & 0x7 | (twst % 3) << 3;
  }

  getTwistSym() {
    return CubieCube.TwistR2S[this.getTwist()];
  }

  getUDSlice() {
    return 494 - getComb(this.ea, 8, true);
  }

  setUDSlice(idx) {
    setComb(this.ea, 494 - idx, 8, true);
  }

  // ++++++++++++++++++++ Phase 2 Coordnates ++++++++++++++++++++

  getCPerm() {
    return getNPerm(this.ca, 8, false);
  }

  setCPerm(idx) {
    setNPerm(this.ca, idx, 8, false);
  }

  getCPermSym() {
    return ESym2CSym(CubieCube.EPermR2S[this.getCPerm()]);
  }

  getEPerm() {
    return getNPerm(this.ea, 8, true);
  }

  setEPerm(idx) {
    setNPerm(this.ea, idx, 8, true);
  }

  getEPermSym() {
    return CubieCube.EPermR2S[this.getEPerm()];
  }

  getMPerm() {
    return getNPerm(this.ea, 12, true) % 24;
  }

  setMPerm(idx) {
    setNPerm(this.ea, idx, 12, true);
  }

  getCComb() {
    return getComb(this.ca, 0, false);
  }

  setCComb(idx) {
    setComb(this.ca, idx, 0, false);
  }

  /**
   * 0: Cube is solvable
   * -2: Not all 12 edges exist exactly once
   * -3: Flip error: One edge has to be flipped
   * -4: Not all corners exist exactly once
   * -5: Twist error: One corner has to be twisted
   * -6: Parity error
   */
  verify() {
    let sum = 0;
    let edgeMask = 0;
    for (let e = 0; e < 12; e++) {
      edgeMask |= 1 << (this.ea[e] >> 1);
      sum ^= this.ea[e] & 1;
    }
    if (edgeMask !== 0xfff) {
      return -2; // missing edges
    }
    if (sum !== 0) {
      return -3;
    }
    let cornMask = 0;
    sum = 0;
    for (let c = 0; c < 8; c++) {
      cornMask |= 1 << (this.ca[c] & 7);
      sum += this.ca[c] >> 3;
    }
    if (cornMask !== 0xff) {
      return -4; // missing corners
    }
    if (sum % 3 !== 0) {
      return -5; // twisted corner
    }
    if ((getNParity(getNPerm(this.ea, 12, true), 12) ^ getNParity(this.getCPerm(), 8)) !== 0) {
      return -6; // parity error
    }
    return 0; // cube ok
  }

  selfSymmetry() {
    const c = new CubieCube(this);
    const d = new CubieCube();
    const cperm = c.getCPermSym() >> 4;
    let sym = 0n;
    for (let urfInv = 0; urfInv < 6; urfInv++) {
      const cpermx = c.getCPermSym() >> 4;
      if (cperm === cpermx) {
        for (let i = 0; i < 16; i++) {
          CubieCube.CornConjugate(c, CubieCube.SymMultInv[0][i], d);
          if (eqArr(d.ca, this.ca)) {
            CubieCube.EdgeConjugate(c, CubieCube.SymMultInv[0][i], d);
            if (eqArr(d.ea, this.ea)) {
              sym |= 1n << BigInt(Math.min(urfInv << 4 | i, 48));
            }
          }
        }
      }
      c.URFConjugate();
      if (urfInv % 3 === 2) {
        c.invCubieCube();
      }
    }
    return Number(sym);
  }
}

function eqArr(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

// ESym2CSym
function ESym2CSym(idx) {
  return idx ^ ((SYM_E2C_MAGIC >> ((idx & 0xf) << 1)) & 3);
}

/* ---- CubieCube static tables (order matches the Java class) ---- */
CubieCube.CubeSym = new Array(16);
CubieCube.moveCube = new Array(18);
CubieCube.moveCubeSym = new Array(18).fill(0);
CubieCube.firstMoveSym = new Int32Array(48);
CubieCube._skipMoves = new Int32Array(65536);   // memo for getSkipMoves (ssym < 2^16)
CubieCube._skipSeen = new Uint8Array(65536);

CubieCube.SymMult = [];
CubieCube.SymMultInv = [];
for (let i = 0; i < 16; i++) {
  CubieCube.SymMult.push(new Int32Array(16));
  CubieCube.SymMultInv.push(new Int32Array(16));
}
CubieCube.SymMove = [];
CubieCube.SymMoveUD = [];
for (let i = 0; i < 16; i++) {
  CubieCube.SymMove.push(new Int32Array(18));
  CubieCube.SymMoveUD.push(new Int32Array(18));
}
CubieCube.Sym8Move = new Int32Array(8 * 18);

CubieCube.FlipS2R = new Uint16Array(N_FLIP_SYM);
CubieCube.TwistS2R = new Uint16Array(N_TWIST_SYM);
CubieCube.EPermS2R = new Uint16Array(N_PERM_SYM);
CubieCube.Perm2CombP = new Uint8Array(N_PERM_SYM);
CubieCube.PermInvEdgeSym = new Uint16Array(N_PERM_SYM);
CubieCube.MPermInv = new Uint8Array(N_MPERM);

CubieCube.FlipR2S = new Uint16Array(N_FLIP);
CubieCube.TwistR2S = new Uint16Array(N_TWIST);
CubieCube.EPermR2S = new Uint16Array(N_PERM);
CubieCube.FlipS2RF = USE_TWIST_FLIP_PRUN ? new Uint16Array(N_FLIP_SYM * 8) : null;

CubieCube.SymStateTwist = new Uint16Array(N_TWIST_SYM);
CubieCube.SymStateFlip = new Uint16Array(N_FLIP_SYM);
CubieCube.SymStatePerm = new Uint16Array(N_PERM_SYM);

CubieCube.urfMove = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17],
  [6, 7, 8, 0, 1, 2, 3, 4, 5, 15, 16, 17, 9, 10, 11, 12, 13, 14],
  [3, 4, 5, 6, 7, 8, 0, 1, 2, 12, 13, 14, 15, 16, 17, 9, 10, 11],
  [2, 1, 0, 5, 4, 3, 8, 7, 6, 11, 10, 9, 14, 13, 12, 17, 16, 15],
  [8, 7, 6, 2, 1, 0, 5, 4, 3, 17, 16, 15, 11, 10, 9, 14, 13, 12],
  [5, 4, 3, 8, 7, 6, 2, 1, 0, 14, 13, 12, 17, 16, 15, 11, 10, 9],
].map(row => new Int8Array(row));

CubieCube.urf1 = new CubieCube(2531, 1373, 67026819, 1367);
CubieCube.urf2 = new CubieCube(2089, 1906, 322752913, 2040);

/* ---- CubieCube initialization (Java static block) ---- */

function initMove() {
  CubieCube.moveCube[0] = new CubieCube(15120, 0, 119750400, 0);
  CubieCube.moveCube[3] = new CubieCube(21021, 1494, 323403417, 0);
  CubieCube.moveCube[6] = new CubieCube(8064, 1236, 29441808, 550);
  CubieCube.moveCube[9] = new CubieCube(9, 0, 5880, 0);
  CubieCube.moveCube[12] = new CubieCube(1230, 412, 2949660, 0);
  CubieCube.moveCube[15] = new CubieCube(224, 137, 328552, 137);
  for (let a = 0; a < 18; a += 3) {
    for (let p = 0; p < 2; p++) {
      CubieCube.moveCube[a + p + 1] = new CubieCube();
      CubieCube.EdgeMult(CubieCube.moveCube[a + p], CubieCube.moveCube[a], CubieCube.moveCube[a + p + 1]);
      CubieCube.CornMult(CubieCube.moveCube[a + p], CubieCube.moveCube[a], CubieCube.moveCube[a + p + 1]);
    }
  }
}

function initSym() {
  let c = new CubieCube();
  let d = new CubieCube();
  let t;
  const f2 = new CubieCube(28783, 0, 259268407, 0);
  const u4 = new CubieCube(15138, 0, 119765538, 7);
  const lr2 = new CubieCube(5167, 0, 83473207, 0);
  for (let i = 0; i < 8; i++) {
    lr2.ca[i] |= 3 << 3;
  }

  for (let i = 0; i < 16; i++) {
    CubieCube.CubeSym[i] = new CubieCube(c);
    CubieCube.CornMultFull(c, u4, d);
    CubieCube.EdgeMult(c, u4, d);
    t = d; d = c; c = t;
    if (i % 4 === 3) {
      CubieCube.CornMultFull(c, lr2, d);
      CubieCube.EdgeMult(c, lr2, d);
      t = d; d = c; c = t;
    }
    if (i % 8 === 7) {
      CubieCube.CornMultFull(c, f2, d);
      CubieCube.EdgeMult(c, f2, d);
      t = d; d = c; c = t;
    }
  }
  for (let i = 0; i < 16; i++) {
    for (let j = 0; j < 16; j++) {
      CubieCube.CornMultFull(CubieCube.CubeSym[i], CubieCube.CubeSym[j], c);
      for (let k = 0; k < 16; k++) {
        if (eqArr(CubieCube.CubeSym[k].ca, c.ca)) {
          CubieCube.SymMult[i][j] = k;
          CubieCube.SymMultInv[k][j] = i;
          break;
        }
      }
    }
  }
  for (let j = 0; j < 18; j++) {
    for (let s = 0; s < 16; s++) {
      CubieCube.CornConjugate(CubieCube.moveCube[j], CubieCube.SymMultInv[0][s], c);
      for (let m = 0; m < 18; m++) {
        if (eqArr(CubieCube.moveCube[m].ca, c.ca)) {
          CubieCube.SymMove[s][j] = m;
          CubieCube.SymMoveUD[s][std2ud[j]] = std2ud[m];
          break;
        }
      }
      if (s % 2 === 0) {
        CubieCube.Sym8Move[j << 3 | s >> 1] = CubieCube.SymMove[s][j];
      }
    }
  }
  for (let i = 0; i < 18; i++) {
    CubieCube.moveCubeSym[i] = CubieCube.moveCube[i].selfSymmetry();
    let j = i;
    for (let s = 0; s < 48; s++) {
      if (CubieCube.SymMove[s % 16][j] < i) {
        CubieCube.firstMoveSym[s] |= 1 << i;
      }
      if (s % 16 === 15) {
        j = CubieCube.urfMove[2][j];
      }
    }
  }
}

let cubieInitDone = false;
function ensureCubieInit() {
  if (cubieInitDone) {
    return;
  }
  cubieInitDone = true;
  initMove();
  initSym();
}

function initSym2Raw(N_RAW, Sym2Raw, Raw2Sym, SymState, coord) {
  const c = new CubieCube();
  const d = new CubieCube();
  let count = 0;
  let idx = 0;
  const sym_inc = coord >= 2 ? 1 : 2;
  const isEdge = coord !== 1;

  for (let i = 0; i < N_RAW; i++) {
    if (Raw2Sym[i] !== 0) {
      continue;
    }
    switch (coord) {
      case 0: c.setFlip(i); break;
      case 1: c.setTwist(i); break;
      case 2: c.setEPerm(i); break;
    }
    for (let s = 0; s < 16; s += sym_inc) {
      if (isEdge) {
        CubieCube.EdgeConjugate(c, s, d);
      } else {
        CubieCube.CornConjugate(c, s, d);
      }
      switch (coord) {
        case 0: idx = d.getFlip(); break;
        case 1: idx = d.getTwist(); break;
        case 2: idx = d.getEPerm(); break;
      }
      if (coord === 0 && USE_TWIST_FLIP_PRUN) {
        CubieCube.FlipS2RF[count << 3 | s >> 1] = idx;
      }
      if (idx === i) {
        SymState[count] |= 1 << Math.floor(s / sym_inc);
      }
      const symIdx = Math.floor((count << 4 | s) / sym_inc);
      Raw2Sym[idx] = symIdx;
    }
    Sym2Raw[count++] = i;
  }
  return count;
}

function initFlipSym2Raw() {
  initSym2Raw(N_FLIP, CubieCube.FlipS2R, CubieCube.FlipR2S,
    CubieCube.SymStateFlip, 0);
}

function initTwistSym2Raw() {
  initSym2Raw(N_TWIST, CubieCube.TwistS2R, CubieCube.TwistR2S,
    CubieCube.SymStateTwist, 1);
}

function initPermSym2Raw() {
  initSym2Raw(N_PERM, CubieCube.EPermS2R, CubieCube.EPermR2S,
    CubieCube.SymStatePerm, 2);
  const cc = new CubieCube();
  for (let i = 0; i < N_PERM_SYM; i++) {
    cc.setEPerm(CubieCube.EPermS2R[i]);
    CubieCube.Perm2CombP[i] = getComb(cc.ea, 0, true)
      + (USE_COMBP_PRUN ? getNParity(CubieCube.EPermS2R[i], 8) * 70 : 0);
    cc.invCubieCube();
    CubieCube.PermInvEdgeSym[i] = cc.getEPermSym();
  }
  for (let i = 0; i < N_MPERM; i++) {
    cc.setMPerm(i);
    cc.invCubieCube();
    CubieCube.MPermInv[i] = cc.getMPerm();
  }
}

/* ====================================================================== */
/* CoordCube                                                              */
/* ====================================================================== */

function tableU16(rows, cols) {
  const t = new Array(rows);
  for (let i = 0; i < rows; i++) {
    t[i] = new Uint16Array(cols);
  }
  return t;
}

function tableU8(rows, cols) {
  const t = new Array(rows);
  for (let i = 0; i < rows; i++) {
    t[i] = new Uint8Array(cols);
  }
  return t;
}

// Scratch cube for CoordCube.setWithPrun's conjunction (not reentrant).
let _conjScratch = null;

class CoordCube {
  constructor() {
    this.twist = 0;
    this.tsym = 0;
    this.flip = 0;
    this.fsym = 0;
    this.slice = 0;
    this.prun = 0;
    this.twistc = 0;
    this.flipc = 0;
  }

  static init(fullInit) {
    ensureCubieInit();
    if (CoordCube.initLevel === 2 || CoordCube.initLevel === 1 && !fullInit) {
      return;
    }
    if (CoordCube.initLevel === 0) {
      initPermSym2Raw();
      CoordCube.initCPermMove();
      CoordCube.initEPermMove();
      CoordCube.initMPermMoveConj();
      CoordCube.initCombPMoveConj();

      initFlipSym2Raw();
      initTwistSym2Raw();
      CoordCube.initFlipMove();
      CoordCube.initTwistMove();
      CoordCube.initUDSliceMoveConj();
    }
    CoordCube.initMCPermPrun(fullInit);
    CoordCube.initPermCombPPrun(fullInit);
    CoordCube.initSliceTwistPrun(fullInit);
    CoordCube.initSliceFlipPrun(fullInit);
    if (USE_TWIST_FLIP_PRUN) {
      CoordCube.initTwistFlipPrun(fullInit);
    }
    CoordCube.initLevel = fullInit ? 2 : 1;
  }

  static setPruning(table, index, value) {
    table[index >> 3] ^= value << (index << 2);
  }

  static getPruning(table, index) {
    return table[index >> 3] >> (index << 2) & 0xf;
  }

  static initUDSliceMoveConj() {
    const c = new CubieCube();
    const d = new CubieCube();
    for (let i = 0; i < N_SLICE; i++) {
      c.setUDSlice(i);
      for (let j = 0; j < N_MOVES; j += 3) {
        CubieCube.EdgeMult(c, CubieCube.moveCube[j], d);
        CoordCube.UDSliceMove[i][j] = d.getUDSlice();
      }
      for (let j = 0; j < 16; j += 2) {
        CubieCube.EdgeConjugate(c, CubieCube.SymMultInv[0][j], d);
        CoordCube.UDSliceConj[i][j >> 1] = d.getUDSlice();
      }
    }
    for (let i = 0; i < N_SLICE; i++) {
      for (let j = 0; j < N_MOVES; j += 3) {
        let udslice = CoordCube.UDSliceMove[i][j];
        for (let k = 1; k < 3; k++) {
          udslice = CoordCube.UDSliceMove[udslice][j];
          CoordCube.UDSliceMove[i][j + k] = udslice;
        }
      }
    }
  }

  static initFlipMove() {
    const c = new CubieCube();
    const d = new CubieCube();
    for (let i = 0; i < N_FLIP_SYM; i++) {
      c.setFlip(CubieCube.FlipS2R[i]);
      for (let j = 0; j < N_MOVES; j++) {
        CubieCube.EdgeMult(c, CubieCube.moveCube[j], d);
        CoordCube.FlipMove[i][j] = d.getFlipSym();
      }
    }
  }

  static initTwistMove() {
    const c = new CubieCube();
    const d = new CubieCube();
    for (let i = 0; i < N_TWIST_SYM; i++) {
      c.setTwist(CubieCube.TwistS2R[i]);
      for (let j = 0; j < N_MOVES; j++) {
        CubieCube.CornMult(c, CubieCube.moveCube[j], d);
        CoordCube.TwistMove[i][j] = d.getTwistSym();
      }
    }
  }

  static initCPermMove() {
    const c = new CubieCube();
    const d = new CubieCube();
    for (let i = 0; i < N_PERM_SYM; i++) {
      c.setCPerm(CubieCube.EPermS2R[i]);
      for (let j = 0; j < N_MOVES2; j++) {
        CubieCube.CornMult(c, CubieCube.moveCube[ud2std[j]], d);
        CoordCube.CPermMove[i][j] = d.getCPermSym();
      }
    }
  }

  static initEPermMove() {
    const c = new CubieCube();
    const d = new CubieCube();
    for (let i = 0; i < N_PERM_SYM; i++) {
      c.setEPerm(CubieCube.EPermS2R[i]);
      for (let j = 0; j < N_MOVES2; j++) {
        CubieCube.EdgeMult(c, CubieCube.moveCube[ud2std[j]], d);
        CoordCube.EPermMove[i][j] = d.getEPermSym();
      }
    }
  }

  static initMPermMoveConj() {
    const c = new CubieCube();
    const d = new CubieCube();
    for (let i = 0; i < N_MPERM; i++) {
      c.setMPerm(i);
      for (let j = 0; j < N_MOVES2; j++) {
        CubieCube.EdgeMult(c, CubieCube.moveCube[ud2std[j]], d);
        CoordCube.MPermMove[i][j] = d.getMPerm();
      }
      for (let j = 0; j < 16; j++) {
        CubieCube.EdgeConjugate(c, CubieCube.SymMultInv[0][j], d);
        CoordCube.MPermConj[i][j] = d.getMPerm();
      }
    }
  }

  static initCombPMoveConj() {
    const c = new CubieCube();
    const d = new CubieCube();
    CoordCube.CCombPMove = tableU8(N_COMB, N_MOVES2);
    for (let i = 0; i < N_COMB; i++) {
      c.setCComb(i % 70);
      for (let j = 0; j < N_MOVES2; j++) {
        CubieCube.CornMult(c, CubieCube.moveCube[ud2std[j]], d);
        CoordCube.CCombPMove[i][j] = d.getCComb()
          + 70 * ((P2_PARITY_MOVE >> j & 1) ^ ((i / 70) | 0));
      }
      for (let j = 0; j < 16; j++) {
        CubieCube.CornConjugate(c, CubieCube.SymMultInv[0][j], d);
        CoordCube.CCombPConj[i][j] = d.getCComb() + 70 * ((i / 70) | 0);
      }
    }
  }

  static hasZero(val) {
    return ((val - 0x11111111) & ~val & 0x88888888) !== 0;
  }

  //          |   4 bits  |   4 bits  |   4 bits  |  2 bits | 1b |  1b |   4 bits  |
  // PrunFlag: | MIN_DEPTH | MAX_DEPTH | INV_DEPTH | Padding | P2 | E2C | SYM_SHIFT |
  static initRawSymPrun(PrunTable, RawMove, RawConj, SymMove, SymState, PrunFlag, fullInit) {
    const SYM_SHIFT = PrunFlag & 0xf;
    const SYM_E2C = ((PrunFlag >> 4) & 1) === 1 ? SYM_E2C_MAGIC : 0x00000000;
    const IS_PHASE2 = ((PrunFlag >> 5) & 1) === 1;
    const INV_DEPTH = PrunFlag >> 8 & 0xf;
    const MAX_DEPTH = PrunFlag >> 12 & 0xf;
    const MIN_DEPTH = PrunFlag >> 16 & 0xf;
    const SEARCH_DEPTH = fullInit ? MAX_DEPTH : MIN_DEPTH;

    const SYM_MASK = (1 << SYM_SHIFT) - 1;
    const ISTFP = RawMove === null;
    const N_RAW = ISTFP ? N_FLIP : RawMove.length;
    const N_SIZE = N_RAW * SymMove.length;
    const nMoves = IS_PHASE2 ? 10 : 18;
    const NEXT_AXIS_MAGIC = nMoves === 10 ? 0x42 : 0x92492;

    let depth = CoordCube.getPruning(PrunTable, N_SIZE) - 1;
    let done = 0;

    if (depth === -1) {
      for (let i = 0; i < ((N_SIZE / 8) | 0) + 1; i++) {
        PrunTable[i] = 0x11111111;
      }
      CoordCube.setPruning(PrunTable, 0, 0 ^ 1);
      depth = 0;
      done = 1;
    }

    while (depth < SEARCH_DEPTH) {
      const mask = (depth + 1) * 0x11111111 ^ 0xffffffff;
      for (let i = 0; i < PrunTable.length; i++) {
        let val = PrunTable[i] ^ mask;
        val &= val >> 1;
        PrunTable[i] += val & (val >> 2) & 0x11111111;
      }

      const inv = depth > INV_DEPTH;
      const select = inv ? (depth + 2) : depth;
      const selArrMask = select * 0x11111111;
      const check = inv ? depth : (depth + 2);
      depth++;
      const xorVal = depth ^ (depth + 1);
      let val = 0;
      for (let i = 0; i < N_SIZE; i++, val >>= 4) {
        if ((i & 7) === 0) {
          val = PrunTable[i >> 3];
          if (!CoordCube.hasZero(val ^ selArrMask)) {
            i += 7;
            continue;
          }
        }
        if ((val & 0xf) !== select) {
          continue;
        }
        const raw = i % N_RAW;
        const sym = (i / N_RAW) | 0;
        let flip = 0;
        let fsym = 0;
        if (ISTFP) {
          flip = CubieCube.FlipR2S[raw];
          fsym = flip & 7;
          flip >>= 3;
        }

        for (let m = 0; m < nMoves; m++) {
          let symx = SymMove[sym][m];
          let rawx;
          if (ISTFP) {
            rawx = CubieCube.FlipS2RF[
              CoordCube.FlipMove[flip][CubieCube.Sym8Move[m << 3 | fsym]]
              ^ fsym ^ (symx & SYM_MASK)];
          } else {
            rawx = RawConj[RawMove[raw][m]][symx & SYM_MASK];
          }
          symx >>= SYM_SHIFT;
          const idx = symx * N_RAW + rawx;
          const prun = CoordCube.getPruning(PrunTable, idx);
          if (prun !== check) {
            if (prun < depth - 1) {
              m += NEXT_AXIS_MAGIC >> m & 3;
            }
            continue;
          }
          done++;
          if (inv) {
            CoordCube.setPruning(PrunTable, i, xorVal);
            break;
          }
          CoordCube.setPruning(PrunTable, idx, xorVal);
          for (let j = 1, symState = SymState[symx]; (symState >>= 1) !== 0; j++) {
            if ((symState & 1) !== 1) {
              continue;
            }
            let idxx = symx * N_RAW;
            if (ISTFP) {
              idxx += CubieCube.FlipS2RF[CubieCube.FlipR2S[rawx] ^ j];
            } else {
              idxx += RawConj[rawx][j ^ (SYM_E2C >> (j << 1) & 3)];
            }
            if (CoordCube.getPruning(PrunTable, idxx) === check) {
              CoordCube.setPruning(PrunTable, idxx, xorVal);
              done++;
            }
          }
        }
      }
    }
  }

  static initTwistFlipPrun(fullInit) {
    CoordCube.initRawSymPrun(
      CoordCube.TwistFlipPrun,
      null, null,
      CoordCube.TwistMove, CubieCube.SymStateTwist, 0x19603,
      fullInit
    );
  }

  static initSliceTwistPrun(fullInit) {
    CoordCube.initRawSymPrun(
      CoordCube.UDSliceTwistPrun,
      CoordCube.UDSliceMove, CoordCube.UDSliceConj,
      CoordCube.TwistMove, CubieCube.SymStateTwist, 0x69603,
      fullInit
    );
  }

  static initSliceFlipPrun(fullInit) {
    CoordCube.initRawSymPrun(
      CoordCube.UDSliceFlipPrun,
      CoordCube.UDSliceMove, CoordCube.UDSliceConj,
      CoordCube.FlipMove, CubieCube.SymStateFlip, 0x69603,
      fullInit
    );
  }

  static initMCPermPrun(fullInit) {
    CoordCube.initRawSymPrun(
      CoordCube.MCPermPrun,
      CoordCube.MPermMove, CoordCube.MPermConj,
      CoordCube.CPermMove, CubieCube.SymStatePerm, 0x8ea34,
      fullInit
    );
  }

  static initPermCombPPrun(fullInit) {
    CoordCube.initRawSymPrun(
      CoordCube.EPermCCombPPrun,
      CoordCube.CCombPMove, CoordCube.CCombPConj,
      CoordCube.EPermMove, CubieCube.SymStatePerm, 0x7d824,
      fullInit
    );
  }

  set(node) {
    this.twist = node.twist;
    this.tsym = node.tsym;
    this.flip = node.flip;
    this.fsym = node.fsym;
    this.slice = node.slice;
    this.prun = node.prun;

    if (USE_CONJ_PRUN) {
      this.twistc = node.twistc;
      this.flipc = node.flipc;
    }
  }

  calcPruning(isPhase1) {
    this.prun = Math.max(
      Math.max(
        CoordCube.getPruning(CoordCube.UDSliceTwistPrun,
          this.twist * N_SLICE + CoordCube.UDSliceConj[this.slice][this.tsym]),
        CoordCube.getPruning(CoordCube.UDSliceFlipPrun,
          this.flip * N_SLICE + CoordCube.UDSliceConj[this.slice][this.fsym])),
      Math.max(
        USE_CONJ_PRUN ? CoordCube.getPruning(CoordCube.TwistFlipPrun,
          (this.twistc >> 3) << 11 | CubieCube.FlipS2RF[this.flipc ^ (this.twistc & 7)]) : 0,
        USE_TWIST_FLIP_PRUN ? CoordCube.getPruning(CoordCube.TwistFlipPrun,
          this.twist << 11 | CubieCube.FlipS2RF[this.flip << 3 | (this.fsym ^ this.tsym)]) : 0));
  }

  setWithPrun(cc, depth) {
    this.twist = cc.getTwistSym();
    this.flip = cc.getFlipSym();
    this.tsym = this.twist & 7;
    this.twist = this.twist >> 3;

    this.prun = USE_TWIST_FLIP_PRUN
      ? getPruningFast(TwistFlipPrunT,
        this.twist << 11 | FlipS2RFT[this.flip ^ this.tsym]) : 0;
    if (this.prun > depth) {
      return false;
    }

    this.fsym = this.flip & 7;
    this.flip = this.flip >> 3;

    this.slice = cc.getUDSlice();
    this.prun = Math.max(this.prun, Math.max(
      getPruningFast(UDSliceTwistPrunT,
        this.twist * N_SLICE + UDSliceConjT[this.slice][this.tsym]),
      getPruningFast(UDSliceFlipPrunT,
        this.flip * N_SLICE + UDSliceConjT[this.slice][this.fsym])));
    if (this.prun > depth) {
      return false;
    }

    if (USE_CONJ_PRUN) {
      // Java allocates `new CubieCube()` here; escape analysis removes it there.
      // Reuse one module-level scratch cube instead (setWithPrun is not reentrant).
      if (_conjScratch === null) {
        _conjScratch = new CubieCube();
      }
      const pc = _conjScratch;
      CubieCube.CornConjugate(cc, 1, pc);
      CubieCube.EdgeConjugate(cc, 1, pc);
      this.twistc = pc.getTwistSym();
      this.flipc = pc.getFlipSym();
      this.prun = Math.max(this.prun,
        getPruningFast(TwistFlipPrunT,
          (this.twistc >> 3) << 11 | FlipS2RFT[this.flipc ^ (this.twistc & 7)]));
    }

    return this.prun <= depth;
  }

  doMovePrun(cc, m, isPhase1) {
    this.slice = CoordCube.UDSliceMove[cc.slice][m];

    this.flip = CoordCube.FlipMove[cc.flip][CubieCube.Sym8Move[m << 3 | cc.fsym]];
    this.fsym = (this.flip & 7) ^ cc.fsym;
    this.flip >>= 3;

    this.twist = CoordCube.TwistMove[cc.twist][CubieCube.Sym8Move[m << 3 | cc.tsym]];
    this.tsym = (this.twist & 7) ^ cc.tsym;
    this.twist >>= 3;

    this.prun = Math.max(
      Math.max(
        CoordCube.getPruning(CoordCube.UDSliceTwistPrun,
          this.twist * N_SLICE + CoordCube.UDSliceConj[this.slice][this.tsym]),
        CoordCube.getPruning(CoordCube.UDSliceFlipPrun,
          this.flip * N_SLICE + CoordCube.UDSliceConj[this.slice][this.fsym])),
      USE_TWIST_FLIP_PRUN ? CoordCube.getPruning(CoordCube.TwistFlipPrun,
        this.twist << 11 | CubieCube.FlipS2RF[this.flip << 3 | (this.fsym ^ this.tsym)]) : 0);
    return this.prun;
  }

  doMovePrunConj(cc, m) {
    m = CubieCube.SymMove[3][m];
    this.flipc = CoordCube.FlipMove[cc.flipc >> 3][CubieCube.Sym8Move[m << 3 | cc.flipc & 7]] ^ (cc.flipc & 7);
    this.twistc = CoordCube.TwistMove[cc.twistc >> 3][CubieCube.Sym8Move[m << 3 | cc.twistc & 7]] ^ (cc.twistc & 7);
    return CoordCube.getPruning(CoordCube.TwistFlipPrun,
      (this.twistc >> 3) << 11 | CubieCube.FlipS2RF[this.flipc ^ (this.twistc & 7)]);
  }
}

CoordCube.UDSliceMove = tableU16(N_SLICE, N_MOVES);
CoordCube.TwistMove = tableU16(N_TWIST_SYM, N_MOVES);
CoordCube.FlipMove = tableU16(N_FLIP_SYM, N_MOVES);
CoordCube.UDSliceConj = tableU16(N_SLICE, 8);
CoordCube.UDSliceTwistPrun = new Int32Array(((N_SLICE * N_TWIST_SYM) / 8 | 0) + 1);
CoordCube.UDSliceFlipPrun = new Int32Array(((N_SLICE * N_FLIP_SYM) / 8 | 0) + 1);
CoordCube.TwistFlipPrun = USE_TWIST_FLIP_PRUN
  ? new Int32Array(((N_FLIP * N_TWIST_SYM) / 8 | 0) + 1) : null;

CoordCube.CPermMove = tableU16(N_PERM_SYM, N_MOVES2);
CoordCube.EPermMove = tableU16(N_PERM_SYM, N_MOVES2);
CoordCube.MPermMove = tableU8(N_MPERM, N_MOVES2);
CoordCube.MPermConj = tableU8(N_MPERM, 16);
CoordCube.CCombPMove = null;
CoordCube.CCombPConj = tableU8(N_COMB, 16);
CoordCube.MCPermPrun = new Int32Array(((N_MPERM * N_PERM_SYM) / 8 | 0) + 1);
CoordCube.EPermCCombPPrun = new Int32Array(((N_COMB * N_PERM_SYM) / 8 | 0) + 1);

CoordCube.initLevel = 0;

/* Hot-loop aliases. The tables below are allocated once and only filled in
 * place (CCombPMove is created during init, so it stays behind CoordCube.*).
 * Binding them to module constants avoids a static-property load per access. */
const UDSliceMoveT = CoordCube.UDSliceMove;
const TwistMoveT = CoordCube.TwistMove;
const FlipMoveT = CoordCube.FlipMove;
const UDSliceConjT = CoordCube.UDSliceConj;
const UDSliceTwistPrunT = CoordCube.UDSliceTwistPrun;
const UDSliceFlipPrunT = CoordCube.UDSliceFlipPrun;
const TwistFlipPrunT = CoordCube.TwistFlipPrun;
const CPermMoveT = CoordCube.CPermMove;
const EPermMoveT = CoordCube.EPermMove;
const MPermMoveT = CoordCube.MPermMove;
const MPermConjT = CoordCube.MPermConj;
const CCombPConjT = CoordCube.CCombPConj;
const MCPermPrunT = CoordCube.MCPermPrun;
const EPermCCombPPrunT = CoordCube.EPermCCombPPrun;
const Sym8MoveT = CubieCube.Sym8Move;
const FlipS2RFT = CubieCube.FlipS2RF;
const Perm2CombPT = CubieCube.Perm2CombP;
const SymMultT = CubieCube.SymMult;
const SymMultInvT = CubieCube.SymMultInv;
const SymMoveT = CubieCube.SymMove;
const SymMoveUDT = CubieCube.SymMoveUD;
const MoveCubeSymT = CubieCube.moveCubeSym;

// CoordCube.getPruning, inlined for the hot loops (identical expression).
function getPruningFast(table, index) {
  return table[index >> 3] >> (index << 2) & 0xf;
}

/* ====================================================================== */
/* Tools (pure helpers, no IO)                                            */
/* ====================================================================== */

function fromScrambleIntArray(scramble) {
  let c1 = new CubieCube();
  let c2 = new CubieCube();
  let tmp;
  for (let i = 0; i < scramble.length; i++) {
    CubieCube.CornMult(c1, CubieCube.moveCube[scramble[i]], c2);
    CubieCube.EdgeMult(c1, CubieCube.moveCube[scramble[i]], c2);
    tmp = c1; c1 = c2; c2 = tmp;
  }
  return toFaceCube(c1);
}

function fromScramble(s) {
  const arr = [];
  let axis = -1;
  for (let i = 0, length = s.length; i < length; i++) {
    switch (s.charAt(i)) {
      case 'U': axis = 0; break;
      case 'R': axis = 3; break;
      case 'F': axis = 6; break;
      case 'D': axis = 9; break;
      case 'L': axis = 12; break;
      case 'B': axis = 15; break;
      case ' ':
        if (axis !== -1) {
          arr.push(axis);
        }
        axis = -1;
        break;
      case '2': axis++; break;
      case "'": axis += 2; break;
      default: continue;
    }
  }
  if (axis !== -1) {
    arr.push(axis);
  }
  return fromScrambleIntArray(arr);
}

/* ====================================================================== */
/* Search                                                                 */
/* ====================================================================== */

class Search {
  constructor() {
    ensureCubieInit();

    this.move = new Int32Array(31);

    this.nodeUD = new Array(21);
    this.nodeRL = new Array(21);
    this.nodeFB = new Array(21);
    this.phase1Cubie = new Array(21);
    for (let i = 0; i < 21; i++) {
      this.nodeUD[i] = new CoordCube();
      this.nodeRL[i] = new CoordCube();
      this.nodeFB[i] = new CoordCube();
      this.phase1Cubie[i] = new CubieCube();
    }

    this.selfSym = 0;
    this.conjMask = 0;
    this.urfIdx = 0;
    this.length1 = 0;
    this.depth1 = 0;
    this.maxDep2 = 0;
    this.solLen = 0;
    this.sol = null; // Java: protected Util.Solution solution;
    this.probe = 0;
    this.probeMax = 0;
    this.probeMin = 0;
    this.verbose = 0;
    this.valid1 = 0;
    this.allowShorter = false;
    this.cc = new CubieCube();

    this.urfCubieCube = new Array(6);
    this.urfCoordCube = new Array(6);
    for (let i = 0; i < 6; i++) {
      this.urfCubieCube[i] = new CubieCube();
      this.urfCoordCube[i] = new CoordCube();
    }

    this.preMoveCubes = new Array(MAX_PRE_MOVES + 1);
    this.preMoves = new Int32Array(MAX_PRE_MOVES);
    for (let i = 0; i < MAX_PRE_MOVES; i++) {
      this.preMoveCubes[i + 1] = new CubieCube();
    }
    this.preMoveLen = 0;
    this.maxPreMoves = 0;

    this.isRec = false;
  }

  solution(facelets, maxDepth, probeMax, probeMin, verbose) {
    const check = this.verify(facelets);
    if (check !== 0) {
      return 'Error ' + Math.abs(check);
    }
    this.solLen = maxDepth + 1;
    this.probe = 0;
    this.probeMax = probeMax;
    this.probeMin = Math.min(probeMin, probeMax);
    this.verbose = verbose;
    this.sol = null;
    this.isRec = false;

    CoordCube.init(false);
    this.initSearch();

    return (verbose & OPTIMAL_SOLUTION) === 0 ? this.search() : this.searchopt();
  }

  initSearch() {
    this.conjMask = (TRY_INVERSE ? 0 : 0x38) | (TRY_THREE_AXES ? 0 : 0x36);
    this.selfSym = this.cc.selfSymmetry();
    this.conjMask |= ((Math.floor(this.selfSym / 65536) & 0xffff) !== 0) ? 0x12 : 0;
    this.conjMask |= ((Math.floor(this.selfSym / 4294967296) & 0xffff) !== 0) ? 0x24 : 0;
    this.conjMask |= ((Math.floor(this.selfSym / MOD48) & 0xffff) !== 0) ? 0x38 : 0;
    this.selfSym %= MOD48;
    this.maxPreMoves = this.conjMask > 7 ? 0 : MAX_PRE_MOVES;

    for (let i = 0; i < 6; i++) {
      this.urfCubieCube[i].copy(this.cc);
      this.urfCoordCube[i].setWithPrun(this.urfCubieCube[i], 20);
      this.cc.URFConjugate();
      if (i % 3 === 2) {
        this.cc.invCubieCube();
      }
    }
  }

  static init() {
    CoordCube.init(true);
    Search.inited = true;
  }

  static isInited() {
    return Search.inited;
  }

  next(probeMax, probeMin, verbose) {
    this.probe = 0;
    this.probeMax = probeMax;
    this.probeMin = Math.min(probeMin, probeMax);
    this.sol = null;
    this.isRec = (this.verbose & OPTIMAL_SOLUTION) === (verbose & OPTIMAL_SOLUTION);
    this.verbose = verbose;
    return (verbose & OPTIMAL_SOLUTION) === 0 ? this.search() : this.searchopt();
  }

  numberOfProbes() {
    return this.probe;
  }

  length() {
    return this.solLen;
  }

  verify(facelets) {
    let count = 0x000000;
    const f = new Uint8Array(54);
    try {
      const center = facelets.charAt(4)
        + facelets.charAt(13)
        + facelets.charAt(22)
        + facelets.charAt(31)
        + facelets.charAt(40)
        + facelets.charAt(49);
      for (let i = 0; i < 54; i++) {
        const c = facelets.charAt(i);
        const idx = center.indexOf(c);
        f[i] = idx;
        if (idx === -1) {
          return -1;
        }
        count += 1 << (f[i] << 2);
      }
    } catch (e) {
      return -1;
    }
    if (count !== 0x999999) {
      return -1;
    }
    toCubieCube(f, this.cc);
    return this.cc.verify();
  }

  phase1PreMoves(maxl, lm, cc, ssym) {
    this.preMoveLen = this.maxPreMoves - maxl;
    const enter = this.isRec
      ? this.depth1 === this.length1 - this.preMoveLen
      : (this.preMoveLen === 0 || ((0x36FB7 >> lm) & 1) === 0);
    if (enter) {
      this.depth1 = this.length1 - this.preMoveLen;
      this.phase1Cubie[0] = cc;
      this.allowShorter = this.depth1 === MIN_P1LENGTH_PRE && this.preMoveLen !== 0;

      if (this.nodeUD[this.depth1 + 1].setWithPrun(cc, this.depth1)
          && this.phase1(this.nodeUD[this.depth1 + 1], ssym, this.depth1, -1) === 0) {
        return 0;
      }
    }

    if (maxl === 0 || this.preMoveLen + MIN_P1LENGTH_PRE >= this.length1) {
      return 1;
    }

    let skipMoves = CubieCube.getSkipMoves(ssym);
    if (maxl === 1 || this.preMoveLen + 1 + MIN_P1LENGTH_PRE >= this.length1) { // last pre move
      skipMoves |= 0x36FB7; // 11 0110 1111 1011 0111
    }

    lm = ((lm / 3) | 0) * 3;
    for (let m = 0; m < 18; m++) {
      if (m === lm || m === lm - 9 || m === lm + 9) {
        m += 2;
        continue;
      }
      if ((this.isRec && m !== this.preMoves[this.maxPreMoves - maxl])
          || (skipMoves & 1 << m) !== 0) {
        continue;
      }
      CubieCube.CornMult(CubieCube.moveCube[m], cc, this.preMoveCubes[maxl]);
      CubieCube.EdgeMult(CubieCube.moveCube[m], cc, this.preMoveCubes[maxl]);
      this.preMoves[this.maxPreMoves - maxl] = m;
      const ret = this.phase1PreMoves(maxl - 1, m, this.preMoveCubes[maxl],
        ssym & (CubieCube.moveCubeSym[m] | 0));
      if (ret === 0) {
        return 0;
      }
    }
    return 1;
  }

  search() {
    for (this.length1 = this.isRec ? this.length1 : 0; this.length1 < this.solLen; this.length1++) {
      this.maxDep2 = Math.min(MAX_DEPTH2, this.solLen - this.length1 - 1);
      for (this.urfIdx = this.isRec ? this.urfIdx : 0; this.urfIdx < 6; this.urfIdx++) {
        if ((this.conjMask & 1 << this.urfIdx) !== 0) {
          continue;
        }
        if (this.phase1PreMoves(this.maxPreMoves, -30, this.urfCubieCube[this.urfIdx],
          this.selfSym & 0xffff) === 0) {
          return this.sol === null ? 'Error 8' : this.sol.toString();
        }
      }
    }
    return this.sol === null ? 'Error 7' : this.sol.toString();
  }

  initPhase2Pre() {
    this.isRec = false;
    if (this.probe >= (this.sol === null ? this.probeMax : this.probeMin)) {
      return 0;
    }
    ++this.probe;

    for (let i = this.valid1; i < this.depth1; i++) {
      CubieCube.CornMult(this.phase1Cubie[i], CubieCube.moveCube[this.move[i]], this.phase1Cubie[i + 1]);
      CubieCube.EdgeMult(this.phase1Cubie[i], CubieCube.moveCube[this.move[i]], this.phase1Cubie[i + 1]);
    }
    this.valid1 = this.depth1;

    let p2corn = this.phase1Cubie[this.depth1].getCPermSym();
    let p2csym = p2corn & 0xf;
    p2corn >>= 4;
    let p2edge = this.phase1Cubie[this.depth1].getEPermSym();
    let p2esym = p2edge & 0xf;
    p2edge >>= 4;
    let p2mid = this.phase1Cubie[this.depth1].getMPerm();
    let edgei = CubieCube.getPermSymInv(p2edge, p2esym, false);
    let corni = CubieCube.getPermSymInv(p2corn, p2csym, true);

    const lastMove = this.depth1 === 0 ? -1 : this.move[this.depth1 - 1];
    const lastPre = this.preMoveLen === 0 ? -1 : this.preMoves[this.preMoveLen - 1];

    let ret = 0;
    const p2switchMax = (this.preMoveLen === 0 ? 1 : 2) * (this.depth1 === 0 ? 1 : 2);
    let p2switchMask = (1 << p2switchMax) - 1;
    for (let p2switch = 0; p2switch < p2switchMax; p2switch++) {
      // 0 normal; 1 lastmove; 2 lastmove + premove; 3 premove
      if ((p2switchMask >> p2switch & 1) !== 0) {
        p2switchMask &= ~(1 << p2switch);
        ret = this.initPhase2(p2corn, p2csym, p2edge, p2esym, p2mid, edgei, corni);
        if (ret === 0 || ret > 2) {
          break;
        } else if (ret === 2) {
          p2switchMask &= 0x4 << p2switch; // 0->2; 1=>3; 2=>N/A
        }
      }
      if (p2switchMask === 0) {
        break;
      }
      if ((p2switch & 1) === 0 && this.depth1 > 0) {
        const m = std2ud[((lastMove / 3) | 0) * 3 + 1];
        this.move[this.depth1 - 1] = ud2std[m] * 2 - this.move[this.depth1 - 1];

        p2mid = CoordCube.MPermMove[p2mid][m];
        p2corn = CoordCube.CPermMove[p2corn][CubieCube.SymMoveUD[p2csym][m]];
        p2csym = CubieCube.SymMult[p2corn & 0xf][p2csym];
        p2corn >>= 4;
        p2edge = CoordCube.EPermMove[p2edge][CubieCube.SymMoveUD[p2esym][m]];
        p2esym = CubieCube.SymMult[p2edge & 0xf][p2esym];
        p2edge >>= 4;
        corni = CubieCube.getPermSymInv(p2corn, p2csym, true);
        edgei = CubieCube.getPermSymInv(p2edge, p2esym, false);
      } else if (this.preMoveLen > 0) {
        const m = std2ud[((lastPre / 3) | 0) * 3 + 1];
        this.preMoves[this.preMoveLen - 1] = ud2std[m] * 2 - this.preMoves[this.preMoveLen - 1];

        p2mid = CubieCube.MPermInv[CoordCube.MPermMove[CubieCube.MPermInv[p2mid]][m]];
        p2corn = CoordCube.CPermMove[corni >> 4][CubieCube.SymMoveUD[corni & 0xf][m]];
        corni = p2corn & ~0xf | CubieCube.SymMult[p2corn & 0xf][corni & 0xf];
        p2corn = CubieCube.getPermSymInv(corni >> 4, corni & 0xf, true);
        p2csym = p2corn & 0xf;
        p2corn >>= 4;
        p2edge = CoordCube.EPermMove[edgei >> 4][CubieCube.SymMoveUD[edgei & 0xf][m]];
        edgei = p2edge & ~0xf | CubieCube.SymMult[p2edge & 0xf][edgei & 0xf];
        p2edge = CubieCube.getPermSymInv(edgei >> 4, edgei & 0xf, false);
        p2esym = p2edge & 0xf;
        p2edge >>= 4;
      }
    }
    if (this.depth1 > 0) {
      this.move[this.depth1 - 1] = lastMove;
    }
    if (this.preMoveLen > 0) {
      this.preMoves[this.preMoveLen - 1] = lastPre;
    }
    return ret === 0 ? 0 : 2;
  }

  initPhase2(p2corn, p2csym, p2edge, p2esym, p2mid, edgei, corni) {
    const prun = Math.max(
      getPruningFast(EPermCCombPPrunT,
        (edgei >> 4) * N_COMB
        + CCombPConjT[Perm2CombPT[corni >> 4] & 0xff][SymMultInvT[edgei & 0xf][corni & 0xf]]),
      Math.max(
        getPruningFast(EPermCCombPPrunT,
          p2edge * N_COMB
          + CCombPConjT[Perm2CombPT[p2corn] & 0xff][SymMultInvT[p2esym][p2csym]]),
        getPruningFast(MCPermPrunT,
          p2corn * N_MPERM + MPermConjT[p2mid][p2csym])));

    if (prun > this.maxDep2) {
      return prun - this.maxDep2;
    }

    let depth2;
    for (depth2 = this.maxDep2; depth2 >= prun; depth2--) {
      const ret = this.phase2(p2edge, p2esym, p2corn, p2csym, p2mid, depth2, this.depth1, 10);
      if (ret < 0) {
        break;
      }
      depth2 -= ret;
      this.solLen = 0;
      this.sol = new Solution();
      this.sol.setArgs(this.verbose, this.urfIdx, this.depth1);
      for (let i = 0; i < this.depth1 + depth2; i++) {
        this.sol.appendSolMove(this.move[i]);
      }
      for (let i = this.preMoveLen - 1; i >= 0; i--) {
        this.sol.appendSolMove(this.preMoves[i]);
      }
      this.solLen = this.sol.length;
    }

    if (depth2 !== this.maxDep2) { // At least one solution has been found.
      this.maxDep2 = Math.min(MAX_DEPTH2, this.solLen - this.length1 - 1);
      return this.probe >= this.probeMin ? 0 : 1;
    }
    return 1;
  }

  phase1(node, ssym, maxl, lm) {
    if (node.prun === 0 && maxl < 5) {
      if (this.allowShorter || maxl === 0) {
        this.depth1 -= maxl;
        const ret = this.initPhase2Pre();
        this.depth1 += maxl;
        return ret;
      } else {
        return 1;
      }
    }

    // Generic cubes have selfSym = 0, so ssym stays 0 all the way down and
    // getSkipMoves(0) is 0 -- skip the call in that (common) case.
    const skipMoves = ssym === 0 ? 0 : CubieCube.getSkipMoves(ssym);
    const move = this.move;
    const nodeUD = this.nodeUD;
    const depth1 = this.depth1;
    const isRec = this.isRec;

    // node is never modified inside the loop; hoist its fields out.
    const nSlice = node.slice;
    const nFlip = node.flip;
    const nFsym = node.fsym;
    const nTwist = node.twist;
    const nTsym = node.tsym;
    const nFlipc = node.flipc;
    const nTwistc = node.twistc;
    const slot = depth1 - maxl;
    // Row lookups that do not depend on the move.
    const sliceRow = UDSliceMoveT[nSlice];
    const flipRow = FlipMoveT[nFlip];
    const twistRow = TwistMoveT[nTwist];
    const flipcRow = FlipMoveT[nFlipc >> 3];
    const twistcRow = TwistMoveT[nTwistc >> 3];
    const symMove3 = SymMoveT[3];

    for (let axis = 0; axis < 18; axis += 3) {
      if (axis === lm || axis === lm - 9) {
        continue;
      }
      for (let power = 0; power < 3; power++) {
        const m = axis + power;

        if ((isRec && m !== move[slot])
            || (skipMoves !== 0 && (skipMoves & 1 << m) !== 0)) {
          continue;
        }

        // Inlined CoordCube.doMovePrun(node, m, true).  The three pruning
        // values are combined with max(); evaluating them lazily and breaking
        // as soon as one exceeds maxl is exactly equivalent (a component above
        // maxl forces the maximum above maxl).
        const slice = sliceRow[m];
        let twist = twistRow[Sym8MoveT[m << 3 | nTsym]];
        const tsym = (twist & 7) ^ nTsym;
        twist >>= 3;

        const conjRow = UDSliceConjT[slice];
        let prun0 = getPruningFast(UDSliceTwistPrunT,
          twist * N_SLICE + conjRow[tsym]);
        if (prun0 > maxl) {
          break;
        }

        let flip = flipRow[Sym8MoveT[m << 3 | nFsym]];
        const fsym = (flip & 7) ^ nFsym;
        flip >>= 3;

        const prunSF = getPruningFast(UDSliceFlipPrunT,
          flip * N_SLICE + conjRow[fsym]);
        if (prunSF > maxl) {
          break;
        }
        if (prunSF > prun0) {
          prun0 = prunSF;
        }
        const prunTF = getPruningFast(TwistFlipPrunT,
          twist << 11 | FlipS2RFT[flip << 3 | (fsym ^ tsym)]);
        if (prunTF > prun0) {
          prun0 = prunTF;
        }
        if (prun0 > maxl) {
          break;
        } else if (prun0 === maxl) {
          continue;
        }

        let prun = prun0;
        let flipc = 0;
        let twistc = 0;
        if (USE_CONJ_PRUN) {
          // Inlined CoordCube.doMovePrunConj(node, m).
          const mconj = symMove3[m];
          flipc = flipcRow[Sym8MoveT[mconj << 3 | nFlipc & 7]] ^ (nFlipc & 7);
          twistc = twistcRow[Sym8MoveT[mconj << 3 | nTwistc & 7]] ^ (nTwistc & 7);
          prun = getPruningFast(TwistFlipPrunT,
            (twistc >> 3) << 11 | FlipS2RFT[flipc ^ (twistc & 7)]);
          if (prun > maxl) {
            break;
          } else if (prun === maxl) {
            continue;
          }
        }

        const nd = nodeUD[maxl];
        nd.slice = slice;
        nd.flip = flip;
        nd.fsym = fsym;
        nd.twist = twist;
        nd.tsym = tsym;
        nd.prun = prun0; // doMovePrun's value, like the Java method
        if (USE_CONJ_PRUN) {
          nd.flipc = flipc;
          nd.twistc = twistc;
        }

        move[slot] = m;
        if (slot < this.valid1) {
          this.valid1 = slot;
        }
        const ret = this.phase1(nd, ssym & (MoveCubeSymT[m] | 0), maxl - 1, axis);
        if (ret === 0) {
          return 0;
        } else if (ret >= 2) {
          break;
        }
      }
    }
    return 1;
  }

  searchopt() {
    let maxprun1 = 0;
    let maxprun2 = 0;
    for (let i = 0; i < 6; i++) {
      this.urfCoordCube[i].calcPruning(false);
      if (i < 3) {
        maxprun1 = Math.max(maxprun1, this.urfCoordCube[i].prun);
      } else {
        maxprun2 = Math.max(maxprun2, this.urfCoordCube[i].prun);
      }
    }
    this.urfIdx = maxprun2 > maxprun1 ? 3 : 0;
    this.phase1Cubie[0] = this.urfCubieCube[this.urfIdx];
    for (this.length1 = this.isRec ? this.length1 : 0; this.length1 < this.solLen; this.length1++) {
      const ud = this.urfCoordCube[0 + this.urfIdx];
      const rl = this.urfCoordCube[1 + this.urfIdx];
      const fb = this.urfCoordCube[2 + this.urfIdx];

      if (ud.prun <= this.length1 && rl.prun <= this.length1 && fb.prun <= this.length1
          && this.phase1opt(ud, rl, fb, this.selfSym, this.length1, -1) === 0) {
        return this.sol === null ? 'Error 8' : this.sol.toString();
      }
    }
    return this.sol === null ? 'Error 7' : this.sol.toString();
  }

  phase1opt(ud, rl, fb, ssym, maxl, lm) {
    if (ud.prun === 0 && rl.prun === 0 && fb.prun === 0 && maxl < 5) {
      this.maxDep2 = maxl;
      this.depth1 = this.length1 - maxl;
      return this.initPhase2Pre() === 0 ? 0 : 1;
    }

    const skipMoves = CubieCube.getSkipMoves(ssym);

    for (let axis = 0; axis < 18; axis += 3) {
      if (axis === lm || axis === lm - 9) {
        continue;
      }
      for (let power = 0; power < 3; power++) {
        let m = axis + power;

        if ((this.isRec && m !== this.move[this.length1 - maxl])
            || (skipMoves !== 0 && (skipMoves & 1 << m) !== 0)) {
          continue;
        }

        // UD Axis
        const prun_ud = Math.max(this.nodeUD[maxl].doMovePrun(ud, m, false),
          USE_CONJ_PRUN ? this.nodeUD[maxl].doMovePrunConj(ud, m) : 0);
        if (prun_ud > maxl) {
          break;
        } else if (prun_ud === maxl) {
          continue;
        }

        // RL Axis
        m = CubieCube.urfMove[2][m];

        const prun_rl = Math.max(this.nodeRL[maxl].doMovePrun(rl, m, false),
          USE_CONJ_PRUN ? this.nodeRL[maxl].doMovePrunConj(rl, m) : 0);
        if (prun_rl > maxl) {
          break;
        } else if (prun_rl === maxl) {
          continue;
        }

        // FB Axis
        m = CubieCube.urfMove[2][m];

        let prun_fb = Math.max(this.nodeFB[maxl].doMovePrun(fb, m, false),
          USE_CONJ_PRUN ? this.nodeFB[maxl].doMovePrunConj(fb, m) : 0);
        if (prun_ud === prun_rl && prun_rl === prun_fb && prun_fb !== 0) {
          prun_fb++;
        }

        if (prun_fb > maxl) {
          break;
        } else if (prun_fb === maxl) {
          continue;
        }

        m = CubieCube.urfMove[2][m];

        this.move[this.length1 - maxl] = m;
        this.valid1 = Math.min(this.valid1, this.length1 - maxl);
        const ret = this.phase1opt(this.nodeUD[maxl], this.nodeRL[maxl], this.nodeFB[maxl],
          and48(ssym, CubieCube.moveCubeSym[m]), maxl - 1, axis);
        if (ret === 0) {
          return 0;
        }
      }
    }
    return 1;
  }

  // -1: no solution found
  //  X: solution with X moves shorter than expectation.
  phase2(edge, esym, corn, csym, mid, maxl, depth, lm) {
    if (edge === 0 && corn === 0 && mid === 0) {
      return maxl;
    }
    const moveMask = ckmv2bit[lm];
    for (let m = 0; m < 10; m++) {
      if ((moveMask >> m & 1) !== 0) {
        m += 0x42 >> m & 3;
        continue;
      }
      const midx = MPermMoveT[mid][m];
      let cornx = CPermMoveT[corn][SymMoveUDT[csym][m]];
      const csymx = SymMultT[cornx & 0xf][csym];
      cornx >>= 4;
      let edgex = EPermMoveT[edge][SymMoveUDT[esym][m]];
      const esymx = SymMultT[edgex & 0xf][esym];
      edgex >>= 4;
      const edgei = CubieCube.getPermSymInv(edgex, esymx, false);
      const corni = CubieCube.getPermSymInv(cornx, csymx, true);

      let prun = getPruningFast(EPermCCombPPrunT,
        (edgei >> 4) * N_COMB
        + CCombPConjT[Perm2CombPT[corni >> 4] & 0xff][SymMultInvT[edgei & 0xf][corni & 0xf]]);
      if (prun > maxl + 1) {
        return maxl - prun + 1;
      } else if (prun >= maxl) {
        m += 0x42 >> m & 3 & (maxl - prun);
        continue;
      }
      prun = Math.max(
        getPruningFast(MCPermPrunT,
          cornx * N_MPERM + MPermConjT[midx][csymx]),
        getPruningFast(EPermCCombPPrunT,
          edgex * N_COMB
          + CCombPConjT[Perm2CombPT[cornx] & 0xff][SymMultInvT[esymx][csymx]]));
      if (prun >= maxl) {
        m += 0x42 >> m & 3 & (maxl - prun);
        continue;
      }
      const ret = this.phase2(edgex, esymx, cornx, csymx, midx, maxl - 1, depth + 1, m);
      if (ret >= 0) {
        this.move[depth] = ud2std[m];
        return ret;
      }
      if (ret < -2) {
        break;
      }
      if (ret < -1) {
        m += 0x42 >> m & 3;
      }
    }
    return -1;
  }
}

Search.inited = false;

// 48-bit AND (CubieCube.moveCubeSym is a 49 bit mask, selfSym is 48 bits).
function and48(a, b) {
  const alo = a % 4294967296;
  const ahi = Math.floor(a / 4294967296);
  const blo = b % 4294967296;
  const bhi = Math.floor(b / 4294967296);
  const lo = ((alo | 0) & (blo | 0)) >>> 0;
  const hi = ((ahi | 0) & (bhi | 0)) >>> 0;
  return hi * 4294967296 + lo;
}

/* ====================================================================== */
/* Public API                                                             */
/* ====================================================================== */

/**
 * Solve a cube given as a 54 character facelet string in URFDLB order
 * (U1..U9, R1..R9, F1..F9, D1..D9, L1..L9, B1..B9, row major per face).
 *
 * Per call this is exactly
 *     new Search().solution(facelets, 21, 100000000, 10000, 0)
 * except that the pruning tables are fully initialized once up front.
 *
 * Why: `Search.solution()` itself only calls `CoordCube.init(false)`, which
 * fills the pruning tables down to their MIN_DEPTH (twist-flip: 1!, slice
 * tables: 6, phase 2: 7/8). With those shallow tables some legal states need
 * a phase-1 search that explodes combinatorially (the golden state documented
 * in Search.java runs for >25 s with them). Java's documented fast path is to
 * call `Search.init()` once (CoordCube.init(true), i.e. the same tables filled
 * to MAX_DEPTH) before solving; after that solution()'s init(false) is a
 * no-op. This module does exactly that on the first call, so the tables,
 * constants and search are unchanged, only the initialization depth.
 *
 * @param {string} facelets
 * @returns {string} solution moves separated by ' ' in the Java format
 *                   (including its trailing space), the empty string for a
 *                   solved cube, or a string starting with "Error".
 */
let fullyInited = false;

export function solveFacelets(facelets) {
  if (!fullyInited) {
    Search.init(); // CoordCube.init(true) -- full pruning tables, once
    fullyInited = true;
  }
  return new Search().solution(facelets, 20, 100000000, 10000, 0);
}

/** 把 54 面 facelet 串解析成 CubieCube（与 Java ABPathSolver.parseFacelet 一致） */
function parseFaceletsToCubie(facelets, which) {
  const s = (facelets || '').trim().replace(/\s+/g, '').toUpperCase();
  if (s.length !== 54) {
    throw new Error(which + ' 状态长度必须是 54，实际 ' + s.length);
  }
  const center = s.charAt(4) + s.charAt(13) + s.charAt(22)
    + s.charAt(31) + s.charAt(40) + s.charAt(49);
  const f = new Uint8Array(54);
  let count = 0;
  for (let i = 0; i < 54; i++) {
    const idx = center.indexOf(s.charAt(i));
    if (idx < 0) {
      throw new Error(which + ' 状态含非法字符：' + s.charAt(i));
    }
    f[i] = idx;
    count += 1 << (f[i] << 2);
  }
  if (count !== 0x999999) {
    throw new Error(which + ' 状态每种颜色必须正好 9 格');
  }
  const cc = new CubieCube();
  toCubieCube(f, cc);
  if (cc.verify() !== 0) {
    throw new Error(which + ' 状态不是合法的三阶魔方状态');
  }
  return cc;
}

/**
 * A→B 路径求解（与桌面版 ABPathSolver 同原理）：
 *   虚拟状态 V = B⁻¹ · A，求 V 的逆序列 m，则 A · m = B。
 */
export function solveFaceletsAB(faceletsA, faceletsB) {
  if (!fullyInited) {
    Search.init(); // 全量剪枝表只建一次
    fullyInited = true;
  }
  const cubeA = parseFaceletsToCubie(faceletsA, 'A');
  const cubeB = parseFaceletsToCubie(faceletsB, 'B');
  const invB = new CubieCube(cubeB);
  invB.invCubieCube();
  const virtual = new CubieCube();
  CubieCube.CornMult(invB, cubeA, virtual);
  CubieCube.EdgeMult(invB, cubeA, virtual);
  const virtualFacelet = toFaceCube(virtual);
  return new Search().solution(virtualFacelet, 20, 100000000, 10000, 0);
}

/* ====================================================================== */
/* Extra exports for the web partial-target (A→部分B) solver               */
/* ====================================================================== */

/** 确保完整剪枝表 / moveCube 已初始化（partial solver 需要） */
export function ensureSearchReady() {
  if (!fullyInited) {
    Search.init();
    fullyInited = true;
  } else {
    ensureCubieInit();
  }
}

/**
 * 与 solveFaceletsAB 相同，但可指定 maxDepth / probeMin。
 * probeMin=0 → 找到第一个解就停（枚举补全采样时用这个）。
 */
export function solveFaceletsABOpt(faceletsA, faceletsB, maxDepth = 21, probeMin = 0) {
  ensureSearchReady();
  const cubeA = parseFaceletsToCubie(faceletsA, 'A');
  const cubeB = parseFaceletsToCubie(faceletsB, 'B');
  const invB = new CubieCube(cubeB);
  invB.invCubieCube();
  const virtual = new CubieCube();
  CubieCube.CornMult(invB, cubeA, virtual);
  CubieCube.EdgeMult(invB, cubeA, virtual);
  const virtualFacelet = toFaceCube(virtual);
  return new Search().solution(virtualFacelet, maxDepth, 100000000, probeMin, 0);
}

export { CubieCube, cornerFacelet, edgeFacelet, toCubieCube, toFaceCube };
