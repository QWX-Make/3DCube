// Simplified Roux solver for a 3x3x3 cube.
//
// Facelet order is Kociemba's:
//   U(0..8) R(9..17) F(18..26) D(27..35) L(36..44) B(45..53)
// Each face is row-major as seen from outside.
//
// This file is completely self contained: it builds the cubie model, the face
// turn tables (including M), all macro actions and all search tables from 3D
// sticker geometry.  It does not import any other module and uses no Node API.
//
// The simplified Roux pipeline is:
//   1. left block (L face 1x2x3), with independent block checks
//   2. right block (R face 1x2x3), with independent block checks
//   3a. CMLL corner orientation (Sune/Anti-Sune pool + U setup, BFS)
//   3b. CMLL corner permutation (A-perm/T-perm pool + U setup, BFS)
//   4. LSE: EO -> UL/UR -> last four M-slice edges, all with U/M moves and
//      independent checks after each sub-stage
//
// Step 1 deliberately builds a D-layer base first.  That is a common
// Roux-learning shortcut: a solved D layer makes the FL/BL insertion stage a
// tiny complete BFS, and it cannot make the left block unsolvable.  Step 2
// then finishes the middle layer, which solves the right block as well and
// restores the left block.  Every stage is verified on the full cubie state
// before the next one begins.  None of the BFS graphs is open-ended.

const FACE_NAMES = ['U', 'R', 'F', 'D', 'L', 'B'];
const FACE_START = { U: 0, R: 9, F: 18, D: 27, L: 36, B: 45 };

const CORNER_FACELETS = [
  [8, 9, 20],    // URF
  [6, 18, 38],   // UFL
  [0, 36, 47],   // ULB
  [2, 45, 11],   // UBR
  [29, 26, 15],  // DFR
  [27, 44, 24],  // DLF
  [33, 53, 42],  // DBL
  [35, 17, 51]   // DRB
];

const EDGE_FACELETS = [
  [5, 10],   // UR
  [7, 19],   // UF
  [3, 37],   // UL
  [1, 46],   // UB
  [32, 16],  // DR
  [28, 25],  // DF
  [30, 43],  // DL
  [34, 52],  // DB
  [23, 12],  // FR
  [21, 41],  // FL
  [50, 39],  // BL
  [48, 14]   // BR
];

const CORNER_COLORS = [
  ['U', 'R', 'F'],
  ['U', 'F', 'L'],
  ['U', 'L', 'B'],
  ['U', 'B', 'R'],
  ['D', 'F', 'R'],
  ['D', 'L', 'F'],
  ['D', 'B', 'L'],
  ['D', 'R', 'B']
];

const EDGE_COLORS = [
  ['U', 'R'],
  ['U', 'F'],
  ['U', 'L'],
  ['U', 'B'],
  ['D', 'R'],
  ['D', 'F'],
  ['D', 'L'],
  ['D', 'B'],
  ['F', 'R'],
  ['F', 'L'],
  ['B', 'L'],
  ['B', 'R']
];

const CENTER_INDICES = [4, 13, 22, 31, 40, 49];
const SOLVED_CENTERS = [0, 1, 2, 3, 4, 5];

// ---------------------------------------------------------------------------
// Facelet geometry
// ---------------------------------------------------------------------------

const FACELET_COORD = new Array(54);
const FACELET_NORMAL = new Array(54);

const FACE_GEOMETRY = {
  U: {
    normal: [0, 1, 0],
    coord: (r, c) => [-1 + c, 1, -1 + r]
  },
  R: {
    normal: [1, 0, 0],
    coord: (r, c) => [1, 1 - r, 1 - c]
  },
  F: {
    normal: [0, 0, 1],
    coord: (r, c) => [-1 + c, 1 - r, 1]
  },
  D: {
    normal: [0, -1, 0],
    coord: (r, c) => [-1 + c, -1, 1 - r]
  },
  L: {
    normal: [-1, 0, 0],
    coord: (r, c) => [-1, 1 - r, -1 + c]
  },
  B: {
    normal: [0, 0, -1],
    coord: (r, c) => [1 - c, 1 - r, -1]
  }
};

for (const face of FACE_NAMES) {
  const geometry = FACE_GEOMETRY[face];
  const start = FACE_START[face];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const index = start + r * 3 + c;
      FACELET_COORD[index] = geometry.coord(r, c);
      FACELET_NORMAL[index] = geometry.normal.slice();
    }
  }
}

const key3 = (a) => `${a[0]},${a[1]},${a[2]}`;
const same3 = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

const CORNER_COORD = CORNER_FACELETS.map((ids) => FACELET_COORD[ids[0]]);
const CORNER_NORMALS = CORNER_FACELETS.map((ids) =>
  ids.map((index) => FACELET_NORMAL[index])
);
const EDGE_COORD = EDGE_FACELETS.map((ids) => FACELET_COORD[ids[0]]);
const EDGE_NORMALS = EDGE_FACELETS.map((ids) =>
  ids.map((index) => FACELET_NORMAL[index])
);

const CORNER_BY_COORD = new Map(
  CORNER_COORD.map((coord, index) => [key3(coord), index])
);
const EDGE_BY_COORD = new Map(
  EDGE_COORD.map((coord, index) => [key3(coord), index])
);

const CENTER_COORD = CENTER_INDICES.map((index) => FACELET_COORD[index]);
const CENTER_BY_COORD = new Map(
  CENTER_COORD.map((coord, index) => [key3(coord), index])
);

const CORNER_COLOR_KEY = new Map(
  CORNER_COLORS.map((colors, index) => [colors.slice().sort().join(''), index])
);
const EDGE_COLOR_KEY = new Map(
  EDGE_COLORS.map((colors, index) => [colors.slice().sort().join(''), index])
);

// ---------------------------------------------------------------------------
// Face turns and the M slice
// ---------------------------------------------------------------------------

const FACE_AXIS = {
  U: 'y', D: 'y',
  R: 'x', L: 'x',
  F: 'z', B: 'z'
};
const FACE_SIGN = { U: 1, D: -1, R: 1, L: -1, F: 1, B: -1 };
const FACE_QUARTER_ANGLE = {
  U: -90, D: 90,
  R: -90, L: 90,
  F: -90, B: 90
};

function rotate3(vec, axis, degrees) {
  const radians = (degrees * Math.PI) / 180;
  const c = Math.round(Math.cos(radians));
  const s = Math.round(Math.sin(radians));
  const [x, y, z] = vec;
  if (axis === 'x') return [x, y * c - z * s, y * s + z * c];
  if (axis === 'y') return [x * c + z * s, y, -x * s + z * c];
  return [x * c - y * s, x * s + y * c, z];
}

const MOVE_NAMES = [];
const MOVE_INDEX = Object.create(null);
const MOVE_TURNS = [];
const CORNER_DEST = [];
const CORNER_ORI_MOVE = [];
const EDGE_DEST = [];
const EDGE_ORI_MOVE = [];
const CENTER_DEST = [];

function suffix(turns) {
  return turns === 1 ? '' : turns === 2 ? '2' : "'";
}

