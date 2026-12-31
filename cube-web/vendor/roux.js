// roux.js — standard Roux solver (static web build)
// Built from @wodzik/cubecore 0.2.7 (MPL-2.0): core / solve (STAGES, stageSolver, lseSolver) / roux (ROUX_TRAINERS, recognizeCmll).
// Pipeline: First Block -> Second Block -> one-look CMLL -> full LSE (EO / UL-UR / L4E).
// Adapter expands wide moves and rotation notation into URFDLB + E/M/S tokens.
// cubecore: https://github.com/wodzik/cubecore (MPL-2.0; license copy: vendor/cubecore-LICENSE.txt)
var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key3, value) => key3 in obj ? __defProp(obj, key3, { enumerable: true, configurable: true, writable: true, value }) : obj[key3] = value;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __publicField = (obj, key3, value) => __defNormalProp(obj, typeof key3 !== "symbol" ? key3 + "" : key3, value);

// node_modules/@wodzik/cubecore/core/geometry.js
var FACES = ["U", "R", "F", "D", "L", "B"];
var FACE_NORMAL = {
  U: [0, 1, 0],
  R: [1, 0, 0],
  F: [0, 0, 1],
  D: [0, -1, 0],
  L: [-1, 0, 0],
  B: [0, 0, -1]
};
function faceletPosition(face, row, col) {
  switch (face) {
    case "U":
      return [col - 1, 1, row - 1];
    case "R":
      return [1, 1 - row, 1 - col];
    case "F":
      return [col - 1, 1 - row, 1];
    case "D":
      return [col - 1, -1, 1 - row];
    case "L":
      return [-1, 1 - row, col - 1];
    case "B":
      return [1 - col, 1 - row, -1];
  }
}
var FACELETS = FACES.flatMap((face, f) => Array.from({ length: 9 }, (_, i) => ({
  index: f * 9 + i,
  face,
  pos: faceletPosition(face, Math.floor(i / 3), i % 3),
  normal: FACE_NORMAL[face]
})));
var FACELET_COUNT = 54;
var key = (pos, normal) => `${pos.join(",")}|${normal.join(",")}`;
var BY_POS_NORMAL = new Map(FACELETS.map((f) => [key(f.pos, f.normal), f.index]));
function faceletAt(pos, normal) {
  return BY_POS_NORMAL.get(key(pos, normal)) ?? -1;
}
function faceOfNormal(n) {
  return FACES.find((f) => FACE_NORMAL[f].every((c, i) => c === n[i]));
}
function quarter(v, axis) {
  const [x, y, z] = v;
  switch (axis) {
    case 0:
      return [x, -z, y];
    case 1:
      return [z, y, -x];
    case 2:
      return [-y, x, z];
  }
}
function rotate(v, axis, q) {
  let out = v;
  for (let i = 0; i < (q % 4 + 4) % 4; i++)
    out = quarter(out, axis);
  return out;
}
var IDENTITY = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1]
];
function apply(m, v) {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]
  ];
}
function rotationMatrix(axis, q) {
  const cols = [rotate([1, 0, 0], axis, q), rotate([0, 1, 0], axis, q), rotate([0, 0, 1], axis, q)];
  return [
    [cols[0][0], cols[1][0], cols[2][0]],
    [cols[0][1], cols[1][1], cols[2][1]],
    [cols[0][2], cols[1][2], cols[2][2]]
  ];
}
function multiply(a, b) {
  const row = (i) => [0, 1, 2].map((j) => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j]);
  return [row(0), row(1), row(2)];
}
var CUBIES = (() => {
  const map = /* @__PURE__ */ new Map();
  for (const f of FACELETS) {
    const k = f.pos.join(",");
    let c = map.get(k);
    if (!c) {
      const nonZero = f.pos.filter((v) => v !== 0).length;
      c = { pos: f.pos, kind: nonZero === 3 ? "corner" : nonZero === 2 ? "edge" : "center", facelets: [] };
      map.set(k, c);
    }
    c.facelets.push(f.index);
  }
  return [...map.values()];
})();
var CUBIE_OF_FACELET = (() => {
  const out = [];
  for (const c of CUBIES)
    for (const f of c.facelets)
      out[f] = c;
  return out;
})();

// node_modules/@wodzik/cubecore/core/moves.js
var ALL = [-1, 0, 1];
var FAMILY = {
  R: { axis: 0, q: -1, layers: [1], kind: "face" },
  L: { axis: 0, q: 1, layers: [-1], kind: "face" },
  U: { axis: 1, q: -1, layers: [1], kind: "face" },
  D: { axis: 1, q: 1, layers: [-1], kind: "face" },
  F: { axis: 2, q: -1, layers: [1], kind: "face" },
  B: { axis: 2, q: 1, layers: [-1], kind: "face" },
  r: { axis: 0, q: -1, layers: [1, 0], kind: "wide" },
  l: { axis: 0, q: 1, layers: [-1, 0], kind: "wide" },
  u: { axis: 1, q: -1, layers: [1, 0], kind: "wide" },
  d: { axis: 1, q: 1, layers: [-1, 0], kind: "wide" },
  f: { axis: 2, q: -1, layers: [1, 0], kind: "wide" },
  b: { axis: 2, q: 1, layers: [-1, 0], kind: "wide" },
  M: { axis: 0, q: 1, layers: [0], kind: "slice" },
  E: { axis: 1, q: 1, layers: [0], kind: "slice" },
  S: { axis: 2, q: -1, layers: [0], kind: "slice" },
  x: { axis: 0, q: -1, layers: ALL, kind: "rotation" },
  y: { axis: 1, q: -1, layers: ALL, kind: "rotation" },
  z: { axis: 2, q: -1, layers: ALL, kind: "rotation" }
};
var MOVE_FAMILIES = Object.keys(FAMILY);
function identityPermutation() {
  return Uint8Array.from({ length: FACELET_COUNT }, (_, i) => i);
}
function composePermutations(a, b) {
  const out = new Uint8Array(FACELET_COUNT);
  for (let i = 0; i < FACELET_COUNT; i++)
    out[i] = a[b[i]];
  return out;
}
function quarterPermutation(def) {
  const perm = identityPermutation();
  for (const f of FACELETS) {
    if (!def.layers.includes(f.pos[def.axis]))
      continue;
    const dest = faceletAt(rotate(f.pos, def.axis, def.q), rotate(f.normal, def.axis, def.q));
    perm[dest] = f.index;
  }
  return perm;
}
var PERMS = /* @__PURE__ */ new Map();
for (const family of MOVE_FAMILIES) {
  const q1 = quarterPermutation(FAMILY[family]);
  const q2 = composePermutations(q1, q1);
  const q3 = composePermutations(q2, q1);
  PERMS.set(`${family}1`, q1);
  PERMS.set(`${family}2`, q2);
  PERMS.set(`${family}-1`, q3);
}
function movePermutation(move) {
  return PERMS.get(`${move.family}${move.amount}`);
}
function invertMove(move) {
  const out = { family: move.family, amount: move.amount === 2 ? 2 : -move.amount };
  if (move.written !== void 0)
    out.written = -move.written;
  return out;
}
function toAmount(quarters) {
  const n = (quarters % 4 + 4) % 4;
  return n === 0 ? null : n === 1 ? 1 : n === 2 ? 2 : -1;
}