function addMove(name, turns, axis, axisIndex, layer, angle) {
  const moveIndex = MOVE_NAMES.length;
  MOVE_NAMES[moveIndex] = name;
  MOVE_INDEX[name] = moveIndex;
  MOVE_TURNS[moveIndex] = turns;

  const cDest = new Uint8Array(8);
  const cOri = Array.from({ length: 8 }, () => new Uint8Array(3));
  for (let pos = 0; pos < 8; pos++) {
    const coord = CORNER_COORD[pos];
    if (coord[axisIndex] !== layer) {
      cDest[pos] = pos;
      cOri[pos][0] = 0;
      cOri[pos][1] = 1;
      cOri[pos][2] = 2;
      continue;
    }
    const rotatedCoord = rotate3(coord, axis, angle);
    const dest = CORNER_BY_COORD.get(key3(rotatedCoord));
    if (dest === undefined) {
      throw new Error('Error: internal corner geometry table is broken');
    }
    cDest[pos] = dest;
    for (let ori = 0; ori < 3; ori++) {
      const rotatedNormal = rotate3(CORNER_NORMALS[pos][ori], axis, angle);
      let nextOri = -1;
      for (let k = 0; k < 3; k++) {
        if (same3(rotatedNormal, CORNER_NORMALS[dest][k])) {
          nextOri = k;
          break;
        }
      }
      if (nextOri < 0) {
        throw new Error('Error: internal corner orientation table is broken');
      }
      cOri[pos][ori] = nextOri;
    }
  }

  const eDest = new Uint8Array(12);
  const eOri = Array.from({ length: 12 }, () => new Uint8Array(2));
  for (let pos = 0; pos < 12; pos++) {
    const coord = EDGE_COORD[pos];
    if (coord[axisIndex] !== layer) {
      eDest[pos] = pos;
      eOri[pos][0] = 0;
      eOri[pos][1] = 1;
      continue;
    }
    const rotatedCoord = rotate3(coord, axis, angle);
    const dest = EDGE_BY_COORD.get(key3(rotatedCoord));
    if (dest === undefined) {
      throw new Error('Error: internal edge geometry table is broken');
    }
    eDest[pos] = dest;
    for (let ori = 0; ori < 2; ori++) {
      const stickerNormal = rotate3(EDGE_NORMALS[pos][ori], axis, angle);
      if (same3(stickerNormal, EDGE_NORMALS[dest][0])) {
        eOri[pos][ori] = 0;
      } else if (same3(stickerNormal, EDGE_NORMALS[dest][1])) {
        eOri[pos][ori] = 1;
      } else {
        throw new Error('Error: internal edge orientation table is broken');
      }
    }
  }

  const ceDest = new Uint8Array(6);
  for (let pos = 0; pos < 6; pos++) {
    const coord = CENTER_COORD[pos];
    if (coord[axisIndex] !== layer) {
      ceDest[pos] = pos;
      continue;
    }
    const rotatedCoord = rotate3(coord, axis, angle);
    const dest = CENTER_BY_COORD.get(key3(rotatedCoord));
    if (dest === undefined) {
      throw new Error('Error: internal centre geometry table is broken');
    }
    ceDest[pos] = dest;
  }

  CORNER_DEST[moveIndex] = cDest;
  CORNER_ORI_MOVE[moveIndex] = cOri;
  EDGE_DEST[moveIndex] = eDest;
  EDGE_ORI_MOVE[moveIndex] = eOri;
  CENTER_DEST[moveIndex] = ceDest;
}

for (let f = 0; f < FACE_NAMES.length; f++) {
  const face = FACE_NAMES[f];
  const axis = FACE_AXIS[face];
  const axisIndex = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  const sign = FACE_SIGN[face];
  const quarter = FACE_QUARTER_ANGLE[face];
  for (let turns = 1; turns <= 3; turns++) {
    addMove(face + suffix(turns), turns, axis, axisIndex, sign, quarter * turns);
  }
}

// M follows L: looking at the L face, M turns clockwise.  In this coordinate
// system that is +90 degrees around the x axis, and it sends the U centre to F.
const M_INDEX = 18;
const M2_INDEX = 19;
const M_PRIME_INDEX = 20;
for (let turns = 1; turns <= 3; turns++) {
  addMove('M' + suffix(turns), turns, 'x', 0, 0, 90 * turns);
}
const BASE_MOVE_COUNT = 18;

// ---------------------------------------------------------------------------
// Cubie state helpers
// ---------------------------------------------------------------------------

function solvedState() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    ce: SOLVED_CENTERS.slice()
  };
}

function applyMove(state, move) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const ce = new Array(6);

  for (let pos = 0; pos < 8; pos++) {
    const dest = CORNER_DEST[move][pos];
    cp[dest] = state.cp[pos];
    co[dest] = CORNER_ORI_MOVE[move][pos][state.co[pos]];
  }
  for (let pos = 0; pos < 12; pos++) {
    const dest = EDGE_DEST[move][pos];
    ep[dest] = state.ep[pos];
    eo[dest] = EDGE_ORI_MOVE[move][pos][state.eo[pos]];
  }
  for (let pos = 0; pos < 6; pos++) {
    const dest = CENTER_DEST[move][pos];
    ce[dest] = state.ce[pos];
  }
  return { cp, co, ep, eo, ce };
}

function applySequence(state, sequence) {
  let current = state;
  for (const move of sequence) current = applyMove(current, move);
  return current;
}

function crossSolved(state) {
  for (let pos = 4; pos <= 7; pos++) {
    if (state.ep[pos] !== pos || state.eo[pos] !== 0) return false;
  }
  return true;
}

function bottomCornersSolved(state) {
  for (let pos = 4; pos <= 7; pos++) {
    if (state.cp[pos] !== pos || state.co[pos] !== 0) return false;
  }
  return true;
}

function middleEdgesSolved(state) {
  for (let pos = 8; pos <= 11; pos++) {
    if (state.ep[pos] !== pos || state.eo[pos] !== 0) return false;
  }
  return true;
}

function dLayerSolved(state) {
  return crossSolved(state) && bottomCornersSolved(state);
}

function f2lSolved(state) {
  return dLayerSolved(state) && middleEdgesSolved(state);
}

function topEdgesOriented(state) {
  for (let pos = 0; pos <= 3; pos++) {
    if (state.eo[pos] !== 0) return false;
  }
  return true;
}

function topCornersOriented(state) {
  for (let pos = 0; pos <= 3; pos++) {
    if (state.co[pos] !== 0) return false;
  }
  return true;
}

function topCornersSolved(state) {
  for (let pos = 0; pos <= 3; pos++) {
    if (state.cp[pos] !== pos || state.co[pos] !== 0) return false;
  }
  return true;
}

function leftBlockSolved(state) {
  // L-face 1x2x3: DLF(5), DBL(6), DL(6), FL(9), BL(10).
  if (state.cp[5] !== 5 || state.co[5] !== 0) return false;
  if (state.cp[6] !== 6 || state.co[6] !== 0) return false;
  if (state.ep[6] !== 6 || state.eo[6] !== 0) return false;
  if (state.ep[9] !== 9 || state.eo[9] !== 0) return false;
  if (state.ep[10] !== 10 || state.eo[10] !== 0) return false;
  return true;
}

function rightBlockSolved(state) {
  // R-face 1x2x3: DFR(4), DRB(7), DR(4), FR(8), BR(11).
  if (state.cp[4] !== 4 || state.co[4] !== 0) return false;
  if (state.cp[7] !== 7 || state.co[7] !== 0) return false;
  if (state.ep[4] !== 4 || state.eo[4] !== 0) return false;
  if (state.ep[8] !== 8 || state.eo[8] !== 0) return false;
  if (state.ep[11] !== 11 || state.eo[11] !== 0) return false;
  return true;
}

function centersSolved(state) {
  for (let pos = 0; pos < 6; pos++) {
    if (state.ce[pos] !== pos) return false;
  }
  return true;
}

function isSolvedState(state) {
  for (let pos = 0; pos < 8; pos++) {
    if (state.cp[pos] !== pos || state.co[pos] !== 0) return false;
  }
  for (let pos = 0; pos < 12; pos++) {
    if (state.ep[pos] !== pos || state.eo[pos] !== 0) return false;
  }
  return centersSolved(state);
}