// node_modules/@wodzik/cubecore/core/notation.js
var NotationError = class extends Error {
  constructor(message, position) {
    super(`${message} (at ${position})`);
    __publicField(this, "position");
    this.position = position;
  }
};
var FACE_LETTERS = "URFDLB";
var WIDE_LETTERS = "urfdlb";
var OTHER_LETTERS = "MESxyz";
var Parser = class {
  constructor(text2) {
    __publicField(this, "text");
    __publicField(this, "pos", 0);
    __publicField(this, "comments", []);
    this.text = text2;
  }
  parse() {
    const items = this.sequence(null);
    this.skipSpace();
    if (this.pos < this.text.length)
      throw new NotationError(`Unexpected "${this.text[this.pos]}"`, this.pos);
    return items;
  }
  skipSpace() {
    while (this.pos < this.text.length) {
      const c = this.text[this.pos];
      if (c === "/" && this.text[this.pos + 1] === "/") {
        const start = this.pos;
        while (this.pos < this.text.length && this.text[this.pos] !== "\n")
          this.pos++;
        this.comments.push({ start, end: this.pos, text: this.text.slice(start + 2, this.pos).trim() });
      } else if (/\s/.test(c))
        this.pos++;
      else
        break;
    }
  }
  /** Items until `stop` (one of the given closing characters) or end of input. */
  sequence(stop) {
    const out = [];
    for (; ; ) {
      this.skipSpace();
      const c = this.text[this.pos];
      if (c === void 0 || stop !== null && stop.includes(c))
        return out;
      if (c === "(") {
        this.pos++;
        const inner = this.sequence(")");
        this.expect(")");
        out.push(...repeat(inner, this.count()));
      } else if (c === "[") {
        this.pos++;
        const a = this.sequence(",:");
        const sep = this.text[this.pos];
        if (sep !== "," && sep !== ":")
          throw new NotationError('Expected "," or ":" in brackets', this.pos);
        this.pos++;
        const b = this.sequence("]");
        this.expect("]");
        const group = sep === "," ? [...a, ...b, ...invertItems(a), ...invertItems(b)] : [...a, ...b, ...invertItems(a)];
        out.push(...repeat(group, this.count()));
      } else if (c === ".") {
        out.push({ pause: true, start: this.pos, end: this.pos + 1 });
        this.pos++;
      } else {
        const start = this.pos;
        const m = this.move();
        if (m)
          out.push({ move: m, start, end: this.pos });
      }
    }
  }
  expect(c) {
    this.skipSpace();
    if (this.text[this.pos] !== c)
      throw new NotationError(`Expected "${c}"`, this.pos);
    this.pos++;
  }
  count() {
    const m = /^\d+/.exec(this.text.slice(this.pos));
    if (!m)
      return 1;
    this.pos += m[0].length;
    return Number(m[0]);
  }
  move() {
    const start = this.pos;
    const c = this.text[this.pos];
    let family;
    if (FACE_LETTERS.includes(c)) {
      this.pos++;
      if (this.text[this.pos] === "w") {
        this.pos++;
        family = c.toLowerCase();
      } else
        family = c;
    } else if (WIDE_LETTERS.includes(c) || OTHER_LETTERS.includes(c)) {
      this.pos++;
      family = c;
    } else {
      throw new NotationError(`Unknown move "${c}"`, start);
    }
    let quarters = this.count();
    if (/['’′]/.test(this.text[this.pos] ?? "")) {
      this.pos++;
      quarters = -quarters;
    }
    const amount = toAmount(quarters);
    if (amount === null)
      return null;
    const plain = amount === -1 ? -1 : amount;
    return quarters === plain ? { family, amount } : { family, amount, written: quarters };
  }
};
function repeat(items, n) {
  const out = [];
  for (let i = 0; i < n; i++)
    out.push(...items);
  return out;
}
function invertItems(items) {
  return [...items].reverse().map((it) => "move" in it ? { ...it, move: invertMove(it.move) } : it);
}
function parseAlgDocument(text2) {
  const parser = new Parser(text2);
  const items = parser.parse();
  const moves = [], sources = [], pausesBefore = [];
  let beats = 0;
  for (const it of items) {
    if ("pause" in it)
      beats++;
    else {
      moves.push(it.move);
      sources.push({ start: it.start, end: it.end });
      pausesBefore.push(beats);
      beats = 0;
    }
  }
  return { moves, sources, pausesBefore, comments: parser.comments };
}
function parseAlg(text2) {
  return parseAlgDocument(text2).moves;
}
function invert(moves) {
  return [...moves].reverse().map(invertMove);
}

// node_modules/@wodzik/cubecore/core/state.js
function solvedState() {
  return Uint8Array.from({ length: FACELET_COUNT }, (_, i) => i);
}
var colorOf = (sticker) => sticker / 9 | 0;
var colorAt = (state, i) => colorOf(state[i]);
function applyPermutation(state, perm) {
  const out = new Uint8Array(FACELET_COUNT);
  for (let i = 0; i < FACELET_COUNT; i++)
    out[i] = state[perm[i]];
  return out;
}
function applyMove(state, move) {
  return applyPermutation(state, movePermutation(move));
}
function applyMoves(state, moves) {
  let s = state;
  for (const m of typeof moves === "string" ? parseAlg(moves) : moves)
    s = applyMove(s, m);
  return s;
}
function isSolved(state) {
  for (let f = 0; f < 6; f++) {
    const c = colorAt(state, f * 9 + 4);
    for (let i = 0; i < 9; i++)
      if (colorAt(state, f * 9 + i) !== c)
        return false;
  }
  return true;
}
function fromFaceletString(text2) {
  if (text2.length !== FACELET_COUNT)
    throw new Error(`Expected ${FACELET_COUNT} facelets, got ${text2.length}`);
  const colors = [...text2].map((c) => {
    const i = FACES.indexOf(c);
    if (i < 0)
      throw new Error(`Unknown facelet "${c}"`);
    return i;
  });
  const homeBySet = /* @__PURE__ */ new Map();
  for (const c of CUBIES)
    homeBySet.set(c.facelets.map((f) => colorOf(f)).sort().join(","), CUBIES.indexOf(c));
  const state = new Uint8Array(FACELET_COUNT);
  const used = /* @__PURE__ */ new Set();
  for (const cubie of CUBIES) {
    const set = cubie.facelets.map((f) => colors[f]).sort().join(",");
    const homeIdx = homeBySet.get(set);
    if (homeIdx === void 0)
      throw new Error(`No piece has colours ${set}`);
    if (used.has(homeIdx))
      throw new Error(`Piece with colours ${set} appears twice`);
    used.add(homeIdx);
    const home2 = CUBIES[homeIdx];
    for (const f of cubie.facelets)
      state[f] = home2.facelets.find((h) => colorOf(h) === colors[f]);
  }
  return state;
}

// node_modules/@wodzik/cubecore/core/frames.js
function buildFrames() {
  const matrices = [IDENTITY];
  const seen = /* @__PURE__ */ new Set([IDENTITY.flat().join(",")]);
  for (let i = 0; i < matrices.length; i++) {
    for (const axis of [0, 1, 2]) {
      const m = multiply(rotationMatrix(axis, 1), matrices[i]);
      const k = m.flat().join(",");
      if (!seen.has(k)) {
        seen.add(k);
        matrices.push(m);
      }
    }
  }
  return matrices.map((matrix, id) => {
    const map = new Uint8Array(FACELET_COUNT);
    for (const f of FACELETS)
      map[f.index] = faceletAt(apply(matrix, f.pos), apply(matrix, f.normal));
    const face = Object.fromEntries(FACES.map((fc) => [fc, faceOfNormal(apply(matrix, FACE_NORMAL[fc]))]));
    return { id, face, map, matrix };
  });
}
var FRAMES = buildFrames();
var IDENTITY_FRAME = FRAMES[0];
function view(state, frame) {
  const out = new Uint8Array(FACELET_COUNT);
  for (let i = 0; i < FACELET_COUNT; i++)
    out[i] = state[frame.map[i]];
  return out;
}
function reframe(state, frame) {
  if (frame === IDENTITY_FRAME)
    return new Uint8Array(state);
  const rename = new Uint8Array(FACELET_COUNT);
  for (let c = 0; c < FACELET_COUNT; c++)
    rename[frame.map[c]] = c;
  const out = new Uint8Array(FACELET_COUNT);
  for (let i = 0; i < FACELET_COUNT; i++)
    out[i] = rename[state[frame.map[i]]];
  return out;
}
function unreframe(state, frame) {
  if (frame === IDENTITY_FRAME)
    return new Uint8Array(state);
  const out = new Uint8Array(FACELET_COUNT);
  for (let i = 0; i < FACELET_COUNT; i++)
    out[frame.map[i]] = frame.map[state[i]];
  return out;
}
var FACE_FAMILY = { U: "U", R: "R", F: "F", D: "D", L: "L", B: "B" };
var WIDE_FAMILY = { U: "u", R: "r", F: "f", D: "d", L: "l", B: "b" };
var SLICE_BY_FACE = { L: ["M", false], R: ["M", true], D: ["E", false], U: ["E", true], F: ["S", false], B: ["S", true] };
var ROTATION_BY_FACE = { R: ["x", false], L: ["x", true], U: ["y", false], D: ["y", true], F: ["z", false], B: ["z", true] };
var FACE_OF_FAMILY = { U: "U", R: "R", F: "F", D: "D", L: "L", B: "B", u: "U", r: "R", f: "F", d: "D", l: "L", b: "B" };
var FOLLOWS = { M: "L", E: "D", S: "F", x: "R", y: "U", z: "F" };
var inv = (a) => a === 2 ? 2 : -a;
function transformMoves(moves, frame) {
  return moves.map((m) => {
    const face = FACE_OF_FAMILY[m.family];
    if (face) {
      const target = frame.face[face];
      return { family: (m.family === m.family.toUpperCase() ? FACE_FAMILY : WIDE_FAMILY)[target], amount: m.amount };
    }
    const follows = FOLLOWS[m.family];
    const [family, flipped] = (m.family === "x" || m.family === "y" || m.family === "z" ? ROTATION_BY_FACE : SLICE_BY_FACE)[frame.face[follows]];
    return { family, amount: flipped ? inv(m.amount) : m.amount };
  });
}

// node_modules/@wodzik/cubecore/core/checks.js
var checks_exports = {};
__export(checks_exports, {
  SLOTS: () => SLOTS,
  U_CORNERS: () => U_CORNERS,
  U_EDGES: () => U_EDGES,
  allSolved: () => allSolved,
  centerIdx: () => centerIdx,
  crossSolved: () => crossSolved,
  cubieAt: () => cubieAt,
  cubieSolved: () => cubieSolved,
  cubiesWhere: () => cubiesWhere,
  edgeOrientedFB: () => edgeOrientedFB,
  edgesOrientedFB: () => edgesOrientedFB,
  f2lSolved: () => f2lSolved,
  faceletOn: () => faceletOn,
  firstLayerSolved: () => firstLayerSolved,
  isSolved: () => isSolved,
  llCornersPermuted: () => llCornersPermuted,
  matchesCenter: () => matchesCenter,
  opposite: () => opposite,
  pairSolved: () => pairSolved,
  slotCornerSolved: () => slotCornerSolved,
  slotEdgeSolved: () => slotEdgeSolved,
  solvedPairs: () => solvedPairs,
  solvedUpToAuf: () => solvedUpToAuf,
  topColor: () => topColor,
  topCornersOriented: () => topCornersOriented,
  topEdgesOriented: () => topEdgesOriented,
  topOriented: () => topOriented,
  upToAuf: () => upToAuf
});
var faceIndex = (face) => FACES.indexOf(face);
var centerIdx = (face) => faceIndex(face) * 9 + 4;
var opposite = (color) => (color + 3) % 6;
function cubieAt(x, y, z) {
  return CUBIES.find((c) => c.pos[0] === x && c.pos[1] === y && c.pos[2] === z);
}
var cubiesWhere = (pred) => CUBIES.filter((c) => pred(c.pos));
function faceletOn(cubie, face) {
  return cubie.facelets.find((f) => FACELETS[f].face === face);
}
var matchesCenter = (s, facelet) => colorAt(s, facelet) === colorAt(s, centerIdx(FACELETS[facelet].face));
var cubieSolved = (s, c) => c.facelets.every((f) => matchesCenter(s, f));
var allSolved = (s, cubies) => cubies.every((c) => cubieSolved(s, c));
var U_TURNS = [[], parseAlg("U"), parseAlg("U2"), parseAlg("U'")];
function upToAuf(s, pred) {
  return U_TURNS.some((t) => pred(t.length ? applyMoves(s, t) : s));
}
var SLOTS = ["FR", "FL", "BR", "BL"];
var SLOT_XZ = { FR: [1, 1], FL: [-1, 1], BR: [1, -1], BL: [-1, -1] };
var slotCorner = (slot) => cubieAt(SLOT_XZ[slot][0], -1, SLOT_XZ[slot][1]);
var slotEdge = (slot) => cubieAt(SLOT_XZ[slot][0], 0, SLOT_XZ[slot][1]);
var CROSS = cubiesWhere((p) => p[1] === -1 && p.filter((v) => v !== 0).length === 2);
var FIRST_LAYER = cubiesWhere((p) => p[1] === -1);
var F2L = cubiesWhere((p) => p[1] <= 0);
var U_CORNERS = cubiesWhere((p) => p[1] === 1 && p[0] !== 0 && p[2] !== 0);
var U_EDGES = cubiesWhere((p) => p[1] === 1 && p[0] === 0 !== (p[2] === 0));
var crossSolved = (s) => allSolved(s, CROSS);
var firstLayerSolved = (s) => allSolved(s, FIRST_LAYER);
var f2lSolved = (s) => allSolved(s, F2L);
var pairSolved = (s, slot) => cubieSolved(s, slotCorner(slot)) && cubieSolved(s, slotEdge(slot));
var slotCornerSolved = (s, slot) => cubieSolved(s, slotCorner(slot));
var slotEdgeSolved = (s, slot) => cubieSolved(s, slotEdge(slot));
var solvedPairs = (s) => SLOTS.filter((slot) => pairSolved(s, slot));
var topColor = (s) => colorAt(s, centerIdx("U"));
var onTop = (s, cubies) => cubies.every((c) => colorAt(s, faceletOn(c, "U")) === topColor(s));
var topOriented = (s) => onTop(s, U_CORNERS) && onTop(s, U_EDGES);
var topCornersOriented = (s) => onTop(s, U_CORNERS);
var topEdgesOriented = (s) => onTop(s, U_EDGES);
var solvedUpToAuf = (s) => upToAuf(s, isSolved);
var llCornersPermuted = (s) => upToAuf(s, (t) => allSolved(t, U_CORNERS));
function edgeOrientedFB(s, edge) {
  const ud = [colorAt(s, centerIdx("U")), colorAt(s, centerIdx("D"))];
  const lr = [colorAt(s, centerIdx("L")), colorAt(s, centerIdx("R"))];
  const primaryFaces = edge.pos[1] !== 0 ? ["U", "D"] : ["F", "B"];
  const primary = edge.facelets.find((f) => primaryFaces.includes(FACELETS[f].face));
  const other = edge.facelets.find((f) => f !== primary);
  const c = colorAt(s, primary);
  if (ud.includes(c))
    return true;
  if (lr.includes(c))
    return false;
  return !ud.includes(colorAt(s, other));
}
var EDGES = CUBIES.filter((c) => c.kind === "edge");
var edgesOrientedFB = (s) => EDGES.every((e) => edgeOrientedFB(s, e));

// node_modules/@wodzik/cubecore/core/cubies.js
var CORNER_FACELETS = [
  [8, 9, 20],
  [6, 18, 38],
  [0, 36, 47],
  [2, 45, 11],
  [29, 26, 15],
  [27, 44, 24],
  [33, 53, 42],
  [35, 17, 51]
];
var EDGE_FACELETS = [
  [5, 10],
  [7, 19],
  [3, 37],
  [1, 46],
  [32, 16],
  [28, 25],
  [30, 43],
  [34, 52],
  [23, 12],
  [21, 41],
  [50, 39],
  [48, 14]
];
var centresHome = (s) => [0, 1, 2, 3, 4, 5].every((f) => s[f * 9 + 4] === f * 9 + 4);
function toCubies(state) {
  const frame = FRAMES.find((f) => centresHome(view(state, f)));
  if (!frame)
    return null;
  const s = view(state, frame);
  const cp = [], co = [], ep = [], eo = [];
  for (const pos of CORNER_FACELETS) {
    const st = pos.map((f) => s[f]);
    const j = CORNER_FACELETS.findIndex((home3) => home3.includes(st[0]));
    if (j < 0)
      return null;
    const home2 = CORNER_FACELETS[j];
    const k = st.indexOf(home2[0]);
    if (k < 0 || st[(k + 1) % 3] !== home2[1] || st[(k + 2) % 3] !== home2[2])
      return null;
    cp.push(j);
    co.push(k);
  }
  for (const pos of EDGE_FACELETS) {
    const st = pos.map((f) => s[f]);
    const j = EDGE_FACELETS.findIndex((home3) => home3.includes(st[0]));
    if (j < 0)
      return null;
    const home2 = EDGE_FACELETS[j];
    const flip = st[0] === home2[0] ? 0 : 1;
    if (st[1 - flip] !== home2[1])
      return null;
    ep.push(j);
    eo.push(flip);
  }
  if (new Set(cp).size !== 8 || new Set(ep).size !== 12)
    return null;
  return { frame, cp, co, ep, eo };
}

// node_modules/@wodzik/cubecore/core/stages.js
var edgePiece = (id) => ({ kind: "edge", id });
var cornerPiece = (id) => ({ kind: "corner", id });
var PIECE = {
  UR: edgePiece(0),
  UF: edgePiece(1),
  UL: edgePiece(2),
  UB: edgePiece(3),
  DR: edgePiece(4),
  DF: edgePiece(5),
  DL: edgePiece(6),
  DB: edgePiece(7),
  FR: edgePiece(8),
  FL: edgePiece(9),
  BL: edgePiece(10),
  BR: edgePiece(11),
  URF: cornerPiece(0),
  UFL: cornerPiece(1),
  ULB: cornerPiece(2),
  UBR: cornerPiece(3),
  DFR: cornerPiece(4),
  DLF: cornerPiece(5),
  DBL: cornerPiece(6),
  DRB: cornerPiece(7)
};

// node_modules/@wodzik/cubecore/solve/pieces.js
var FACE_ORDER = ["U", "R", "F", "D", "L", "B"];
var MOVES = FACE_ORDER.flatMap((family) => [1, 2, -1].map((amount) => ({ family, amount })));
var SOLVED_CC = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: Array.from({ length: 12 }, (_, i) => i), eo: new Array(12).fill(0) };
var MOVE_CC = MOVES.map((m) => {
  const c = toCubies(applyMove(solvedState(), m));
  return { cp: c.cp, co: c.co, ep: c.ep, eo: c.eo };
});