// ---------------------------------------------------------------------------
// Facelet parsing and validation
// ---------------------------------------------------------------------------

function isPermutation(array, size) {
  const seen = new Uint8Array(size);
  for (const value of array) {
    if (!Number.isInteger(value) || value < 0 || value >= size) return false;
    if (seen[value]) return false;
    seen[value] = 1;
  }
  return true;
}

function permutationParity(array) {
  let parity = 0;
  for (let i = 0; i < array.length; i++) {
    for (let j = i + 1; j < array.length; j++) {
      if (array[i] > array[j]) parity ^= 1;
    }
  }
  return parity;
}

function parseFacelets(facelets) {
  if (typeof facelets !== 'string') {
    throw new Error('Error: facelets must be a string');
  }
  if (facelets.length !== 54) {
    throw new Error(
      `Error: facelets must contain exactly 54 characters (got ${facelets.length})`
    );
  }

  const centers = CENTER_INDICES.map((index) => facelets[index]);
  const centerToFace = new Map();
  for (let i = 0; i < centers.length; i++) {
    const color = centers[i];
    if (centerToFace.has(color)) {
      throw new Error('Error: the six face centers must have distinct colors');
    }
    centerToFace.set(color, FACE_NAMES[i]);
  }

  const colorFace = new Array(54);
  const counts = new Map();
  for (let index = 0; index < 54; index++) {
    const color = facelets[index];
    const face = centerToFace.get(color);
    if (face === undefined) {
      throw new Error(
        `Error: sticker ${index} uses a color that is not present on a center`
      );
    }
    colorFace[index] = face;
    counts.set(face, (counts.get(face) || 0) + 1);
  }
  for (const face of FACE_NAMES) {
    if (counts.get(face) !== 9) {
      throw new Error(`Error: face ${face} does not have exactly 9 stickers`);
    }
  }

  const cp = new Array(8);
  const co = new Array(8);
  for (let pos = 0; pos < 8; pos++) {
    const colors = CORNER_FACELETS[pos].map((index) => colorFace[index]);
    const udIndex = colors.findIndex((face) => face === 'U' || face === 'D');
    if (udIndex < 0) {
      throw new Error(`Error: corner ${pos} has no U or D sticker`);
    }
    const cubie = CORNER_COLOR_KEY.get(colors.slice().sort().join(''));
    if (cubie === undefined) {
      throw new Error(`Error: corner ${pos} has an impossible color set`);
    }
    cp[pos] = cubie;
    co[pos] = udIndex;
  }

  const ep = new Array(12);
  const eo = new Array(12);
  for (let pos = 0; pos < 12; pos++) {
    const colors = EDGE_FACELETS[pos].map((index) => colorFace[index]);
    const cubie = EDGE_COLOR_KEY.get(colors.slice().sort().join(''));
    if (cubie === undefined) {
      throw new Error(`Error: edge ${pos} has an impossible color set`);
    }
    const canonical = EDGE_COLORS[cubie];
    if (colors[0] === canonical[0] && colors[1] === canonical[1]) {
      eo[pos] = 0;
    } else if (colors[0] === canonical[1] && colors[1] === canonical[0]) {
      eo[pos] = 1;
    } else {
      throw new Error(`Error: edge ${pos} could not be oriented`);
    }
    ep[pos] = cubie;
  }

  if (!isPermutation(cp, 8) || !isPermutation(ep, 12)) {
    throw new Error('Error: a cubie appears more than once or is missing');
  }

  let cornerOrientationSum = 0;
  let edgeOrientationSum = 0;
  for (const value of co) cornerOrientationSum += value;
  for (const value of eo) edgeOrientationSum += value;
  if (cornerOrientationSum % 3 !== 0) {
    throw new Error('Error: corner orientation sum is invalid');
  }
  if (edgeOrientationSum % 2 !== 0) {
    throw new Error('Error: edge orientation sum is invalid');
  }
  if (permutationParity(cp) !== permutationParity(ep)) {
    throw new Error('Error: corner and edge permutation parity do not match');
  }

  return {
    cp,
    co,
    ep,
    eo,
    ce: SOLVED_CENTERS.slice()
  };
}

// ---------------------------------------------------------------------------
// Sequence helpers
// ---------------------------------------------------------------------------

function parseSequence(text) {
  if (text.trim() === '') return [];
  return text.trim().split(/\s+/).map((token) => {
    const move = MOVE_INDEX[token];
    if (move === undefined) {
      throw new Error(`Error: unknown move ${token}`);
    }
    return move;
  });
}

function invertMove(move) {
  const faceIndex = Math.floor(move / 3);
  const turns = (move % 3) + 1;
  const inverseTurns = (4 - turns) % 4;
  return faceIndex * 3 + (inverseTurns - 1);
}

function invertSequence(sequence) {
  return sequence.slice().reverse().map(invertMove);
}

function simplifyMoves(sequence) {
  let current = sequence.slice();
  let changed = true;
  while (changed) {
    changed = false;
    const next = [];
    for (const move of current) {
      if (next.length > 0) {
        const previous = next[next.length - 1];
        if (Math.floor(previous / 3) === Math.floor(move / 3)) {
          const previousTurns = (previous % 3) + 1;
          const moveTurns = (move % 3) + 1;
          const total = (previousTurns + moveTurns) % 4;
          next.pop();
          if (total !== 0) {
            next.push(Math.floor(move / 3) * 3 + (total - 1));
          }
          changed = true;
          continue;
        }
      }
      next.push(move);
    }
    current = next;
  }
  return current;
}

function relabelSequence(text, faceMap) {
  return text
    .trim()
    .split(/\s+/)
    .map((token) => {
      const face = token[0];
      const tokenSuffix = token.slice(1);
      return faceMap[face] + tokenSuffix;
    })
    .join(' ');
}

// ---------------------------------------------------------------------------
// D-cross table: exact shortest paths for the four D edges under face turns
// ---------------------------------------------------------------------------

let crossDistanceTable = null;

function crossCodeFromPositions(positions, orientations) {
  let code = 0;
  for (let i = 0; i < 4; i++) {
    code |= positions[i] << (4 * i);
    code |= orientations[i] << (16 + i);
  }
  return code;
}

function crossStateCode(state) {
  const positions = [0, 0, 0, 0];
  const orientations = [0, 0, 0, 0];
  for (let pos = 0; pos < 12; pos++) {
    const cubie = state.ep[pos];
    if (cubie >= 4 && cubie <= 7) {
      const slot = cubie - 4;
      positions[slot] = pos;
      orientations[slot] = state.eo[pos];
    }
  }
  return crossCodeFromPositions(positions, orientations);
}

function crossApplyMove(code, move) {
  let next = 0;
  for (let i = 0; i < 4; i++) {
    const pos = (code >> (4 * i)) & 15;
    const ori = (code >> (16 + i)) & 1;
    const dest = EDGE_DEST[move][pos];
    const nextOri = EDGE_ORI_MOVE[move][pos][ori];
    next |= dest << (4 * i);
    next |= nextOri << (16 + i);
  }
  return next;
}

function ensureCrossDistanceTable() {
  if (crossDistanceTable !== null) return;
  const distance = new Int8Array(1 << 20);
  distance.fill(-1);
  const queue = new Int32Array(190080);
  const goal = crossCodeFromPositions([4, 5, 6, 7], [0, 0, 0, 0]);
  let head = 0;
  let tail = 0;
  distance[goal] = 0;
  queue[tail++] = goal;

  while (head < tail) {
    const code = queue[head++];
    const nextDepth = distance[code] + 1;
    for (let move = 0; move < BASE_MOVE_COUNT; move++) {
      const next = crossApplyMove(code, move);
      if (distance[next] !== -1) continue;
      distance[next] = nextDepth;
      queue[tail++] = next;
    }
  }
  crossDistanceTable = distance;
}

function crossSolutionMoves(state) {
  ensureCrossDistanceTable();
  let code = crossStateCode(state);
  if (crossDistanceTable[code] < 0) {
    throw new Error('Error: left block (D cross) state is unreachable');
  }
  const moves = [];
  while (crossDistanceTable[code] > 0) {
    let found = false;
    for (let move = 0; move < BASE_MOVE_COUNT; move++) {
      const next = crossApplyMove(code, move);
      if (crossDistanceTable[next] === crossDistanceTable[code] - 1) {
        moves.push(move);
        code = next;
        found = true;
        break;
      }
    }
    if (!found) {
      throw new Error('Error: left block (D cross) distance descent failed');
    }
  }
  return moves;
}

// ---------------------------------------------------------------------------
// Macro actions and action transitions
// ---------------------------------------------------------------------------

function buildCornerActionTransition(sequence) {
  const transition = new Uint8Array(24);
  for (let pos = 0; pos < 8; pos++) {
    for (let ori = 0; ori < 3; ori++) {
      let currentPos = pos;
      let currentOri = ori;
      for (const move of sequence) {
        const nextOri = CORNER_ORI_MOVE[move][currentPos][currentOri];
        const nextPos = CORNER_DEST[move][currentPos];
        currentPos = nextPos;
        currentOri = nextOri;
      }
      transition[pos * 3 + ori] = currentPos * 3 + currentOri;
    }
  }
  return transition;
}

function buildEdgeActionTransition(sequence) {
  const transition = new Uint8Array(24);
  for (let pos = 0; pos < 12; pos++) {
    for (let ori = 0; ori < 2; ori++) {
      let currentPos = pos;
      let currentOri = ori;
      for (const move of sequence) {
        const nextOri = EDGE_ORI_MOVE[move][currentPos][currentOri];
        const nextPos = EDGE_DEST[move][currentPos];
        currentPos = nextPos;
        currentOri = nextOri;
      }
      transition[pos * 2 + ori] = currentPos * 2 + currentOri;
    }
  }
  return transition;
}

function makeAction(name, sequence) {
  return {
    name,
    sequence,
    cornerTransition: buildCornerActionTransition(sequence),
    edgeTransition: buildEdgeActionTransition(sequence),
    effect: applySequence(solvedState(), sequence)
  };
}

function addUniqueAction(list, seen, action) {
  const key = action.sequence.join(',');
  if (seen.has(key)) return;
  seen.add(key);
  list.push(action);
}

const U_ACTIONS = [
  makeAction('U', parseSequence('U')),
  makeAction('U2', parseSequence('U2')),
  makeAction("U'", parseSequence("U'"))
];

// -- D-corner triggers (they preserve a solved D cross) ----------------------

const BOTTOM_ACTIONS = [...U_ACTIONS];
{
  const seen = new Set(BOTTOM_ACTIONS.map((action) => action.sequence.join(',')));
  const triggers = [
    ['T_DFR', "R U R' U'"],
    ['T_DLF', "L' U' L U"],
    ['T_DBL', "L U L' U'"],
    ['T_DRB', "R' U' R U"]
  ];
  for (const [name, text] of triggers) {
    const action = makeAction(name, parseSequence(text));
    if (!crossSolved(action.effect)) continue;
    addUniqueAction(BOTTOM_ACTIONS, seen, action);
    const inverseText = invertSequence(action.sequence);
    const inverse = makeAction(`${name}'`, inverseText);
    if (crossSolved(inverse.effect)) {
      addUniqueAction(BOTTOM_ACTIONS, seen, inverse);
    }
  }
}

// -- Middle-edge insertion macros -------------------------------------------

const Y_FACE_MAPS = [
  { U: 'U', D: 'D', R: 'R', F: 'F', L: 'L', B: 'B' },
  { U: 'U', D: 'D', R: 'F', F: 'L', L: 'B', B: 'R' },
  { U: 'U', D: 'D', R: 'L', F: 'B', L: 'R', B: 'F' },
  { U: 'U', D: 'D', R: 'B', F: 'R', L: 'F', B: 'L' }
];

const MIDDLE_ACTIONS = [...U_ACTIONS];
{
  const seen = new Set(MIDDLE_ACTIONS.map((action) => action.sequence.join(',')));
  const baseAlgorithms = [
    "U R U' R' U' F' U F",       // right-hand insertion
    "U' L' U L U F U' F'"        // left-hand insertion
  ];
  for (const base of baseAlgorithms) {
    for (const faceMap of Y_FACE_MAPS) {
      const text = relabelSequence(base, faceMap);
      const action = makeAction('M', parseSequence(text));
      if (!dLayerSolved(action.effect)) continue;
      addUniqueAction(MIDDLE_ACTIONS, seen, action);
      const inverse = makeAction("M'", invertSequence(action.sequence));
      if (dLayerSolved(inverse.effect)) {
        addUniqueAction(MIDDLE_ACTIONS, seen, inverse);
      }
    }
  }
}

// -- CMLL corner-orientation macros -----------------------------------------

const CO_MACROS = [];
{
  const seen = new Set();
  const algorithms = [
    "R U R' U R U2 R'",              // Sune
    "R U2 R' U' R U' R'",            // Anti-Sune
    "L' U' L U' L' U2 L",            // left Sune
    "L' U2 L U L' U L"               // left Anti-Sune
  ];
  for (const text of algorithms) {
    const action = makeAction('CO', parseSequence(text));
    if (!f2lSolved(action.effect)) continue;
    if (!topEdgesOriented(action.effect)) continue;
    addUniqueAction(CO_MACROS, seen, action);
    const inverse = makeAction("CO'", invertSequence(action.sequence));
    if (f2lSolved(inverse.effect) && topEdgesOriented(inverse.effect)) {
      addUniqueAction(CO_MACROS, seen, inverse);
    }
  }
}
const CO_ACTIONS = [...U_ACTIONS, ...CO_MACROS];

// -- CMLL corner-permutation macros -----------------------------------------

const CP_MACROS = [];
{
  const seen = new Set();
  const algorithms = [
    "R' F R' B2 R F' R' B2 R2",               // A-perm (3-cycle)
    "R U R' U' R' F R2 U' R' U' R U R' F'"    // T-perm (fallback swap)
  ];
  for (const text of algorithms) {
    const action = makeAction('CP', parseSequence(text));
    if (!f2lSolved(action.effect)) continue;
    if (!topCornersOriented(action.effect)) continue;
    if (!topEdgesOriented(action.effect)) continue;
    addUniqueAction(CP_MACROS, seen, action);
    const inverse = makeAction("CP'", invertSequence(action.sequence));
    if (
      f2lSolved(inverse.effect) &&
      topCornersOriented(inverse.effect) &&
      topEdgesOriented(inverse.effect)
    ) {
      addUniqueAction(CP_MACROS, seen, inverse);
    }
  }
}
const CP_ACTIONS = [...U_ACTIONS, ...CP_MACROS];

// ---------------------------------------------------------------------------
// BFS in bottom-corner state (all four D corners)
// ---------------------------------------------------------------------------

function encodeBottomCornerState(positions, orientations) {
  const positionPart =
    positions[0] |
    (positions[1] << 3) |
    (positions[2] << 6) |
    (positions[3] << 9);
  const orientationPart =
    orientations[0] +
    orientations[1] * 3 +
    orientations[2] * 9 +
    orientations[3] * 27;
  return positionPart | (orientationPart << 12);
}