// node_modules/@wodzik/cubecore/solve/stage.js
var SOLVED_STATE = solvedState();
var randomStateHook = null;
var N_MOVES = 18;
var EDGE_NEXT = new Uint8Array(24 * N_MOVES);
var CORNER_NEXT = new Uint8Array(24 * N_MOVES);
var FLIP_NEXT = new Uint16Array(2048 * N_MOVES);
MOVE_CC.forEach((b, m) => {
  for (let i = 0; i < 12; i++) {
    const from = b.ep[i];
    for (let o = 0; o < 2; o++)
      EDGE_NEXT[(from * 2 + o) * N_MOVES + m] = i * 2 + (o + b.eo[i]) % 2;
  }
  for (let i = 0; i < 8; i++) {
    const from = b.cp[i];
    for (let o = 0; o < 3; o++)
      CORNER_NEXT[(from * 3 + o) * N_MOVES + m] = i * 3 + (o + b.co[i]) % 3;
  }
  for (let f = 0; f < 2048; f++) {
    const eo = new Array(12).fill(0);
    for (let i = 10, t = f; i >= 0; i--, t >>= 1)
      eo[i] = t & 1;
    eo[11] = eo.reduce((a, x) => a + x, 0) % 2;
    let g = 0;
    for (let i = 0; i < 11; i++)
      g = g * 2 + (eo[b.ep[i]] + b.eo[i]) % 2;
    FLIP_NEXT[f * N_MOVES + m] = g;
  }
});
var home = (p) => p.kind === "edge" ? p.id * 2 : p.id * 3;
var next = (p, value, m) => (p.kind === "edge" ? EDGE_NEXT : CORNER_NEXT)[value * N_MOVES + m];
var tableCache = /* @__PURE__ */ new Map();
var TABLE_VERSION = 1;
var groupKey = (pieces, goals, moves) => `v${TABLE_VERSION}:${pieces.map((p) => `${p.kind[0]}${p.id}`).join(",")}` + (goals ? `|g:${goals.map((g) => g.join(".")).join(";")}` : "") + (moves ? `|m:${moves.join(".")}` : "");
function groupTable(pieces, goals, moves) {
  const key3 = groupKey(pieces, goals, moves);
  const usable = moves ?? Array.from({ length: N_MOVES }, (_, m) => m);
  const cached = tableCache.get(key3);
  if (cached)
    return cached;
  const k = pieces.length;
  const size = 24 ** k;
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  const tables = pieces.map((p) => p.kind === "edge" ? EDGE_NEXT : CORNER_NEXT);
  const scales = pieces.map((_, i) => 24 ** i);
  const starts = (goals ?? [pieces.map(home)]).map((vals) => vals.reduce((acc, v, i) => acc + v * scales[i], 0));
  let head = 0, tail = 0;
  for (const start of starts) {
    if (dist[start] === 0)
      continue;
    dist[start] = 0;
    queue[tail++] = start;
  }
  const split = Math.min(3, k);
  const lowSize = 24 ** split;
  const part = (from, to) => {
    const n = 24 ** (to - from);
    const out = new Int32Array(n * N_MOVES);
    for (let i = 0; i < n; i++)
      for (const m of usable) {
        let idx = 0;
        for (let p = from, t = i; p < to; p++, t = Math.floor(t / 24))
          idx += tables[p][t % 24 * N_MOVES + m] * scales[p];
        out[i * N_MOVES + m] = idx;
      }
    return out;
  };
  const low = part(0, split);
  const high = part(split, k);
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const h = s / lowSize | 0;
    const l = (s - h * lowSize) * N_MOVES;
    for (const m of usable) {
      const idx = low[l + m] + high[h * N_MOVES + m];
      if (dist[idx] < 0) {
        dist[idx] = d;
        queue[tail++] = idx;
      }
    }
  }
  tableCache.set(key3, dist);
  return dist;
}
var flipTable = null;
function flipDistances() {
  if (flipTable)
    return flipTable;
  const dist = new Int8Array(2048).fill(-1);
  const queue = [0];
  dist[0] = 0;
  for (let h = 0; h < queue.length; h++) {
    const f = queue[h];
    for (let m = 0; m < N_MOVES; m++) {
      const g = FLIP_NEXT[f * N_MOVES + m];
      if (dist[g] < 0) {
        dist[g] = dist[f] + 1;
        queue.push(g);
      }
    }
  }
  return flipTable = dist;
}
var E = (id) => ({ kind: "edge", id });
var C = (id) => ({ kind: "corner", id });
var CROSS2 = [E(4), E(5), E(6), E(7)];
var SLOT = {
  FR: { edge: E(8), corner: C(4) },
  FL: { edge: E(9), corner: C(5) },
  BL: { edge: E(10), corner: C(6) },
  BR: { edge: E(11), corner: C(7) }
};
var STAGES = {
  cross: () => ({ name: "cross", pieces: CROSS2, groups: [[0, 1, 2, 3]] }),
  eocross: () => ({ name: "eocross", pieces: CROSS2, eo: true, groups: [[0, 1, 2, 3]] }),
  xcross: (slot = "FR") => ({
    name: `xcross-${slot}`,
    pieces: [...CROSS2, SLOT[slot].edge, SLOT[slot].corner],
    groups: [[0, 1, 2, 3, 4], [0, 1, 2, 3, 5]]
  }),
  xxcross: (a = "FR", b = "FL") => ({
    name: `xxcross-${a}-${b}`,
    pieces: [...CROSS2, SLOT[a].edge, SLOT[a].corner, SLOT[b].edge, SLOT[b].corner],
    groups: [[0, 1, 2, 3, 4], [0, 1, 2, 3, 5], [0, 1, 2, 3, 6], [0, 1, 2, 3, 7]]
  }),
  /** One F2L slot on its own (edge + corner in place). */
  slot: (slot = "FR") => ({ name: `slot-${slot}`, pieces: [SLOT[slot].edge, SLOT[slot].corner], groups: [[0, 1]] }),
  /** Roux first block: DL, FL, BL edges and the DLF, DBL corners. */
  "roux-fb": () => ({ name: "roux-fb", pieces: [E(6), E(9), E(10), C(5), C(6)], groups: [[0, 1, 2, 3, 4]] }),
  /**
   * Both Roux blocks (first + second: DR, FR, BR edges, DFR, DRB corners) —
   * for second-block practice from a solved first block. From a full
   * scramble the optimum is long (~15+) and the search slow.
   */
  "roux-blocks": () => ({
    name: "roux-blocks",
    pieces: [E(6), E(9), E(10), C(5), C(6), E(4), E(8), E(11), C(4), C(7)],
    groups: [[0, 1, 2, 3, 4], [5, 6, 7, 8, 9]]
  })
};
function allowedMoves(def) {
  return MOVES.map((m, i) => !def.moves || def.moves.includes(m.family) ? i : -1).filter((i) => i >= 0);
}
function goalPlacements(def) {
  return def.goals?.map((alg) => {
    let vals = def.pieces.map(home);
    for (const mv of parseAlg(alg)) {
      const m = MOVES.findIndex((x) => x.family === mv.family && x.amount === mv.amount);
      if (m < 0)
        throw new Error(`Stage goals take face turns only: ${alg}`);
      vals = vals.map((v, i) => next(def.pieces[i], v, m));
    }
    return vals;
  });
}
var StageSolver = class {
  constructor(def) {
    __publicField(this, "def");
    __publicField(this, "tables");
    __publicField(this, "goal");
    /** Goal placements (values of all pieces), when the stage has several (`def.goals`). */
    __publicField(this, "goalSet");
    /** Move indices the search may use (`def.moves`; the tables stay the all-moves ones — still a valid lower bound). */
    __publicField(this, "allowed");
    this.def = def;
    this.goal = def.pieces.map(home);
    const goals = goalPlacements(def);
    this.goalSet = goals ? new Set(goals.map((g) => g.join(","))) : null;
    this.allowed = allowedMoves(def);
    this.tables = def.groups.map((g) => groupTable(g.map((i) => def.pieces[i]), goals?.map((vals) => g.map((i) => vals[i])), def.moves ? this.allowed : void 0));
    if (def.eo)
      flipDistances();
  }
  isGoal(vals) {
    return this.goalSet ? this.goalSet.has(vals.join(",")) : vals.every((v, i) => v === this.goal[i]);
  }
  /** Values of the tracked pieces (and flip) in `state`, seen through `frame`. */
  read(state, frame) {
    const c = toCubies(reframe(state, frame));
    if (!c)
      return null;
    const vals = this.def.pieces.map((p) => {
      if (p.kind === "edge") {
        const pos2 = c.ep.indexOf(p.id);
        return pos2 * 2 + c.eo[pos2];
      }
      const pos = c.cp.indexOf(p.id);
      return pos * 3 + c.co[pos];
    });
    const flip = c.eo.slice(0, 11).reduce((a, x) => a * 2 + x, 0);
    return { vals, flip, centres: c.frame };
  }
  h(vals, flip) {
    let best = this.def.eo ? flipTable[flip] : 0;
    this.def.groups.forEach((g, gi) => {
      let idx = 0, scale = 1;
      for (const i of g) {
        idx += vals[i] * scale;
        scale *= 24;
      }
      const d = this.tables[gi][idx];
      if (d < 0)
        best = 99;
      else if (d > best)
        best = d;
    });
    return best;
  }
  /** Solutions of length exactly `depth` from values (all, or stop at the first). */
  search(vals, flip, depth, all, limit) {
    const found = [];
    const path = [];
    const k = vals.length;
    const stack = Array.from({ length: depth + 1 }, () => new Array(k).fill(0));
    stack[0] = [...vals];
    const rec = (d, remaining, f, last) => {
      const cur = stack[d];
      if (remaining === 0) {
        if (this.isGoal(cur) && (!this.def.eo || f === 0)) {
          found.push([...path]);
          return !all || found.length >= limit;
        }
        return false;
      }
      if (this.h(cur, f) > remaining)
        return false;
      const nextVals = stack[d + 1];
      for (const m of this.allowed) {
        const face = Math.floor(m / 3);
        if (last >= 0 && (face === last || face === last - 3))
          continue;
        for (let i = 0; i < k; i++)
          nextVals[i] = next(this.def.pieces[i], cur[i], m);
        path.push(m);
        if (rec(d + 1, remaining - 1, this.def.eo ? FLIP_NEXT[f * N_MOVES + m] : 0, face))
          return true;
        path.pop();
      }
      return false;
    };
    rec(0, depth, flip, -1);
    return found;
  }
  optimal(vals, flip, maxDepth, all, limit) {
    for (let d = this.h(vals, flip); d <= maxDepth; d++) {
      const s = this.search(vals, flip, d, all, limit);
      if (s.length)
        return s;
    }
    return [];
  }
  /**
   * The frames to try: `frame`, or for an x-neutral stage every frame with
   * the same L and R (the block on the L colour with any bottom colour).
   */
  frames(frame) {
    return this.def.neutral === "x" ? FRAMES.filter((f) => f.face.L === frame.face.L && f.face.R === frame.face.R) : [frame];
  }
  distanceIn(state, frame, maxDepth) {
    const r = this.read(state, frame);
    if (!r)
      return -1;
    const s = this.optimal(r.vals, r.flip, maxDepth, false, 1);
    return s.length ? s[0].length : -1;
  }
  /** Fewest moves to finish the stage (−1 if not found within maxDepth). An x-neutral stage takes the best block. */
  distance(state, options = {}) {
    const ds = this.frames(options.frame ?? IDENTITY_FRAME).map((f) => this.distanceIn(state, f, options.maxDepth ?? 20)).filter((d) => d >= 0);
    return ds.length ? Math.min(...ds) : -1;
  }
  /** Optimal solutions (face turns, in the cube's own frame); for an x-neutral stage, those of the best blocks. */
  solve(state, options = {}) {
    const frames = this.frames(options.frame ?? IDENTITY_FRAME);
    const best = frames.length > 1 ? this.distance(state, options) : -1;
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const frame of frames) {
      if (frames.length > 1 && this.distanceIn(state, frame, options.maxDepth ?? 20) !== best)
        continue;
      const r = this.read(state, frame);
      if (!r)
        continue;
      const sols = this.optimal(r.vals, r.flip, options.maxDepth ?? 20, options.all ?? false, options.limit ?? 256);
      for (const sol of sols) {
        let moves = sol.map((m) => MOVES[m]);
        if (r.centres !== IDENTITY_FRAME)
          moves = transformMoves(moves, r.centres);
        if (frame !== IDENTITY_FRAME)
          moves = transformMoves(moves, frame);
        const key3 = moves.map((m) => `${m.family}${m.amount}`).join(" ");
        if (seen.has(key3))
          continue;
        seen.add(key3);
        out.push(moves);
      }
      if (!options.all && out.length)
        break;
    }
    return out;
  }
  /**
   * A whole random state whose stage takes exactly `depth` moves — for
   * x-neutral stages, where the best block depends on pieces outside the
   * tracked set. Uniform where levels are common; short levels come from
   * random walks, the rarest deep ones one move beyond a shallower case.
   */
  sampleState(depth, random = Math.random, draw = () => randomStateHook(random), attempts = 3e3) {
    for (let a = 0; a < attempts; a++) {
      const s = draw(random);
      if (this.distance(s, { maxDepth: depth }) === depth)
        return s;
    }
    const faceMoves = MOVES;
    for (let a = 0; a < attempts; a++) {
      let s = SOLVED_STATE;
      let last = -1;
      for (let d = 0; d < depth + 2; d++) {
        let m;
        do
          m = Math.floor(random() * N_MOVES);
        while (last >= 0 && Math.floor(m / 3) === last);
        last = Math.floor(m / 3);
        s = applyMoves(s, [faceMoves[m]]);
        if (d + 1 >= depth && this.distance(s, { maxDepth: depth }) === depth)
          return s;
      }
    }
    if (depth > 1) {
      for (let a = 0; a < 50; a++) {
        const shallower = this.sampleState(depth - 1, random, draw, 300);
        if (!shallower)
          break;
        for (const m of [...faceMoves].sort(() => random() - 0.5)) {
          const s = applyMoves(shallower, [m]);
          if (this.distance(s, { maxDepth: depth }) === depth)
            return s;
        }
      }
    }
    return null;
  }
  /** The first moves of every optimal solution — "what's a best next move from here?" */
  nextMoves(state, options = {}) {
    const seen = /* @__PURE__ */ new Map();
    for (const s of this.solve(state, { ...options, all: true }))
      if (s[0])
        seen.set(`${s[0].family}${s[0].amount}`, s[0]);
    return [...seen.values()];
  }
  /**
   * A random placement of the tracked pieces that takes exactly `depth` moves
   * (canonical frame): piece → value (pos × orientations + ori), plus the
   * flip coordinate of all edges for EO stages. Uniform rejection sampling;
   * very short depths fall back to random walks.
   */
  sample(depth, random = Math.random, attempts = 4e3) {
    const evaluate = (vals, flip) => {
      const s = this.optimal(vals, flip, depth, false, 1);
      return s.length ? s[0].length : Infinity;
    };
    const placement = (vals, flip) => ({
      pieces: new Map(this.def.pieces.map((p, i) => [p, vals[i]])),
      ...this.def.eo ? { flip } : {}
    });
    const seeds = this.def.seeds?.[depth];
    if (seeds?.length) {
      const [valsText, flipText] = seeds[Math.floor(random() * seeds.length)].split(":");
      const vals = valsText.split(".").map(Number);
      const flip = Number(flipText ?? 0);
      if (evaluate(vals, flip) === depth)
        return placement(vals, flip);
    }
    for (let a = 0; a < attempts; a++) {
      const keep = new Set(this.def.keep ?? []);
      const usedE = new Set(this.def.pieces.filter((p, i) => keep.has(i) && p.kind === "edge").map((p) => p.id));
      const usedC = new Set(this.def.pieces.filter((p, i) => keep.has(i) && p.kind === "corner").map((p) => p.id));
      const vals = this.def.pieces.map((p, i) => {
        if (keep.has(i))
          return home(p);
        const n = p.kind === "edge" ? 12 : 8, used = p.kind === "edge" ? usedE : usedC;
        let pos;
        do
          pos = Math.floor(random() * n);
        while (used.has(pos));
        used.add(pos);
        return pos * (p.kind === "edge" ? 2 : 3) + Math.floor(random() * (p.kind === "edge" ? 2 : 3));
      });
      const flip = this.def.eo ? Math.floor(random() * 2048) : 0;
      if (this.def.eo) {
        const eo = flipBits(flip);
        this.def.pieces.forEach((p, i) => {
          if (p.kind === "edge")
            vals[i] = (vals[i] >> 1) * 2 + eo[vals[i] >> 1];
        });
      }
      if (evaluate(vals, flip) === depth)
        return placement(vals, flip);
    }
    for (let a = 0; a < attempts; a++) {
      let vals = [...this.goal];
      let flip = 0;
      let last = -1;
      for (let d = 0; d < depth; d++) {
        let m;
        do
          m = Math.floor(random() * N_MOVES);
        while (last >= 0 && (Math.floor(m / 3) === last || Math.floor(m / 3) === last - 3));
        last = Math.floor(m / 3);
        vals = vals.map((v, i) => next(this.def.pieces[i], v, m));
        flip = FLIP_NEXT[flip * N_MOVES + m];
      }
      if (evaluate(vals, this.def.eo ? flip : 0) === depth)
        return placement(vals, this.def.eo ? flip : 0);
    }
    if (depth > 1) {
      for (let a = 0; a < 200; a++) {
        const shallower = this.sample(depth - 1, random, 200);
        if (!shallower)
          break;
        const vals0 = this.def.pieces.map((p) => shallower.pieces.get(p));
        const flip0 = shallower.flip ?? 0;
        const order = Array.from({ length: N_MOVES }, (_, i) => i).sort(() => random() - 0.5);
        for (const m of order) {
          const vals = vals0.map((v, i) => next(this.def.pieces[i], v, m));
          const flip = this.def.eo ? FLIP_NEXT[flip0 * N_MOVES + m] : 0;
          if (evaluate(vals, flip) === depth)
            return placement(vals, flip);
        }
      }
    }
    return null;
  }
};
function flipBits(flip) {
  const eo = new Array(12).fill(0);
  for (let i = 10, t = flip; i >= 0; i--, t >>= 1)
    eo[i] = t & 1;
  eo[11] = eo.reduce((a, x) => a + x, 0) % 2;
  return eo;
}
var solvers = /* @__PURE__ */ new Map();
function stageSolver(def) {
  const key3 = JSON.stringify(def);
  let s = solvers.get(key3);
  if (!s)
    solvers.set(key3, s = new StageSolver(def));
  return s;
}

// node_modules/@wodzik/cubecore/solve/lse.js
var LSE_MOVES = parseAlg("U U2 U' M M2 M'");
var X_TURNS = ["", "x", "x2", "x'"];
var BLOCK_FACELETS = [4, 6, 8, 9, 10, 11].flatMap((e) => EDGE_FACELETS[e]).concat([4, 5, 6, 7].flatMap((c) => CORNER_FACELETS[c]));
var LSE_SLOTS = [1, 3, 5, 7, 2, 0];
var REFERENCE = new Set(EDGE_FACELETS.map((f) => f[0]));
var UL = new Set(EDGE_FACELETS[2]);
var UR = new Set(EDGE_FACELETS[0]);
var CENTRES = [4, 13, 22, 31, 40, 49];
var U_CORNERS2 = [0, 1, 2, 3].flatMap((c) => CORNER_FACELETS[c]);
function blocksHome(state) {
  for (const x of X_TURNS) {
    const t = x ? applyMoves(state, x) : state;
    if (BLOCK_FACELETS.every((f) => t[f] === f))
      return t;
  }
  return null;
}
function lseKey(s) {
  const edges = LSE_SLOTS.map((j) => `${s[EDGE_FACELETS[j][0]]}`).join(".");
  return `${edges}|${CENTRES.map((c) => s[c]).join(".")}|${U_CORNERS2.map((f) => s[f]).join(".")}`;
}
function eolrKey(s) {
  const eo = LSE_SLOTS.map((j) => REFERENCE.has(s[EDGE_FACELETS[j][0]]) ? 0 : 1).join("");
  const at = (piece) => LSE_SLOTS.findIndex((j) => piece.has(s[EDGE_FACELETS[j][0]]));
  return `${eo}|${at(UL)}${at(UR)}|${CENTRES.map((c) => s[c]).join(".")}|${U_CORNERS2.map((f) => s[f]).join(".")}`;
}
var LseSolver = class {
  constructor(def) {
    __publicField(this, "def");
    __publicField(this, "key");
    /** feature → distance and one state with those features */
    __publicField(this, "table", /* @__PURE__ */ new Map());
    __publicField(this, "byDepth", []);
    this.def = def;
    this.key = def.features === "lse" ? lseKey : eolrKey;
    const keyFn = this.key;
    let frontier = [];
    for (const g of def.goals) {
      const s = applyMoves(solvedState(), g);
      const k = keyFn(s);
      if (!this.table.has(k)) {
        this.table.set(k, { d: 0, state: s });
        frontier.push(s);
      }
    }
    for (let d = 0; frontier.length; d++) {
      this.byDepth[d] = frontier;
      const next2 = [];
      for (const s of frontier) {
        for (const m of LSE_MOVES) {
          const t = applyMove(s, m);
          const k = keyFn(t);
          if (!this.table.has(k)) {
            this.table.set(k, { d: d + 1, state: t });
            next2.push(t);
          }
        }
      }
      frontier = next2;
    }
  }
  /** Deepest level. */
  get maxDepth() {
    return this.byDepth.length - 1;
  }
  canonical(state, frame) {
    return blocksHome(frame === IDENTITY_FRAME ? state : reframe(state, frame));
  }
  /** Fewest M / U moves to the stage (−1 if the blocks and CMLL aren't solved). */
  distance(state, options = {}) {
    const s = this.canonical(state, options.frame ?? IDENTITY_FRAME);
    return s ? this.table.get(this.key(s))?.d ?? -1 : -1;
  }
  /** Optimal solutions in M and U moves (every one with `all`). */
  solve(state, options = {}) {
    const start = this.canonical(state, options.frame ?? IDENTITY_FRAME);
    if (!start)
      return [];
    const d0 = this.table.get(this.key(start))?.d;
    if (d0 === void 0)
      return [];
    const limit = options.all ? options.limit ?? 256 : 1;
    const out = [];
    const walk = (s, d, path) => {
      if (out.length >= limit)
        return;
      if (d === 0)
        return void out.push([...path]);
      for (const m of LSE_MOVES) {
        if (path.length && path[path.length - 1].family === m.family)
          continue;
        const t = applyMove(s, m);
        if (this.table.get(this.key(t))?.d === d - 1)
          walk(t, d - 1, [...path, m]);
      }
    };
    walk(start, d0, []);
    return out;
  }
  nextMoves(state, options = {}) {
    const seen = /* @__PURE__ */ new Map();
    for (const s of this.solve(state, { ...options, all: true }))
      if (s[0])
        seen.set(`${s[0].family}${s[0].amount}`, s[0]);
    return [...seen.values()];
  }
  /**
   * A case exactly `depth` M / U moves from the stage, as a state a cube
   * can show with its centres home (turned by x when the case has the M
   * slice off) — ready for a scramble. `frame` puts it on another face.
   */
  sampleState(depth, random = Math.random, frame = IDENTITY_FRAME) {
    const level = this.byDepth[depth];
    if (!level?.length)
      return null;
    let s = level[Math.floor(random() * level.length)];
    for (const x of X_TURNS) {
      const t = x ? applyMoves(s, x) : s;
      if (CENTRES.every((c) => t[c] === c)) {
        s = t;
        break;
      }
    }
    return frame === IDENTITY_FRAME ? s : unreframe(s, frame);
  }
};
var lseSolvers = /* @__PURE__ */ new Map();
function lseSolver(def) {
  const key3 = JSON.stringify(def);
  let s = lseSolvers.get(key3);
  if (!s)
    lseSolvers.set(key3, s = new LseSolver(def));
  return s;
}