function decodeBottomCornerState(code, positions, orientations) {
  positions[0] = code & 7;
  positions[1] = (code >> 3) & 7;
  positions[2] = (code >> 6) & 7;
  positions[3] = (code >> 9) & 7;
  let packed = code >> 12;
  orientations[0] = packed % 3;
  packed = (packed / 3) | 0;
  orientations[1] = packed % 3;
  packed = (packed / 3) | 0;
  orientations[2] = packed % 3;
  packed = (packed / 3) | 0;
  orientations[3] = packed % 3;
}

function bottomCornerActionPath(state) {
  if (BOTTOM_ACTIONS.length === 0) return null;
  const positions = [0, 0, 0, 0];
  const orientations = [0, 0, 0, 0];
  for (let pos = 0; pos < 8; pos++) {
    const cubie = state.cp[pos];
    if (cubie >= 4 && cubie <= 7) {
      const index = cubie - 4;
      positions[index] = pos;
      orientations[index] = state.co[pos];
    }
  }
  const start = encodeBottomCornerState(positions, orientations);
  const goal = encodeBottomCornerState([4, 5, 6, 7], [0, 0, 0, 0]);
  if (start === goal) return [];

  const maxStates = 331776;
  const visited = new Uint8Array(maxStates);
  const queueCode = new Int32Array(maxStates);
  const queueParent = new Int32Array(maxStates);
  const queueAction = new Int8Array(maxStates);
  let head = 0;
  let tail = 0;
  queueCode[tail] = start;
  queueParent[tail] = -1;
  queueAction[tail] = -1;
  visited[start] = 1;
  tail++;

  const currentPositions = [0, 0, 0, 0];
  const currentOrientations = [0, 0, 0, 0];
  const nextPositions = [0, 0, 0, 0];
  const nextOrientations = [0, 0, 0, 0];

  while (head < tail) {
    const code = queueCode[head];
    decodeBottomCornerState(code, currentPositions, currentOrientations);
    for (let actionIndex = 0; actionIndex < BOTTOM_ACTIONS.length; actionIndex++) {
      const transition = BOTTOM_ACTIONS[actionIndex].cornerTransition;
      for (let i = 0; i < 4; i++) {
        const packed =
          transition[currentPositions[i] * 3 + currentOrientations[i]];
        nextPositions[i] = (packed / 3) | 0;
        nextOrientations[i] = packed % 3;
      }
      const next = encodeBottomCornerState(nextPositions, nextOrientations);
      if (visited[next]) continue;
      visited[next] = 1;
      if (tail >= maxStates) return null;
      queueCode[tail] = next;
      queueParent[tail] = head;
      queueAction[tail] = actionIndex;
      if (next === goal) {
        const actions = [];
        let cursor = tail;
        while (cursor !== 0) {
          actions.push(BOTTOM_ACTIONS[queueAction[cursor]]);
          cursor = queueParent[cursor];
        }
        actions.reverse();
        return actions;
      }
      tail++;
    }
    head++;
  }
  return null;
}

// ---------------------------------------------------------------------------
// BFS in middle-edge state
// ---------------------------------------------------------------------------

function middleLocalPosition(globalPosition) {
  if (globalPosition >= 0 && globalPosition <= 3) return globalPosition;
  if (globalPosition >= 8 && globalPosition <= 11) return globalPosition - 4;
  return -1;
}

function encodeMiddleState(localPositions, orientations) {
  return (
    localPositions[0] |
    (localPositions[1] << 3) |
    (localPositions[2] << 6) |
    (localPositions[3] << 9) |
    (orientations[0] << 12) |
    (orientations[1] << 13) |
    (orientations[2] << 14) |
    (orientations[3] << 15)
  );
}

function middleEdgeActionPath(state) {
  if (MIDDLE_ACTIONS.length === 0) return null;
  const globalPositions = [0, 0, 0, 0];
  const orientations = [0, 0, 0, 0];
  for (let pos = 0; pos < 12; pos++) {
    const cubie = state.ep[pos];
    if (cubie >= 8 && cubie <= 11) {
      const index = cubie - 8;
      globalPositions[index] = pos;
      orientations[index] = state.eo[pos];
    }
  }
  const localPositions = globalPositions.map(middleLocalPosition);
  if (localPositions.some((position) => position < 0)) return null;
  const start = encodeMiddleState(localPositions, orientations);
  const goal = encodeMiddleState([4, 5, 6, 7], [0, 0, 0, 0]);
  if (start === goal) return [];

  const maxStates = 65536;
  const visited = new Uint8Array(maxStates);
  const queueCode = new Int32Array(maxStates);
  const queueParent = new Int32Array(maxStates);
  const queueAction = new Int8Array(maxStates);
  let head = 0;
  let tail = 0;
  queueCode[tail] = start;
  queueParent[tail] = -1;
  queueAction[tail] = -1;
  visited[start] = 1;
  tail++;

  const currentLocal = [0, 0, 0, 0];
  const currentOri = [0, 0, 0, 0];
  const nextLocal = [0, 0, 0, 0];
  const nextOri = [0, 0, 0, 0];

  while (head < tail) {
    const code = queueCode[head];
    currentLocal[0] = code & 7;
    currentLocal[1] = (code >> 3) & 7;
    currentLocal[2] = (code >> 6) & 7;
    currentLocal[3] = (code >> 9) & 7;
    currentOri[0] = (code >> 12) & 1;
    currentOri[1] = (code >> 13) & 1;
    currentOri[2] = (code >> 14) & 1;
    currentOri[3] = (code >> 15) & 1;

    for (let actionIndex = 0; actionIndex < MIDDLE_ACTIONS.length; actionIndex++) {
      const transition = MIDDLE_ACTIONS[actionIndex].edgeTransition;
      let valid = true;
      for (let i = 0; i < 4; i++) {
        const globalPos = currentLocal[i] < 4 ? currentLocal[i] : currentLocal[i] + 4;
        const packed = transition[globalPos * 2 + currentOri[i]];
        const nextGlobal = packed >> 1;
        const local = middleLocalPosition(nextGlobal);
        if (local < 0) {
          valid = false;
          break;
        }
        nextLocal[i] = local;
        nextOri[i] = packed & 1;
      }
      if (!valid) continue;
      const next = encodeMiddleState(nextLocal, nextOri);
      if (visited[next]) continue;
      visited[next] = 1;
      if (tail >= maxStates) return null;
      queueCode[tail] = next;
      queueParent[tail] = head;
      queueAction[tail] = actionIndex;
      if (next === goal) {
        const actions = [];
        let cursor = tail;
        while (cursor !== 0) {
          actions.push(MIDDLE_ACTIONS[queueAction[cursor]]);
          cursor = queueParent[cursor];
        }
        actions.reverse();
        return actions;
      }
      tail++;
    }
    head++;
  }
  return null;
}

// Solve only FL and BL.  The D layer is already solved, so the middle-slice
// insertion macros preserve it and the two target cubies cannot be in the D
// layer.  This is the actual left-block completion search.
function encodeMiddlePair(positions, orientations) {
  return (
    positions[0] |
    (positions[1] << 3) |
    (orientations[0] << 6) |
    (orientations[1] << 7)
  );
}