// node_modules/@wodzik/cubecore/roux/cmllData.js
var CMLL_CASES = [
  { id: "O Adjacent", group: "Solved", alg: "R U R' F' R U R' U' R' F R2 U' R'" },
  { id: "O Diagonal", group: "Solved", alg: "F R U' R' U' R U R' F' R U R' U' R' F R F'" },
  { id: "H Columns", group: "H", alg: "U R U R' U R U' R' U R U2 R'" },
  { id: "H Rows", group: "H", alg: "F R U R' U' R U R' U' R U R' U' F'" },
  { id: "H Column", group: "H", alg: "R' F2 D R2 U R2 D' F2 R" },
  { id: "H Row", group: "H", alg: "U2 r U' r2 D' r U' r' D r2 U r'" },
  { id: "Pi Right Bar", group: "Pi", alg: "F R U R' U' R U R' U' F'" },
  { id: "Pi Down Slash", group: "Pi", alg: "U F R' F' R U2 R U' R' U R U2 R'" },
  { id: "Pi X", group: "Pi", alg: "R' F2 D R2 U' R2 D' F2 R" },
  { id: "Pi Up Slash", group: "Pi", alg: "R U2 R' U' R U R' U2 R' F R F'" },
  { id: "Pi Columns", group: "Pi", alg: "U' r U' r2 D' r U r' D r2 U r'" },
  { id: "Pi Left Bar", group: "Pi", alg: "U' R' U' R' F R F' R U' R' U2 R" },
  { id: "U Up Slash", group: "U", alg: "U2 R2 D R' U2 R D' R' U2 R'" },
  { id: "U Down Slash", group: "U", alg: "R2 D' R U2 R' D R U2 R" },
  { id: "U Bottom Row", group: "U", alg: "R' U' R U' R' U2 R2 U R' U R U2 R'" },
  { id: "U Rows", group: "U", alg: "U' F R2 D R' U R D' R2 U' F'" },
  { id: "U X", group: "U", alg: "U2 r U' r' U r' D' r U' r' D r" },
  { id: "U Upper Row", group: "U", alg: "U' F R U R' U' F'" },
  { id: "T Left Bar", group: "T", alg: "U' R U R' U' R' F R F'" },
  { id: "T Right Bar", group: "T", alg: "U L' U' L U L F' L' F" },
  { id: "T Rows", group: "T", alg: "R U2 R' U' R U' R2 U2 R U R' U R" },
  { id: "T Bottom Row", group: "T", alg: "r' U r U2 R2 F R F' R" },
  { id: "T Top Row", group: "T", alg: "r' D' r U r' D r U' r U r'" },
  { id: "T Columns", group: "T", alg: "U2 r U' r2 D' r U2 r' D r2 U r'" },
  { id: "Sune Left Bar", group: "Sune", alg: "U R U R' U R U2 R'" },
  { id: "Sune X", group: "Sune", alg: "U L' U2 L U2 r U' r' F" },
  { id: "Sune Up Slash", group: "Sune", alg: "U F R' F' R U2 R U2 R'" },
  { id: "Sune Columns", group: "Sune", alg: "U R U R' U' R' F R F' R U R' U R U2 R'" },
  { id: "Sune Right Bar", group: "Sune", alg: "U' R U R' U R' F R F' R U2 R'" },
  { id: "Sune Down Slash", group: "Sune", alg: "U r U' r' F R' F' R" },
  { id: "Anti Sune Right Bar", group: "Anti Sune", alg: "U R' U' R U' R' U2 R" },
  { id: "Anti Sune Columns", group: "Anti Sune", alg: "U2 R U R2 F' r F R U' r2 F r" },
  { id: "Anti Sune Down Slash", group: "Anti Sune", alg: "U' F' L F L' U2 L' U2 L" },
  { id: "Anti Sune X", group: "Anti Sune", alg: "U' R U2 R' U2 R' F R F'" },
  { id: "Anti Sune Up Slash", group: "Anti Sune", alg: "U' R' F R F' r U r'" },
  { id: "Anti Sune Left Bar", group: "Anti Sune", alg: "U R U2 R' F R' F' R U' R U' R'" },
  { id: "L Best", group: "L", alg: "U' F' r U r' U' r' F r" },
  { id: "L Good", group: "L", alg: "U2 F R' F' R U R U' R'" },
  { id: "L Pure", group: "L", alg: "R U R' U R U' R' U R U' R' U R U2 R'" },
  { id: "L Front Commutator", group: "L", alg: "U2 R U2 R D R' U2 R D' R2" },
  { id: "L Diagonal", group: "L", alg: "U2 R U2 R2 F R F' R U2 R'" },
  { id: "L Back Commutator", group: "L", alg: "U R' U2 R' D' R U2 R' D R2" }
];

// node_modules/@wodzik/cubecore/roux/cmll.js
var U_CORNERS3 = [0, 1, 2, 3].map((i) => CORNER_FACELETS[i]);
var AUFS = ["", "U", "U2", "U'"];
var L_CENTRE = 40;
var R_CENTRE = 13;
var DL_BOTTOM = 30;
var FL_FRONT = 21;
var BL_BACK = 50;
function corners(s) {
  const L = colorAt(s, L_CENTRE), R = colorAt(s, R_CENTRE);
  const front = colorAt(s, FL_FRONT), back = colorAt(s, BL_BACK), bottom = colorAt(s, DL_BOTTOM);
  const top = [0, 1, 2, 3, 4, 5].find((c) => ![L, R, front, back, bottom].includes(c));
  if (top === void 0)
    return null;
  const HOME = [
    [R, front],
    [front, L],
    [L, back],
    [back, R]
  ];
  const cp = [], co = [];
  for (const fs of U_CORNERS3) {
    const cols = fs.map((f) => colorAt(s, f));
    const o = cols.indexOf(top);
    if (o < 0)
      return null;
    const sides = cols.filter((_, i) => i !== o);
    cp.push(HOME.findIndex((h) => h.every((c) => sides.includes(c))));
    co.push(o);
  }
  return cp.includes(-1) ? null : { cp, co };
}
var shift = (a, k) => a.map((_, i) => a[(i + k) % a.length]);
var text = (c, k, b) => `${shift(c.cp, k).map((v) => (v + b) % 4).join("")}|${shift(c.co, k).join("")}`;
var raw = (c) => [0, 1, 2, 3].map((b) => text(c, 0, b)).sort()[0];
var key2 = (c) => [0, 1, 2, 3].flatMap((k) => [0, 1, 2, 3].map((b) => text(c, k, b))).sort()[0];
var TABLE = null;
function table() {
  if (TABLE)
    return TABLE;
  TABLE = /* @__PURE__ */ new Map();
  for (const kase of CMLL_CASES) {
    const c = corners(applyMoves(solvedState(), invert(parseAlg(kase.alg))));
    const k = key2(c);
    if (TABLE.has(k))
      throw new Error(`${kase.id} looks like ${TABLE.get(k).kase.id}`);
    TABLE.set(k, { kase, raw: raw(c) });
  }
  return TABLE;
}
var SOLVED = key2(corners(solvedState()));
function recognizeCmll(s) {
  const c = corners(s);
  if (!c)
    return null;
  const k = key2(c);
  if (k === SOLVED)
    return null;
  const e = table().get(k);
  if (!e)
    return null;
  const preAuf = AUFS.find((a) => {
    const t = corners(a ? applyMoves(s, a) : s);
    return t !== null && raw(t) === e.raw;
  }) ?? "";
  return { id: e.kase.id, group: e.kase.group, preAuf, alg: e.kase.alg };
}