function middlePairActionPath(state) {
  if (MIDDLE_ACTIONS.length === 0) return null;
  const targetCubies = [9, 10]; // FL, BL
  const positions = [0, 0];
  const orientations = [0, 0];
  for (let pos = 0; pos < 12; pos++) {
    const cubie = state.ep[pos];
    const index = targetCubies.indexOf(cubie);
    if (index >= 0) {
      const local = middleLocalPosition(pos);
      if (local < 0) return null;
      positions[index] = local;
      orientations[index] = state.eo[pos];
    }
  }
  const start = encodeMiddlePair(positions, orientations);
  const goal = encodeMiddlePair([5, 6], [0, 0]); // FL local 5, BL local 6
  if (start === goal) return [];

  const maxStates = 256;
  const visited = new Uint8Array(maxStates);
  const queueCode = new Int32Array(maxStates);
  const queueParent = new Int32Array(maxStates);
  const queueAction = new Int8Array(maxStates);
  let head = 0;
  let tail = 0;
  queueCode[tail] = start;
  queueParent[tail] = -1;
  queueAction[tail] = -1;
  visited[start] = 1;
  tail++;

  const currentPositions = [0, 0];
  const currentOri = [0, 0];
  const nextPositions = [0, 0];
  const nextOri = [0, 0];

  while (head < tail) {
    const code = queueCode[head];
    currentPositions[0] = code & 7;
    currentPositions[1] = (code >> 3) & 7;
    currentOri[0] = (code >> 6) & 1;
    currentOri[1] = (code >> 7) & 1;

    for (let actionIndex = 0; actionIndex < MIDDLE_ACTIONS.length; actionIndex++) {
      const transition = MIDDLE_ACTIONS[actionIndex].edgeTransition;
      let valid = true;
      for (let i = 0; i < 2; i++) {
        const globalPos =
          currentPositions[i] < 4 ? currentPositions[i] : currentPositions[i] + 4;
        const packed = transition[globalPos * 2 + currentOri[i]];
        const nextGlobal = packed >> 1;
        const local = middleLocalPosition(nextGlobal);
        if (local < 0) {
          valid = false;
          break;
        }
        nextPositions[i] = local;
        nextOri[i] = packed & 1;
      }
      if (!valid) continue;
      const next = encodeMiddlePair(nextPositions, nextOri);
      if (visited[next]) continue;
      visited[next] = 1;
      if (tail >= maxStates) return null;
      queueCode[tail] = next;
      queueParent[tail] = head;
      queueAction[tail] = actionIndex;
      if (next === goal) {
        const actions = [];
        let cursor = tail;
        while (cursor !== 0) {
          actions.push(MIDDLE_ACTIONS[queueAction[cursor]]);
          cursor = queueParent[cursor];
        }
        actions.reverse();
        return actions;
      }
      tail++;
    }
    head++;
  }
  return null;
}

// ---------------------------------------------------------------------------
// CMLL corner BFS (orientation and permutation)
// ---------------------------------------------------------------------------

function topCornerStateFromCube(state) {
  const positions = [0, 0, 0, 0];
  const orientations = [0, 0, 0, 0];
  for (let pos = 0; pos < 8; pos++) {
    const cubie = state.cp[pos];
    if (cubie >= 0 && cubie <= 3) {
      positions[cubie] = pos;
      orientations[cubie] = state.co[pos];
    }
  }
  for (let i = 0; i < 4; i++) {
    if (positions[i] > 3) return null;
  }
  return { positions, orientations };
}

function encodeTopCorner(positions, orientations) {
  const positionPart =
    positions[0] |
    (positions[1] << 2) |
    (positions[2] << 4) |
    (positions[3] << 6);
  const orientationPart =
    orientations[0] +
    orientations[1] * 3 +
    orientations[2] * 9 +
    orientations[3] * 27;
  return positionPart | (orientationPart << 8);
}

function topCornerPath(state, actions, goalMode) {
  if (actions.length === 0) return null;
  const tracked = topCornerStateFromCube(state);
  if (tracked === null) return null;
  const start = encodeTopCorner(tracked.positions, tracked.orientations);
  const goalReached = (positions, orientations) => {
    if (orientations.some((value) => value !== 0)) return false;
    if (goalMode === 'orient') return true;
    for (let i = 0; i < 4; i++) {
      if (positions[i] !== i) return false;
    }
    return true;
  };
  if (goalReached(tracked.positions, tracked.orientations)) return [];

  const maxStates = 20736;
  const visited = new Uint8Array(maxStates);
  const queueCode = new Int32Array(maxStates);
  const queueParent = new Int32Array(maxStates);
  const queueAction = new Int8Array(maxStates);
  let head = 0;
  let tail = 0;
  queueCode[tail] = start;
  queueParent[tail] = -1;
  queueAction[tail] = -1;
  visited[start] = 1;
  tail++;

  const currentPositions = [0, 0, 0, 0];
  const currentOri = [0, 0, 0, 0];
  const nextPositions = [0, 0, 0, 0];
  const nextOri = [0, 0, 0, 0];

  while (head < tail) {
    const code = queueCode[head];
    currentPositions[0] = code & 3;
    currentPositions[1] = (code >> 2) & 3;
    currentPositions[2] = (code >> 4) & 3;
    currentPositions[3] = (code >> 6) & 3;
    let packedOri = code >> 8;
    currentOri[0] = packedOri % 3;
    packedOri = (packedOri / 3) | 0;
    currentOri[1] = packedOri % 3;
    packedOri = (packedOri / 3) | 0;
    currentOri[2] = packedOri % 3;
    packedOri = (packedOri / 3) | 0;
    currentOri[3] = packedOri % 3;

    for (let actionIndex = 0; actionIndex < actions.length; actionIndex++) {
      const transition = actions[actionIndex].cornerTransition;
      let valid = true;
      for (let i = 0; i < 4; i++) {
        const packed =
          transition[currentPositions[i] * 3 + currentOri[i]];
        const nextPos = (packed / 3) | 0;
        if (nextPos > 3) {
          valid = false;
          break;
        }
        nextPositions[i] = nextPos;
        nextOri[i] = packed % 3;
      }
      if (!valid) continue;
      const next = encodeTopCorner(nextPositions, nextOri);
      if (visited[next]) continue;
      visited[next] = 1;
      if (tail >= maxStates) return null;
      queueCode[tail] = next;
      queueParent[tail] = head;
      queueAction[tail] = actionIndex;
      if (goalReached(nextPositions, nextOri)) {
        const path = [];
        let cursor = tail;
        while (cursor !== 0) {
          path.push(actions[queueAction[cursor]]);
          cursor = queueParent[cursor];
        }
        path.reverse();
        return path;
      }
      tail++;
    }
    head++;
  }
  return null;
}

// ---------------------------------------------------------------------------
// LSE: exact shortest paths inside the M/U group
// ---------------------------------------------------------------------------
//
// After CMLL the only unsolved pieces are the six edges UL, UR, UF, UB, DF,
// DB, the four U corners, and the four M-slice centres.  Every M/U move keeps
// the rest of the cube fixed.  We encode:
//   - the permutation of the six edges (720 states)
//   - their orientations (64 states)
//   - the U-quarter-turn offset of the four U corners (4 states)
//   - the M-quarter-turn offset of the four M-slice centres (4 states)
// and precompute a distance table from solved.  A descent through that table
// gives a complete, bounded LSE solution made only of U and M moves.

const LSE_MOVE_INDICES = [0, 1, 2, M_INDEX, M2_INDEX, M_PRIME_INDEX];
const LSE_MOVE_TOKENS = ['U', 'U2', "U'", 'M', 'M2', "M'"];
const LSE_U_DELTA = [1, 2, 3, 0, 0, 0];
const LSE_C_DELTA = [0, 0, 0, 1, 2, 3];

const LSE_GLOBAL_POS = [2, 0, 1, 3, 5, 7]; // UL, UR, UF, UB, DF, DB
const LSE_LOCAL_OF_GLOBAL = new Map([
  [2, 0],
  [0, 1],
  [1, 2],
  [3, 3],
  [5, 4],
  [7, 5]
]);

function permKey(perm) {
  return (
    perm[0] |
    (perm[1] << 3) |
    (perm[2] << 6) |
    (perm[3] << 9) |
    (perm[4] << 12) |
    (perm[5] << 15)
  );
}

const LSE_PERMS = [];
const LSE_PERM_RANK = new Int16Array(1 << 18);
LSE_PERM_RANK.fill(-1);
{
  const current = [];
  const used = new Uint8Array(6);
  const generate = () => {
    if (current.length === 6) {
      const rank = LSE_PERMS.length;
      LSE_PERMS.push(current.slice());
      LSE_PERM_RANK[permKey(current)] = rank;
      return;
    }
    for (let value = 0; value < 6; value++) {
      if (used[value]) continue;
      used[value] = 1;
      current.push(value);
      generate();
      current.pop();
      used[value] = 0;
    }
  };
  generate();
}

const LSE_PERM_MOVE = new Uint16Array(720 * 6);
const LSE_EO_MOVE = new Uint8Array(64 * 6);
for (let rank = 0; rank < 720; rank++) {
  const perm = LSE_PERMS[rank];
  for (let moveSlot = 0; moveSlot < 6; moveSlot++) {
    const move = LSE_MOVE_INDICES[moveSlot];
    const nextPerm = new Array(6);
    for (let src = 0; src < 6; src++) {
      const globalPos = LSE_GLOBAL_POS[src];
      const nextGlobal = EDGE_DEST[move][globalPos];
      const destLocal = LSE_LOCAL_OF_GLOBAL.get(nextGlobal);
      if (destLocal === undefined) {
        throw new Error('Error: internal LSE permutation table is broken');
      }
      nextPerm[destLocal] = perm[src];
    }
    LSE_PERM_MOVE[rank * 6 + moveSlot] = LSE_PERM_RANK[permKey(nextPerm)];
  }
}
for (let bits = 0; bits < 64; bits++) {
  for (let moveSlot = 0; moveSlot < 6; moveSlot++) {
    const move = LSE_MOVE_INDICES[moveSlot];
    let nextBits = 0;
    for (let src = 0; src < 6; src++) {
      const globalPos = LSE_GLOBAL_POS[src];
      const nextGlobal = EDGE_DEST[move][globalPos];
      const destLocal = LSE_LOCAL_OF_GLOBAL.get(nextGlobal);
      if (destLocal === undefined) {
        throw new Error('Error: internal LSE orientation table is broken');
      }
      const bit = (bits >> src) & 1;
      const flip = EDGE_ORI_MOVE[move][globalPos][0];
      nextBits |= (bit ^ flip) << destLocal;
    }
    LSE_EO_MOVE[bits * 6 + moveSlot] = nextBits;
  }
}

const LSE_STATE_COUNT = 720 * 64 * 4 * 4;

let lseDistanceTable = null;   // distance to the fully solved LSE state
let lseEoTable = null;         // distance to any all-edges-oriented state
let lseUlurTable = null;       // distance to any EO + UL/UR-solved state

function lseIndex(rank, eo, uoff, crot) {
  return (rank << 10) | (eo << 4) | (uoff << 2) | crot;
}

function buildLseDistanceTable(goals) {
  const distance = new Uint8Array(LSE_STATE_COUNT);
  distance.fill(255);
  const queue = new Int32Array(LSE_STATE_COUNT);
  let head = 0;
  let tail = 0;
  for (const goal of goals) {
    if (distance[goal] !== 255) continue;
    distance[goal] = 0;
    queue[tail++] = goal;
  }

  while (head < tail) {
    const state = queue[head++];
    const rank = state >> 10;
    const eo = (state >> 4) & 63;
    const uoff = (state >> 2) & 3;
    const crot = state & 3;
    const nextDepth = distance[state] + 1;
    for (let moveSlot = 0; moveSlot < 6; moveSlot++) {
      const nextRank = LSE_PERM_MOVE[rank * 6 + moveSlot];
      const nextEo = LSE_EO_MOVE[eo * 6 + moveSlot];
      const nextU = (uoff + LSE_U_DELTA[moveSlot]) & 3;
      const nextC = (crot + LSE_C_DELTA[moveSlot]) & 3;
      const next = lseIndex(nextRank, nextEo, nextU, nextC);
      if (distance[next] !== 255) continue;
      distance[next] = nextDepth;
      queue[tail++] = next;
    }
  }
  return distance;
}

function ensureLseDistanceTable() {
  if (lseDistanceTable !== null) return;
  const identityKey = permKey([0, 1, 2, 3, 4, 5]);
  const goalRank = LSE_PERM_RANK[identityKey];
  if (goalRank < 0) {
    throw new Error('Error: internal LSE permutation index is broken');
  }
  lseDistanceTable = buildLseDistanceTable([lseIndex(goalRank, 0, 0, 0)]);
}

function ensureLseEoTable() {
  if (lseEoTable !== null) return;
  const goals = [];
  for (let rank = 0; rank < 720; rank++) {
    for (let uoff = 0; uoff < 4; uoff++) {
      for (let crot = 0; crot < 4; crot++) {
        goals.push(lseIndex(rank, 0, uoff, crot));
      }
    }
  }
  lseEoTable = buildLseDistanceTable(goals);
}

function ensureLseUlurTable() {
  if (lseUlurTable !== null) return;
  const goals = [];
  for (let rank = 0; rank < 720; rank++) {
    const perm = LSE_PERMS[rank];
    // Local slot 0 is UL and local slot 1 is UR.
    if (perm[0] !== 0 || perm[1] !== 1) continue;
    for (let uoff = 0; uoff < 4; uoff++) {
      for (let crot = 0; crot < 4; crot++) {
        goals.push(lseIndex(rank, 0, uoff, crot));
      }
    }
  }
  lseUlurTable = buildLseDistanceTable(goals);
}

function centerRotationFromState(state) {
  let test = SOLVED_CENTERS.slice();
  for (let turns = 0; turns < 4; turns++) {
    let match = true;
    for (let pos = 0; pos < 6; pos++) {
      if (test[pos] !== state.ce[pos]) {
        match = false;
        break;
      }
    }
    if (match) return turns;
    const next = new Array(6);
    for (let pos = 0; pos < 6; pos++) {
      next[CENTER_DEST[M_INDEX][pos]] = test[pos];
    }
    test = next;
  }
  return -1;
}

function uOffsetFromState(state) {
  // After CMLL the U corners form a pure U-rotation family: their orientations
  // are zero and their permutation is U^k, while the D corners stay solved.
  for (let pos = 0; pos < 8; pos++) {
    if (state.co[pos] !== 0) return -1;
  }
  let expected = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let turns = 0; turns < 4; turns++) {
    let matches = true;
    for (let pos = 0; pos < 8; pos++) {
      if (state.cp[pos] !== expected[pos]) {
        matches = false;
        break;
      }
    }
    if (matches) return turns;
    const next = new Array(8);
    for (let pos = 0; pos < 8; pos++) {
      next[CORNER_DEST[0][pos]] = expected[pos];
    }
    expected = next;
  }
  return -1;
}

function lseEoSolved(state) {
  for (const globalPos of LSE_GLOBAL_POS) {
    if (state.eo[globalPos] !== 0) return false;
  }
  return true;
}

function lseUlUrSolved(state) {
  // Global edge positions: 2 = UL, 0 = UR.
  return (
    state.ep[2] === 2 &&
    state.eo[2] === 0 &&
    state.ep[0] === 0 &&
    state.eo[0] === 0
  );
}