// node_modules/@wodzik/cubecore/roux/index.js
var { cubieAt: cubieAt2, faceletOn: faceletOn2, centerIdx: centerIdx2, opposite: opposite2, upToAuf: upToAuf2 } = checks_exports;
var FB = { dl: cubieAt2(-1, -1, 0), fl: cubieAt2(-1, 0, 1), bl: cubieAt2(-1, 0, -1), dfl: cubieAt2(-1, -1, 1), dbl: cubieAt2(-1, -1, -1) };
var SB = { dr: cubieAt2(1, -1, 0), fr: cubieAt2(1, 0, 1), br: cubieAt2(1, 0, -1), dfr: cubieAt2(1, -1, 1), dbr: cubieAt2(1, -1, -1) };
function uniformOn(s, cubies, face) {
  const colors = cubies.map((c) => faceletOn2(c, face)).filter((f) => f !== void 0).map((f) => colorAt(s, f));
  return colors.every((c) => c === colors[0]) ? colors[0] : null;
}
function rouxBlock(s, side) {
  const b = side === "L" ? FB : SB;
  const pieces = Object.values(b);
  const sideColor = colorAt(s, centerIdx2(side));
  if (!pieces.every((c) => colorAt(s, faceletOn2(c, side)) === sideColor))
    return null;
  const bottom = uniformOn(s, pieces, "D");
  const front = uniformOn(s, pieces, "F");
  const back = uniformOn(s, pieces, "B");
  if (bottom === null || front === null || back === null)
    return null;
  if ((/* @__PURE__ */ new Set([bottom, front, back, sideColor])).size !== 4)
    return null;
  return { bottom, front, back };
}
var X = parseAlg("x")[0];
function acrossM(s, pick) {
  let t = s;
  for (let k = 0; k < 4; k++) {
    const v = pick(t);
    if (v !== null && v !== false)
      return v;
    t = applyMove(t, X);
  }
  return null;
}
function bothBlocks(s) {
  const fb = rouxBlock(s, "L");
  const sb = rouxBlock(s, "R");
  return fb !== null && sb !== null && fb.bottom === sb.bottom && fb.front === sb.front && fb.back === sb.back ? fb : null;
}
var firstBlock = (s) => acrossM(s, (t) => rouxBlock(t, "L")) !== null;
var secondBlock = (s) => acrossM(s, bothBlocks) !== null;
var CMLL_CORNERS = { ufl: cubieAt2(-1, 1, 1), ubl: cubieAt2(-1, 1, -1), ufr: cubieAt2(1, 1, 1), ubr: cubieAt2(1, 1, -1) };
function cmllAligned(s) {
  const fb = rouxBlock(s, "L");
  if (!fb)
    return false;
  const top = opposite2(fb.bottom);
  const { ufl, ubl, ufr, ubr } = CMLL_CORNERS;
  const col = (c, face) => colorAt(s, faceletOn2(c, face));
  return [ufl, ubl, ufr, ubr].every((c) => col(c, "U") === top) && col(ufl, "L") === colorAt(s, centerIdx2("L")) && col(ubl, "L") === colorAt(s, centerIdx2("L")) && col(ufr, "R") === colorAt(s, centerIdx2("R")) && col(ubr, "R") === colorAt(s, centerIdx2("R")) && col(ufl, "F") === fb.front && col(ufr, "F") === fb.front && col(ubl, "B") === fb.back && col(ubr, "B") === fb.back;
}
var cmllAt = (s) => bothBlocks(s) !== null && upToAuf2(s, cmllAligned);
var cmll = (s) => acrossM(s, cmllAt) !== null;
var LSE_EDGES = [cubieAt2(0, 1, 1), cubieAt2(0, 1, -1), cubieAt2(-1, 1, 0), cubieAt2(1, 1, 0), cubieAt2(0, -1, 1), cubieAt2(0, -1, -1)];
var lseEo = (s) => acrossM(s, lseEoAt) !== null;
function lseEoAt(s) {
  if (!cmllAt(s))
    return false;
  const bottom = rouxBlock(s, "L").bottom;
  const ud = [bottom, opposite2(bottom)];
  const offQuarter = !ud.includes(colorAt(s, centerIdx2("U")));
  return LSE_EDGES.every((e) => {
    const f = e.facelets.find((x) => ud.includes(colorAt(s, x)));
    if (f === void 0)
      return false;
    const face = FACELETS[f].face;
    const inM = e.pos[0] === 0;
    return inM && offQuarter ? face === "F" || face === "B" : face === "U" || face === "D";
  });
}
var ulUr = (s) => acrossM(s, ulUrAt) !== null;
function ulUrAt(s) {
  if (!lseEoAt(s))
    return false;
  return upToAuf2(s, (t) => {
    if (!cmllAligned(t))
      return false;
    const top = opposite2(rouxBlock(t, "L").bottom);
    const ul = cubieAt2(-1, 1, 0);
    const ur = cubieAt2(1, 1, 0);
    return colorAt(t, faceletOn2(ul, "U")) === top && colorAt(t, faceletOn2(ur, "U")) === top && colorAt(t, faceletOn2(ul, "L")) === colorAt(t, centerIdx2("L")) && colorAt(t, faceletOn2(ur, "R")) === colorAt(t, centerIdx2("R"));
  });
}
var COLOUR_LETTERS = "URFDLB";
var letter = (c) => COLOUR_LETTERS[c] ?? "";
function blockColours(s, side) {
  const b = acrossM(s, (t) => {
    const block = rouxBlock(t, side);
    return block ? { bottom: block.bottom, wall: colorAt(t, centerIdx2(side)) } : null;
  });
  return b ? letter(b.bottom) + letter(b.wall) : void 0;
}
function wallColours(s) {
  const b = acrossM(s, bothBlocks);
  return b ? letter(b.front) + letter(b.back) : void 0;
}
function floorColour(s) {
  const b = acrossM(s, (t) => rouxBlock(t, "L"));
  return b ? letter(b.bottom) : void 0;
}
var ROUX = {
  id: "roux",
  name: "Roux",
  stages: [
    // Details as colours (a face's letter = its centre's colour, "DL" = D-coloured floor, L-coloured wall):
    // across M, the floor a smart cube sees moves, the colours don't.
    { id: "fb", label: "First block", done: firstBlock, absoluteDetail: true, detail: (s) => blockColours(s, "L") },
    { id: "sb", label: "Second block", done: secondBlock, absoluteDetail: true, detail: (s) => blockColours(s, "R") },
    // CMLL recognises the case it starts from ("Sune Left Bar", "CMLL skip") — StageBoundary.case.
    { id: "cmll", label: "CMLL", done: cmll, absoluteDetail: true, detail: (s) => wallColours(s), recognize: (s) => secondBlock(s) ? recognizeCmll(s)?.id ?? "CMLL skip" : void 0 },
    { id: "eo", label: "EO", done: lseEo },
    { id: "ulur", label: "UL/UR", done: ulUr },
    // Solved, every quarter about L–R shows blocks: the floor is the first block's.
    { id: "l4e", label: "L4E", done: checks_exports.isSolved, absoluteDetail: true, detail: (s, earlier) => earlier[0]?.[0] ?? floorColour(s) }
  ]
};
var FB_PIECES = [PIECE.DL, PIECE.FL, PIECE.BL, PIECE.DLF, PIECE.DBL];
var FIRST_SQUARE = { front: [PIECE.DL, PIECE.FL, PIECE.DLF], back: [PIECE.DL, PIECE.BL, PIECE.DBL] };
var SECOND_SQUARE = { front: [PIECE.FR, PIECE.DFR], back: [PIECE.BR, PIECE.DRB] };
var ROUX_TRAINERS = {
  fb: () => ({ name: "roux-fb", pieces: FB_PIECES, groups: [[0, 1, 2, 3, 4]], neutral: "x" }),
  /** First square: DL + FL + DLF (front) or DL + BL + DBL (back). */
  fs: (side = "front") => ({ name: `roux-fs-${side}`, pieces: FIRST_SQUARE[side], groups: [[0, 1, 2]], neutral: "x" }),
  /** The first block and the DR edge, from a solved first square (`keep`: which one). */
  fbdr: (keep = "front") => ({
    name: `roux-fbdr-${keep}`,
    pieces: [...FB_PIECES, PIECE.DR],
    groups: [[0, 1, 2, 3, 4], [0, 1, 3, 5], [0, 2, 4, 5]],
    keep: keep === "front" ? [0, 1, 3] : [0, 2, 4]
  }),
  /** Second square: DR + FR + DFR (front) or DR + BR + DRB (back), first block solved. */
  /**
   * EOLR: the six edges oriented and UL / UR brought to where one
   * `[U] M2 [AUF]` (or `M' [U] M2 [AUF]` with the centres off) finishes
   * them — the 16 goal states roux-trainers and act use. M / U only.
   */
  eolr: () => ({
    name: "roux-eolr",
    kind: "lse",
    features: "eolr",
    goals: ["U' M2", "U M2", "M' U M2", "M' U' M2"].flatMap((head) => ["", " U", " U'", " U2"].map((auf) => head + auf))
  }),
  /** The whole of LSE (M / U), from CMLL solved to a solved cube. */
  lse: () => ({ name: "roux-lse", kind: "lse", features: "lse", goals: [""] }),
  ss: (side = "front") => ({
    name: `roux-ss-${side}`,
    pieces: [...FB_PIECES, PIECE.DR, ...SECOND_SQUARE[side]],
    groups: [[0, 1, 2, 3, 4], [5, 6, 7, 0, 3]],
    keep: [0, 1, 2, 3, 4]
  })
};

// roux-entry.mjs
var fbSolver = stageSolver(STAGES["roux-fb"]());
var blockSolver = stageSolver(STAGES["roux-blocks"]());
var lse = lseSolver(ROUX_TRAINERS.lse());
var FACE_NAMES = /* @__PURE__ */ new Set(["U", "R", "F", "D", "L", "B"]);
var SLICE_NAMES = /* @__PURE__ */ new Set(["E", "M", "S"]);
var WIDE = { r: "R", l: "L", u: "U", d: "D", f: "F", b: "B" };
var WIDE_SLICE = { r: "M", l: "M", u: "E", d: "E", f: "S", b: "S" };
var WIDE_SLICE_SAME = { r: false, l: true, u: false, d: true, f: true, b: false };
var ROT = {
  x: [["R", 1], ["M", -1], ["L", -1]],
  y: [["U", 1], ["E", -1], ["D", -1]],
  z: [["F", 1], ["S", 1], ["B", -1]]
};
function suffix(amount) {
  return amount === 1 ? "" : amount === 2 ? "2" : "'";
}
function neg(a) {
  return a === 2 ? 2 : -a;
}
function moveTokens(move) {
  const f = move.family;
  const a = move.amount;
  if (FACE_NAMES.has(f) || SLICE_NAMES.has(f)) return [f + suffix(a)];
  if (WIDE[f]) {
    const base = WIDE[f];
    const sl = WIDE_SLICE[f];
    const amt = WIDE_SLICE_SAME[f] ? a : neg(a);
    return [base + suffix(a), sl + suffix(amt)];
  }
  if (ROT[f]) return ROT[f].map(([name, k]) => name + suffix(k === 1 ? a : neg(a)));
  throw new Error("unknown move family " + f);
}
function combine(tokens) {
  const out = [];
  for (const tok of tokens) {
    const base = tok[0];
    const amt = tok.includes("2") ? 2 : tok.includes("'") ? 3 : 1;
    if (out.length && out[out.length - 1][0] === base) {
      const prev = out.pop();
      const total = ((prev.includes("2") ? 2 : prev.includes("'") ? 3 : 1) + amt) % 4;
      if (total === 1) out.push(base);
      else if (total === 2) out.push(base + "2");
      else if (total === 3) out.push(base + "'");
    } else {
      out.push(tok);
    }
  }
  return out;
}
function expand(moves) {
  const toks = [];
  for (const mv of moves) toks.push(...moveTokens(mv));
  return combine(toks);
}
function toString(tokens) {
  return tokens.join(" ");
}
function solveRoux(facelets) {
  try {
    let state = fromFaceletString(facelets);
    if (isSolved(state)) return "";
    const all = [];
    let mv = fbSolver.solve(state, { maxDepth: 20, all: false, limit: 1 })[0];
    if (!mv) return "Error: standard Roux first block not found within maxDepth 20";
    all.push(...mv);
    state = applyMoves(state, mv);
    mv = blockSolver.solve(state, { maxDepth: 20, all: false, limit: 1 })[0];
    if (!mv) return "Error: standard Roux second block not found within maxDepth 20";
    all.push(...mv);
    state = applyMoves(state, mv);
    const cm = recognizeCmll(state);
    if (cm && cm !== "skip") {
      const pre = parseAlg(cm.preAuf || "");
      const alg = parseAlg(cm.alg);
      all.push(...pre, ...alg);
      state = applyMoves(state, pre);
      state = applyMoves(state, alg);
    }
    const ls = lse.solve(state)[0];
    if (!ls) return "Error: standard Roux LSE not found";
    all.push(...ls);
    state = applyMoves(state, ls);
    if (!isSolved(state)) return "Error: standard Roux final replay verification failed";
    return toString(expand(all));
  } catch (err) {
    let message = err && err.message ? String(err.message) : String(err);
    if (!message.startsWith("Error")) message = "Error: " + message;
    return message;
  }
}
export {
  solveRoux
};