function lseIndexFromState(state) {
  // The LSE group is only valid if every piece outside the six edges and the
  // U corners is already solved.  CMLL and the block stages guarantee this;
  // the check makes a broken stage fail loudly instead of corrupting LSE.
  const uoff = uOffsetFromState(state);
  if (uoff < 0) return null;

  const fixedEdges = [4, 6, 8, 9, 10, 11]; // DR, DL, FR, FL, BL, BR
  for (const pos of fixedEdges) {
    if (state.ep[pos] !== pos || state.eo[pos] !== 0) return null;
  }

  const perm = new Array(6);
  let eoBits = 0;
  for (let local = 0; local < 6; local++) {
    const globalPos = LSE_GLOBAL_POS[local];
    const globalCubie = state.ep[globalPos];
    const localCubie = LSE_LOCAL_OF_GLOBAL.get(globalCubie);
    if (localCubie === undefined) return null;
    perm[local] = localCubie;
    if (state.eo[globalPos]) eoBits |= 1 << local;
  }
  const rank = LSE_PERM_RANK[permKey(perm)];
  if (rank < 0) return null;
  const crot = centerRotationFromState(state);
  if (crot < 0) return null;
  return lseIndex(rank, eoBits, uoff, crot);
}

function lsePathToGoal(startIndex, distance, stageName) {
  if (distance[startIndex] === 255) {
    throw new Error(`Error: LSE ${stageName} state is unreachable`);
  }
  let state = startIndex;
  const moves = [];
  while (distance[state] > 0) {
    const rank = state >> 10;
    const eo = (state >> 4) & 63;
    const uoff = (state >> 2) & 3;
    const crot = state & 3;
    let nextState = -1;
    let nextMove = -1;
    for (let moveSlot = 0; moveSlot < 6; moveSlot++) {
      const nextRank = LSE_PERM_MOVE[rank * 6 + moveSlot];
      const nextEo = LSE_EO_MOVE[eo * 6 + moveSlot];
      const nextU = (uoff + LSE_U_DELTA[moveSlot]) & 3;
      const nextC = (crot + LSE_C_DELTA[moveSlot]) & 3;
      const candidate = lseIndex(nextRank, nextEo, nextU, nextC);
      if (distance[candidate] === distance[state] - 1) {
        nextState = candidate;
        nextMove = LSE_MOVE_INDICES[moveSlot];
        break;
      }
    }
    if (nextState < 0) {
      throw new Error(`Error: LSE ${stageName} distance descent failed`);
    }
    moves.push(nextMove);
    state = nextState;
  }
  return moves;
}

// ---------------------------------------------------------------------------
// Stage runners
// ---------------------------------------------------------------------------

function appendMoves(state, sequence, solution) {
  let current = state;
  for (const move of sequence) {
    solution.push(move);
    current = applyMove(current, move);
  }
  return current;
}

function appendActions(state, actions, solution) {
  let current = state;
  for (const action of actions) {
    current = appendMoves(current, action.sequence, solution);
  }
  return current;
}

function compactAndLimit(solution, stageName) {
  const compacted = simplifyMoves(solution);
  solution.length = 0;
  for (const move of compacted) solution.push(move);
  if (solution.length > 200) {
    throw new Error(`Error: ${stageName} exceeded the 200-move limit`);
  }
}

function solveLeftBlockStage(state, solution) {
  let next = state;

  const crossMoves = crossSolutionMoves(next);
  next = appendMoves(next, crossMoves, solution);
  if (!crossSolved(next)) {
    throw new Error('Error: left block (D cross) verification failed');
  }

  const cornerPath = bottomCornerActionPath(next);
  if (cornerPath === null) {
    throw new Error('Error: left block (D corners) search failed');
  }
  next = appendActions(next, cornerPath, solution);
  if (!dLayerSolved(next)) {
    throw new Error('Error: left block (D corners) verification failed');
  }

  const pairPath = middlePairActionPath(next);
  if (pairPath === null) {
    throw new Error('Error: left block (FL/BL) search failed');
  }
  next = appendActions(next, pairPath, solution);
  if (!leftBlockSolved(next) || !dLayerSolved(next)) {
    throw new Error('Error: left block (FL/BL) verification failed');
  }

  compactAndLimit(solution, 'left block');
  return next;
}

function solveRightBlockStage(state, solution) {
  const path = middleEdgeActionPath(state);
  if (path === null) {
    throw new Error('Error: right block (FR/BR) search failed');
  }
  const next = appendActions(state, path, solution);
  if (!f2lSolved(next) || !rightBlockSolved(next) || !leftBlockSolved(next)) {
    throw new Error('Error: right block verification failed');
  }
  compactAndLimit(solution, 'right block');
  return next;
}

function solveCmllOrientationStage(state, solution) {
  const path = topCornerPath(state, CO_ACTIONS, 'orient');
  if (path === null) {
    throw new Error('Error: CMLL orientation search failed');
  }
  const next = appendActions(state, path, solution);
  if (!f2lSolved(next) || !topCornersOriented(next)) {
    throw new Error('Error: CMLL orientation verification failed');
  }
  compactAndLimit(solution, 'CMLL orientation');
  return next;
}

function solveCmllPermutationStage(state, solution) {
  const path = topCornerPath(state, CP_ACTIONS, 'solved');
  if (path === null) {
    throw new Error('Error: CMLL permutation search failed');
  }
  const next = appendActions(state, path, solution);
  if (!f2lSolved(next) || !topCornersSolved(next)) {
    throw new Error('Error: CMLL permutation verification failed');
  }
  compactAndLimit(solution, 'CMLL permutation');
  return next;
}

function solveLseStage(state, solution) {
  let current = state;
  let start = lseIndexFromState(current);
  if (start === null) {
    throw new Error('Error: LSE precheck failed');
  }

  // 4a. Edge orientation, using only U and M moves.
  ensureLseEoTable();
  let moves = lsePathToGoal(start, lseEoTable, 'EO');
  current = appendMoves(current, moves, solution);
  if (!lseEoSolved(current)) {
    throw new Error('Error: LSE EO verification failed');
  }
  compactAndLimit(solution, 'LSE EO');

  // 4b. Place UL and UR while the final state also has EO intact.
  start = lseIndexFromState(current);
  if (start === null) {
    throw new Error('Error: LSE UL/UR precheck failed');
  }
  ensureLseUlurTable();
  moves = lsePathToGoal(start, lseUlurTable, 'UL/UR');
  current = appendMoves(current, moves, solution);
  if (!lseEoSolved(current) || !lseUlUrSolved(current)) {
    throw new Error('Error: LSE UL/UR verification failed');
  }
  compactAndLimit(solution, 'LSE UL/UR');

  // 4c. The last four M-slice edges and the M-slice centres.
  start = lseIndexFromState(current);
  if (start === null) {
    throw new Error('Error: LSE final precheck failed');
  }
  ensureLseDistanceTable();
  moves = lsePathToGoal(start, lseDistanceTable, 'M-slice');
  current = appendMoves(current, moves, solution);
  if (!isSolvedState(current)) {
    throw new Error('Error: LSE M-slice verification failed');
  }
  compactAndLimit(solution, 'LSE');
  return current;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function solveRoux(facelets) {
  try {
    const initialState = parseFacelets(facelets);
    if (isSolvedState(initialState)) return '';

    let state = initialState;
    const solution = [];

    state = solveLeftBlockStage(state, solution);
    state = solveRightBlockStage(state, solution);
    state = solveCmllOrientationStage(state, solution);
    state = solveCmllPermutationStage(state, solution);
    state = solveLseStage(state, solution);

    const compacted = simplifyMoves(solution);
    if (compacted.length > 200) {
      return `Error: solution has ${compacted.length} moves, exceeding 200`;
    }
    const replayed = applySequence(initialState, compacted);
    if (!isSolvedState(replayed)) {
      return 'Error: final replay verification failed';
    }
    return compacted.map((move) => MOVE_NAMES[move]).join(' ');
  } catch (error) {
    let message = error && error.message ? String(error.message) : String(error);
    if (!message.startsWith('Error')) message = 'Error: ' + message;
    return message;
  }
}
