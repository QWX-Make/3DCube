// CFOP solver for the 3x3x3 Rubik's cube (standard CFOP; full 1-look last layer).
//
// Facelet order and orientation follow Kociemba's convention:
//   U(0..8) R(9..17) F(18..26) D(27..35) L(36..44) B(45..53)
// Each face is row-major as seen from outside the cube.
//
// The solver is self contained.  All cubie move tables are derived from 3D
// sticker geometry, so no table is copied blindly.
//
// Stages:
//   1. D cross                      exact breadth-first table
//   2. F2L (four corner+edge pairs) short macro search, pairing before insert
//   3.  OLL                          full 57-case 1-look OLL
//   4.  PLL                          full 21-case 1-look PLL
//   (the old two-look OLL/PLL path is kept only as a fallback)
// Move tables include E / M / S slices; standard algorithms written with
// wide moves (r, f, ...) or x rotations are expanded to URFDLB + E/M/S.
//
// Every stage is independently verified on the full cubie state before the
// next stage starts.  All searches are finite and bounded; a failure returns
// an "Error ..." string instead of looping forever.

const FACE_NAMES = ['U', 'R', 'F', 'D', 'L', 'B'];
const FACE_START = { U: 0, R: 9, F: 18, D: 27, L: 36, B: 45 };

const CORNER_FACELETS = [
  [8, 9, 20],    // URF: U9 R1 F3
  [6, 18, 38],   // UFL: U7 F1 L3
  [0, 36, 47],   // ULB: U1 L1 B3
  [2, 45, 11],   // UBR: U3 B1 R3
  [29, 26, 15],  // DFR: D3 F9 R7
  [27, 44, 24],  // DLF: D1 L9 F7
  [33, 53, 42],  // DBL: D7 B9 L7
  [35, 17, 51]   // DRB: D9 R9 B7
];

const EDGE_FACELETS = [
  [5, 10],   // UR: U6 R2
  [7, 19],   // UF: U8 F2
  [3, 37],   // UL: U4 L2
  [1, 46],   // UB: U2 B2
  [32, 16],  // DR: D6 R8
  [28, 25],  // DF: D2 F8
  [30, 43],  // DL: D4 L8
  [34, 52],  // DB: D8 B8
  [23, 12],  // FR: F6 R4
  [21, 41],  // FL: F4 L6
  [50, 39],  // BL: B6 L4
  [48, 14]   // BR: B4 R6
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

const CORNER_COLOR_KEY = new Map(
  CORNER_COLORS.map((colors, index) => [colors.slice().sort().join(''), index])
);
const EDGE_COLOR_KEY = new Map(
  EDGE_COLORS.map((colors, index) => [colors.slice().sort().join(''), index])
);

// ---------------------------------------------------------------------------
// Face turns (clockwise as seen from outside the turned face)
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
const CORNER_DEST = [];
const CORNER_ORI_MOVE = [];
const EDGE_DEST = [];
const EDGE_ORI_MOVE = [];

for (let f = 0; f < FACE_NAMES.length; f++) {
  const face = FACE_NAMES[f];
  const axis = FACE_AXIS[face];
  const axisIndex = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  const sign = FACE_SIGN[face];
  const quarter = FACE_QUARTER_ANGLE[face];

  for (let turns = 1; turns <= 3; turns++) {
    const moveIndex = f * 3 + (turns - 1);
    const suffix = turns === 1 ? '' : turns === 2 ? '2' : "'";
    const name = face + suffix;
    MOVE_NAMES[moveIndex] = name;
    MOVE_INDEX[name] = moveIndex;

    const angle = quarter * turns;
    const cDest = new Uint8Array(8);
    const cOri = Array.from({ length: 8 }, () => new Uint8Array(3));
    for (let pos = 0; pos < 8; pos++) {
      const coord = CORNER_COORD[pos];
      if (coord[axisIndex] !== sign) {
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
      if (coord[axisIndex] !== sign) {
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

    CORNER_DEST[moveIndex] = cDest;
    CORNER_ORI_MOVE[moveIndex] = cOri;
    EDGE_DEST[moveIndex] = eDest;
    EDGE_ORI_MOVE[moveIndex] = eOri;
  }
}


// ---------------------------------------------------------------------------
// Slice moves E / M / S
//   E = equator between U and D, same direction as D  (angle +90 here)
//   M = middle between L and R,   same direction as L  (angle +90 here)
//   S = standing between F and B, same direction as F  (angle -90 here)
// ---------------------------------------------------------------------------
const SLICE_MOVE_GROUPS = [
  { name: 'E', axis: 'y', axisIndex: 1, layer: 0, quarter: 90 },
  { name: 'M', axis: 'x', axisIndex: 0, layer: 0, quarter: 90 },
  { name: 'S', axis: 'z', axisIndex: 2, layer: 0, quarter: -90 },
];

for (let g = 0; g < SLICE_MOVE_GROUPS.length; g++) {
  const def = SLICE_MOVE_GROUPS[g];
  const face = def.name;
  const axis = def.axis;
  const axisIndex = def.axisIndex;
  const layer = def.layer;
  const quarter = def.quarter;

  for (let turns = 1; turns <= 3; turns++) {
    const moveIndex = (FACE_NAMES.length + g) * 3 + (turns - 1);
    const suffix = turns === 1 ? '' : turns === 2 ? '2' : "'";
    const name = face + suffix;
    MOVE_NAMES[moveIndex] = name;
    MOVE_INDEX[name] = moveIndex;

    const angle = quarter * turns;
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
      if (dest === undefined) throw new Error('Error: internal corner geometry table is broken');
      cDest[pos] = dest;
      for (let ori = 0; ori < 3; ori++) {
        const rotatedNormal = rotate3(CORNER_NORMALS[pos][ori], axis, angle);
        let nextOri = -1;
        for (let k = 0; k < 3; k++) {
          if (same3(rotatedNormal, CORNER_NORMALS[dest][k])) { nextOri = k; break; }
        }
        if (nextOri < 0) throw new Error('Error: internal corner orientation table is broken');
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
      if (dest === undefined) throw new Error('Error: internal edge geometry table is broken');
      eDest[pos] = dest;
      for (let ori = 0; ori < 2; ori++) {
        const stickerNormal = rotate3(EDGE_NORMALS[pos][ori], axis, angle);
        if (same3(stickerNormal, EDGE_NORMALS[dest][0])) eOri[pos][ori] = 0;
        else if (same3(stickerNormal, EDGE_NORMALS[dest][1])) eOri[pos][ori] = 1;
        else throw new Error('Error: internal edge orientation table is broken');
      }
    }

    CORNER_DEST[moveIndex] = cDest;
    CORNER_ORI_MOVE[moveIndex] = cOri;
    EDGE_DEST[moveIndex] = eDest;
    EDGE_ORI_MOVE[moveIndex] = eOri;
  }
}

// ---------------------------------------------------------------------------
// Cubie state helpers
// ---------------------------------------------------------------------------

function solvedState() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  };
}

function cloneState(state) {
  return {
    cp: state.cp.slice(),
    co: state.co.slice(),
    ep: state.ep.slice(),
    eo: state.eo.slice()
  };
}

function applyMove(state, move) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);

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
  return { cp, co, ep, eo };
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

function f2lSolved(state) {
  return crossSolved(state) && bottomCornersSolved(state) && middleEdgesSolved(state);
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

function isSolvedState(state) {
  for (let pos = 0; pos < 8; pos++) {
    if (state.cp[pos] !== pos || state.co[pos] !== 0) return false;
  }
  for (let pos = 0; pos < 12; pos++) {
    if (state.ep[pos] !== pos || state.eo[pos] !== 0) return false;
  }
  return true;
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
    throw new Error('Error: corner orientation sum is invalid (one corner is twisted)');
  }
  if (edgeOrientationSum % 2 !== 0) {
    throw new Error('Error: edge orientation sum is invalid (one edge is flipped)');
  }
  if (permutationParity(cp) !== permutationParity(ep)) {
    throw new Error('Error: corner and edge permutation parity do not match');
  }

  return { cp, co, ep, eo };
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


// ---------------------------------------------------------------------------
// Standard 1-look OLL (57 cases) + 1-look PLL (21 cases)
// Algorithms: speedcubedb main algorithms, via @wodzik/cubecore
// (cfop/caseData.js, MPL-2.0). Wide moves and x rotations in the text are
// expanded to our own face + slice tokens; x/y/z are never emitted as moves.
// ---------------------------------------------------------------------------
const OLL_ALGS = [{"id": "OLL 1", "alg": "R U2 R2 F R F' U2 R' F R F'"}, {"id": "OLL 2", "alg": "R U' R2 D' r U r' D R2 U R'"}, {"id": "OLL 3", "alg": "R' F2 R2 U2 R' F R U2 R2 F2 R"}, {"id": "OLL 4", "alg": "R' F2 R2 U2 R' F' R U2 R2 F2 R"}, {"id": "OLL 5", "alg": "r' U2 R U R' U r"}, {"id": "OLL 6", "alg": "r U2 R' U' R U' r'"}, {"id": "OLL 7", "alg": "r U R' U R U2 r'"}, {"id": "OLL 8", "alg": "r' U' R U' R' U2 r"}, {"id": "OLL 9", "alg": "R U R' U' R' F R2 U R' U' F'"}, {"id": "OLL 10", "alg": "R U R' U R' F R F' R U2 R'"}, {"id": "OLL 11", "alg": "r' R2 U R' U R U2 R' U M'"}, {"id": "OLL 12", "alg": "M' R' U' R U' R' U2 R U' M"}, {"id": "OLL 13", "alg": "F U R U2 R' U' R U R' F'"}, {"id": "OLL 14", "alg": "R' F R U R' F' R F U' F'"}, {"id": "OLL 15", "alg": "r' U' r R' U' R U r' U r"}, {"id": "OLL 16", "alg": "r U r' R U R' U' r U' r'"}, {"id": "OLL 17", "alg": "R U R' U R' F R F' U2 R' F R F'"}, {"id": "OLL 18", "alg": "R U2 R2 F R F' U2 M' U R U' r'"}, {"id": "OLL 19", "alg": "S' R U R' S U' R' F R F'"}, {"id": "OLL 20", "alg": "r U R' U' M2 U R U' R' U' M'"}, {"id": "OLL 21", "alg": "R U R' U R U' R' U R U2 R'"}, {"id": "OLL 22", "alg": "R U2 R2 U' R2 U' R2 U2 R"}, {"id": "OLL 23", "alg": "R2 D R' U2 R D' R' U2 R'"}, {"id": "OLL 24", "alg": "r U R' U' r' F R F'"}, {"id": "OLL 25", "alg": "R U2 R D R' U2 R D' R2"}, {"id": "OLL 26", "alg": "R U2 R' U' R U' R'"}, {"id": "OLL 27", "alg": "R U R' U R U2 R'"}, {"id": "OLL 28", "alg": "r U R' U' M U R U' R'"}, {"id": "OLL 29", "alg": "r2 D' r U r' D r2 U' r' U' r"}, {"id": "OLL 30", "alg": "r' D' r U' r' D r2 U' r' U r U r'"}, {"id": "OLL 31", "alg": "R' U' F U R U' R' F' R"}, {"id": "OLL 32", "alg": "S R U R' U' R' F R f'"}, {"id": "OLL 33", "alg": "R U R' U' R' F R F'"}, {"id": "OLL 34", "alg": "f R f' U' r' U' R U M'"}, {"id": "OLL 35", "alg": "R U2 R2 F R F' R U2 R'"}, {"id": "OLL 36", "alg": "R U R2 F' U' F U R2 U2 R'"}, {"id": "OLL 37", "alg": "F R' F' R U R U' R'"}, {"id": "OLL 38", "alg": "R U R' U R U' R' U' R' F R F'"}, {"id": "OLL 39", "alg": "R U R' F' U' F U R U2 R'"}, {"id": "OLL 40", "alg": "R' F R U R' U' F' U R"}, {"id": "OLL 41", "alg": "R U R' U R U2 R' F R U R' U' F'"}, {"id": "OLL 42", "alg": "R' U' R U' R' U2 R F R U R' U' F'"}, {"id": "OLL 43", "alg": "R' U' F' U F R"}, {"id": "OLL 44", "alg": "f R U R' U' f'"}, {"id": "OLL 45", "alg": "F R U R' U' F'"}, {"id": "OLL 46", "alg": "R' U' R' F R F' U R"}, {"id": "OLL 47", "alg": "F R' F' R U2 R U' R' U R U2 R'"}, {"id": "OLL 48", "alg": "F R U R' U' R U R' U' F'"}, {"id": "OLL 49", "alg": "r U' r2 U r2 U r2 U' r"}, {"id": "OLL 50", "alg": "r' U r2 U' r2 U' r2 U r'"}, {"id": "OLL 51", "alg": "F U R U' R' U R U' R' F'"}, {"id": "OLL 52", "alg": "R' F' U' F U' R U R' U R"}, {"id": "OLL 53", "alg": "r' U' R U' R' U R U' R' U2 r"}, {"id": "OLL 54", "alg": "r U R' U R U' R' U R U2 r'"}, {"id": "OLL 55", "alg": "R' F U R U' R2 F' R2 U R' U' R"}, {"id": "OLL 56", "alg": "r U r' U R U' R' U R U' R' r U' r'"}, {"id": "OLL 57", "alg": "R U R' U' M' U R U' r'"}];
const PLL_ALGS = [{"id": "Aa", "alg": "x R' U R' D2 R U' R' D2 R2 x'"}, {"id": "Ab", "alg": "x R2 D2 R U R' D2 R U' R x'"}, {"id": "E", "alg": "x' R U' R' D R U R' D' R U R' D R U' R' D' x"}, {"id": "F", "alg": "R' U' F' R U R' U' R' F R2 U' R' U' R U R' U R"}, {"id": "Ga", "alg": "R2 U R' U R' U' R U' R2 D U' R' U R D'"}, {"id": "Gb", "alg": "D R' U' R U D' R2 U R' U R U' R U' R2"}, {"id": "Gc", "alg": "R2 U' R U' R U R' U R2 D' U R U' R' D"}, {"id": "Gd", "alg": "R U R' U' D R2 U' R U' R' U R' U R2 D'"}, {"id": "H", "alg": "M2 U' M2 U2 M2 U' M2"}, {"id": "Ja", "alg": "x R2 F R F' R U2 r' U r U2 x'"}, {"id": "Jb", "alg": "R U R' F' R U R' U' R' F R2 U' R'"}, {"id": "Na", "alg": "R U R' U R U R' F' R U R' U' R' F R2 U' R' U2 R U' R'"}, {"id": "Nb", "alg": "R' U R U' R' F' U' F R U R' F R' F' R U' R"}, {"id": "Ra", "alg": "R U' R' U' R U R D R' U' R D' R' U2 R'"}, {"id": "Rb", "alg": "R' U2 R U2 R' F R U R' U' R' F' R2"}, {"id": "T", "alg": "R U R' U' R' F R2 U' R' U' R U R' F'"}, {"id": "Ua", "alg": "M2 U M U2 M' U M2"}, {"id": "Ub", "alg": "M2 U' M U2 M' U' M2"}, {"id": "V", "alg": "R' U R' U' R D' R' D R' U D' R2 U' R2 D R2"}, {"id": "Y", "alg": "F R U' R' U' R U R' F' R U R' U' R' F R F'"}, {"id": "Z", "alg": "M' U' M2 U' M2 U' M' U2 M2"}];

function algAmount(text) {
  return text === '2' ? 2 : (text === "'" || text === '\u2019' || text === '\u2032') ? -1 : 1;
}
function algNeg(amount) { return amount === 2 ? 2 : -amount; }
function algMove(family, amount) {
  return family + (amount === 1 ? '' : amount === 2 ? '2' : "'");
}
/** Expand wide / x-y-z notation into only our own URFDLB + E/M/S tokens. */
function expandAlgorithmText(text) {
  const out = [];
  for (const tok of text.trim().split(/\s+/)) {
    const m = /^([A-Za-z])(2|['\u2019\u2032])?$/.exec(tok);
    if (!m) throw new Error('Error: cannot parse algorithm token ' + tok);
    const b = m[1], a = algAmount(m[2] || '');
    if ('URFDLBEMS'.includes(b)) {
      out.push(algMove(b, a));
    } else if ('urfdlb'.includes(b)) {
      const up = b.toUpperCase();
      let slice, sliceAmt;
      if (b === 'r') { slice = 'M'; sliceAmt = algNeg(a); }
      else if (b === 'l') { slice = 'M'; sliceAmt = a; }
      else if (b === 'u') { slice = 'E'; sliceAmt = algNeg(a); }
      else if (b === 'd') { slice = 'E'; sliceAmt = a; }
      else if (b === 'f') { slice = 'S'; sliceAmt = a; }
      else { slice = 'S'; sliceAmt = algNeg(a); } // b
      out.push(algMove(up, a), algMove(slice, sliceAmt));
    } else if (b === 'x') {
      out.push(algMove('R', a), algMove('M', algNeg(a)), algMove('L', algNeg(a)));
    } else if (b === 'y') {
      out.push(algMove('U', a), algMove('E', algNeg(a)), algMove('D', algNeg(a)));
    } else if (b === 'z') {
      out.push(algMove('F', a), algMove('S', a), algMove('B', algNeg(a)));
    } else {
      throw new Error('Error: unknown algorithm token ' + tok);
    }
  }
  return out;
}
function expandAlgorithmMoves(text) {
  return simplifyMoves(parseSequence(expandAlgorithmText(text).join(' ')));
}
const OLL_ALG_SEQUENCES = OLL_ALGS.map((c) => expandAlgorithmMoves(c.alg));
const PLL_ALG_SEQUENCES = PLL_ALGS.map((c) => expandAlgorithmMoves(c.alg));
const AUF_SEQUENCES = [parseSequence(''), parseSequence('U'), parseSequence('U2'), parseSequence("U'")];
const OLL_AUF_SEQUENCES = [parseSequence(''), parseSequence('U'), parseSequence('U2'), parseSequence("U'")];

function topLayerOriented(state) {
  return topEdgesOriented(state) && topCornersOriented(state);
}

/** 1-look OLL: try all 57 cases with a U setup; returns moves or null. */
function findStandardOll(state) {
  if (!f2lSolved(state)) return null;
  if (topLayerOriented(state)) return [];
  for (let p = 0; p < 4; p++) {
    const pre = AUF_SEQUENCES[p];
    for (let i = 0; i < OLL_ALG_SEQUENCES.length; i++) {
      const seq = pre.length ? pre.concat(OLL_ALG_SEQUENCES[i]) : OLL_ALG_SEQUENCES[i];
      const next = applySequence(state, seq);
      if (f2lSolved(next) && topLayerOriented(next)) return seq;
    }
  }
  return null;
}

/** 1-look PLL: try all 21 cases with a setup AUF and a final AUF; returns moves or null. */
function findStandardPll(state) {
  if (!topLayerOriented(state)) return null;
  if (isSolvedState(state)) return [];
  // PLL skip: the last layer is already solved up to a U adjustment (AUF).
  for (let k = 0; k < 4; k++) {
    if (isSolvedState(applySequence(state, AUF_SEQUENCES[k]))) return AUF_SEQUENCES[k];
  }
  for (let p = 0; p < 4; p++) {
    const pre = AUF_SEQUENCES[p];
    for (let i = 0; i < PLL_ALG_SEQUENCES.length; i++) {
      const seq0 = pre.length ? pre.concat(PLL_ALG_SEQUENCES[i]) : PLL_ALG_SEQUENCES[i];
      const mid = applySequence(state, seq0);
      for (let k = 0; k < 4; k++) {
        const seq = AUF_SEQUENCES[k].length ? seq0.concat(AUF_SEQUENCES[k]) : seq0;
        if (isSolvedState(applySequence(mid, AUF_SEQUENCES[k]))) return seq;
      }
    }
  }
  return null;
}

function solveStandardOllStage(state, solution) {
  const seq = findStandardOll(state);
  if (seq === null) return null;
  const next = appendMoves(state, seq, solution);
  if (!f2lSolved(next) || !topLayerOriented(next)) throw new Error('Error: standard OLL verification failed');
  compactSolution(solution);
  return next;
}

function solveStandardPllStage(state, solution) {
  const seq = findStandardPll(state);
  if (seq === null) return null;
  const next = appendMoves(state, seq, solution);
  if (!isSolvedState(next)) throw new Error('Error: standard PLL verification failed');
  compactSolution(solution);
  return next;
}

// ---------------------------------------------------------------------------
// D cross: exact BFS over the four D edges only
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
    for (let move = 0; move < 18; move++) {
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
    throw new Error('Error: stage 1 (D cross) state is unreachable');
  }
  const moves = [];
  while (crossDistanceTable[code] > 0) {
    let found = false;
    for (let move = 0; move < 18; move++) {
      const next = crossApplyMove(code, move);
      if (crossDistanceTable[next] === crossDistanceTable[code] - 1) {
        moves.push(move);
        code = next;
        found = true;
        break;
      }
    }
    if (!found) {
      throw new Error('Error: stage 1 (D cross) distance descent failed');
    }
  }
  return moves;
}

// ---------------------------------------------------------------------------
// Action construction and transition tables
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

// ---------------------------------------------------------------------------
// F2L: pair-aware macro search
//
// A "pair action" is one of the standard three/four move triggers
//     X U^k X'    (X a quarter face turn)
// which preserves the cross and, when it does not target them, the other
// solved F2L slots.  Every action is checked on the solved cube before use.
// The pair state (corner position/orientation + edge position/orientation)
// has only 576 values, so a shortest-path search through these triggers is
// tiny while keeping the corner and edge together as a pair.
// ---------------------------------------------------------------------------

const F2L_SLOTS = [
  { name: 'FR', corner: 4, edge: 8, cornerPos: 4, edgePos: 8 },
  { name: 'FL', corner: 5, edge: 9, cornerPos: 5, edgePos: 9 },
  { name: 'BL', corner: 6, edge: 10, cornerPos: 6, edgePos: 10 },
  { name: 'BR', corner: 7, edge: 11, cornerPos: 7, edgePos: 11 }
];

const F2L_QUARTERS = ['R', "R'", 'F', "F'", 'L', "L'", 'B', "B'"];

function inverseQuarterText(text) {
  return text.endsWith("'") ? text[0] : text + "'";
}

const F2L_BASE_ACTIONS = [];
{
  const seen = new Set();
  for (const quarter of F2L_QUARTERS) {
    for (const uMove of ['U', 'U2', "U'"]) {
      const text = `${quarter} ${uMove} ${inverseQuarterText(quarter)}`;
      const action = makeAction('F2L', parseSequence(text));
      if (!crossSolved(action.effect)) continue;
      addUniqueAction(F2L_BASE_ACTIONS, seen, action);
    }
  }
  for (const action of U_ACTIONS) {
    addUniqueAction(F2L_BASE_ACTIONS, seen, action);
  }
}

// A second, richer action pool used only if the short trigger pool cannot
// reach a pair state.  These are standard FR-slot F2L algorithms relabelled
// for the other three slots by the four y rotations.  Every candidate is
// checked on the solved cube first, so a mistyped algorithm is simply
// discarded instead of breaking correctness.
const Y_FACE_MAPS = [
  { U: 'U', D: 'D', R: 'R', F: 'F', L: 'L', B: 'B' },
  { U: 'U', D: 'D', R: 'F', F: 'L', L: 'B', B: 'R' },
  { U: 'U', D: 'D', R: 'L', F: 'B', L: 'R', B: 'F' },
  { U: 'U', D: 'D', R: 'B', F: 'R', L: 'F', B: 'L' }
];

function relabelSequence(text, faceMap) {
  return text
    .trim()
    .split(/\s+/)
    .map((token) => faceMap[token[0]] + token.slice(1))
    .join(' ');
}

const F2L_EXTRA_TEXTS = [
  "R U R'",
  "R U' R'",
  "R U2 R'",
  "F' U F",
  "F' U' F",
  "F' U2 F",
  "U R U' R'",
  "U' R U R'",
  "R U R' U' R U R'",
  "R U' R' U R U' R'",
  "R U2 R' U' R U R'",
  "R U' R' U F' U' F",
  "R U R' U' F' U F",
  "F' U F U' R U R'",
  "F' U' F U R U' R'",
  "R U R' U' R U' R' U R U' R'",
  "R U' R' U R U R' U' R U' R'",
  "R U2 R' U R U' R' U R U' R'",
  "R U' R' U2 R U R'",
  "R U R' U2 R U' R'",
  "R U' R' U R U R'",
  "R U R' U R U' R'",
  "R U' R' U' R U R'",
  "R U R' U' R U2 R'",
  "F' U F U F' U' F",
  "F' U' F U' F' U F",
  "R U R' U' R U R' U' R U R'",
  "R U' R' U R U' R' U R U' R'"
];

const F2L_EXTRA_ACTIONS = [];
{
  const seen = new Set();
  for (const baseText of F2L_EXTRA_TEXTS) {
    for (const faceMap of Y_FACE_MAPS) {
      const text = relabelSequence(baseText, faceMap);
      const action = makeAction('F2L+', parseSequence(text));
      if (!crossSolved(action.effect)) continue;
      addUniqueAction(F2L_EXTRA_ACTIONS, seen, action);
      const inverse = makeAction('F2L+', invertSequence(action.sequence));
      if (crossSolved(inverse.effect)) {
        addUniqueAction(F2L_EXTRA_ACTIONS, seen, inverse);
      }
    }
  }
}

// Final F2L safety net: conjugates s U^k s^-1 for every two-move setup s.
// They are generated, not typed in, and are kept only if they preserve the
// cross.  This is broad enough to cover pair states that the two shorter
// pools happen to miss.
const F2L_CONJUGATE_ACTIONS = [];
{
  const seen = new Set();
  const uMoves = [parseSequence('U'), parseSequence('U2'), parseSequence("U'")];
  for (let first = 0; first < 18; first++) {
    for (let second = 0; second < 18; second++) {
      const setup = [first, second];
      const setupInverse = invertSequence(setup);
      for (const uMove of uMoves) {
        const sequence = [...setup, ...uMove, ...setupInverse];
        const action = makeAction('F2L~', sequence);
        if (!crossSolved(action.effect)) continue;
        addUniqueAction(F2L_CONJUGATE_ACTIONS, seen, action);
      }
    }
  }
}

function f2lSlotSolved(state, slotIndex) {
  const slot = F2L_SLOTS[slotIndex];
  return (
    state.cp[slot.cornerPos] === slot.corner &&
    state.co[slot.cornerPos] === 0 &&
    state.ep[slot.edgePos] === slot.edge &&
    state.eo[slot.edgePos] === 0
  );
}

function actionPreservesSolved(state, solvedSlots) {
  if (!crossSolved(state)) return false;
  for (const slotIndex of solvedSlots) {
    if (!f2lSlotSolved(state, slotIndex)) return false;
  }
  return true;
}

function f2lActionsForSlot(solvedSlots, pool) {
  const actions = [];
  for (const action of pool) {
    if (!actionPreservesSolved(action.effect, solvedSlots)) continue;
    actions.push(action);
  }
  return actions;
}

function f2lPairCode(state, slot) {
  let cornerPos = -1;
  let edgePos = -1;
  for (let pos = 0; pos < 8; pos++) {
    if (state.cp[pos] === slot.corner) {
      cornerPos = pos;
      break;
    }
  }
  for (let pos = 0; pos < 12; pos++) {
    if (state.ep[pos] === slot.edge) {
      edgePos = pos;
      break;
    }
  }
  if (cornerPos < 0 || edgePos < 0) return -1;
  return (
    (cornerPos * 3 + state.co[cornerPos]) * 24 +
    (edgePos * 2 + state.eo[edgePos])
  );
}

function f2lActionPath(state, slotIndex, actions) {
  if (actions.length === 0) return null;
  const slot = F2L_SLOTS[slotIndex];
  const start = f2lPairCode(state, slot);
  if (start < 0) return null;
  const goal = (slot.cornerPos * 3) * 24 + (slot.edgePos * 2);
  if (start === goal) return [];

  const stateCount = 576;
  const inf = 0x3f3f3f3f;
  const distance = new Int32Array(stateCount);
  distance.fill(inf);
  const previous = new Int16Array(stateCount);
  previous.fill(-1);
  const previousAction = new Int16Array(stateCount);
  previousAction.fill(-1);
  const done = new Uint8Array(stateCount);

  distance[start] = 0;

  for (let iteration = 0; iteration < stateCount; iteration++) {
    let current = -1;
    let best = inf;
    for (let code = 0; code < stateCount; code++) {
      if (!done[code] && distance[code] < best) {
        best = distance[code];
        current = code;
      }
    }
    if (current < 0) break;
    if (current === goal) break;
    done[current] = 1;

    const cornerCode = (current / 24) | 0;
    const edgeCode = current % 24;

    for (let actionIndex = 0; actionIndex < actions.length; actionIndex++) {
      const action = actions[actionIndex];
      const nextCorner = action.cornerTransition[cornerCode];
      const nextEdge = action.edgeTransition[edgeCode];
      const next = nextCorner * 24 + nextEdge;
      const nextDistance = best + action.sequence.length;
      if (nextDistance < distance[next]) {
        distance[next] = nextDistance;
        previous[next] = current;
        previousAction[next] = actionIndex;
      }
    }
  }

  if (distance[goal] === inf) return null;

  const path = [];
  let cursor = goal;
  while (cursor !== start) {
    const actionIndex = previousAction[cursor];
    if (actionIndex < 0) return null;
    path.push(actions[actionIndex]);
    cursor = previous[cursor];
    if (path.length > 64) return null;
  }
  path.reverse();
  return path;
}

function attemptF2L(startState, order, pool) {
  let state = cloneState(startState);
  const moves = [];
  const solved = [];

  for (const slotIndex of order) {
    const actions = f2lActionsForSlot(solved, pool);
    const path = f2lActionPath(state, slotIndex, actions);
    if (path === null) return null;

    for (const action of path) {
      for (const move of action.sequence) {
        moves.push(move);
        state = applyMove(state, move);
      }
    }

    if (!crossSolved(state)) return null;
    for (const solvedSlot of solved) {
      if (!f2lSlotSolved(state, solvedSlot)) return null;
    }
    if (!f2lSlotSolved(state, slotIndex)) return null;
    solved.push(slotIndex);
  }

  return { state, moves };
}

const F2L_ORDERS = [
  [0, 1, 2, 3],
  [1, 0, 3, 2],
  [2, 3, 0, 1],
  [3, 2, 1, 0],
  [0, 2, 1, 3],
  [3, 1, 2, 0]
];

function compactSolution(solution) {
  const compacted = simplifyMoves(solution);
  solution.length = 0;
  for (const move of compacted) solution.push(move);
  if (solution.length > 200) {
    throw new Error('Error: solution exceeded the 200-move limit');
  }
}

// ---------------------------------------------------------------------------
// Last-layer action pool
// ---------------------------------------------------------------------------

// 3a: top edge orientation.  Both algorithms preserve the F2L block.
const EO_MACROS = [];
{
  const seen = new Set();
  const algorithms = [
    "F R U R' U' F'",
    "F U R U' R' F'",
    "R U2 R2 F R F' U2 R' F R F'"   // dot OLL, keeps the 2-look usable
  ];
  for (const text of algorithms) {
    const action = makeAction('EO', parseSequence(text));
    if (!f2lSolved(action.effect)) continue;
    addUniqueAction(EO_MACROS, seen, action);
    const inverse = makeAction('EO', invertSequence(action.sequence));
    if (f2lSolved(inverse.effect)) {
      addUniqueAction(EO_MACROS, seen, inverse);
    }
  }
}
const EO_ACTIONS = [...U_ACTIONS, ...EO_MACROS];

// 3b: top corner orientation.  The seven OCLL cases plus Sune/Anti-Sune.
const CO_MACROS = [];
{
  const seen = new Set();
  const algorithms = [
    "R U R' U R U2 R'",                 // Sune
    "R U2 R' U' R U' R'",               // Anti-Sune
    "R U R' U R U' R' U R U2 R'",       // H
    "R U2 R2 U' R2 U' R2 U2 R",         // Pi
    "R U R' U' R' F R F'",              // T
    "R2 D R' U2 R D' R' U2 R'",         // U
    "R2 D' R U2 R' D R U2 R",           // L
    "L' U' L U' L' U2 L",               // left Sune
    "L' U2 L U L' U L"                  // left Anti-Sune
  ];
  for (const text of algorithms) {
    const action = makeAction('CO', parseSequence(text));
    if (!f2lSolved(action.effect)) continue;
    if (!topEdgesOriented(action.effect)) continue;
    addUniqueAction(CO_MACROS, seen, action);
    const inverse = makeAction('CO', invertSequence(action.sequence));
    if (f2lSolved(inverse.effect) && topEdgesOriented(inverse.effect)) {
      addUniqueAction(CO_MACROS, seen, inverse);
    }
  }
}
const CO_ACTIONS = [...U_ACTIONS, ...CO_MACROS];

// 4a: top corner permutation.  A-perm handles adjacent corner cycles;
// T-perm and Y-perm give short diagonal-corner handling.
const CP_MACROS = [];
{
  const seen = new Set();
  const algorithms = [
    "R' F R' B2 R F' R' B2 R2",                   // A-perm
    "R U R' U' R' F R2 U' R' U' R U R' F'",       // T-perm
    "F R U' R' U' R U R' F' R U R' U' R' F R F'"  // Y-perm
  ];
  for (const text of algorithms) {
    const action = makeAction('CP', parseSequence(text));
    if (!f2lSolved(action.effect)) continue;
    if (!topCornersOriented(action.effect)) continue;
    if (!topEdgesOriented(action.effect)) continue;
    addUniqueAction(CP_MACROS, seen, action);
    const inverse = makeAction('CP', invertSequence(action.sequence));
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

// 4b: top edge permutation.  These actions are pure edge permutations.
function isPureEdgePermutation(state) {
  if (!f2lSolved(state)) return false;
  if (!topCornersSolved(state)) return false;
  if (!topEdgesOriented(state)) return false;
  for (let pos = 0; pos <= 3; pos++) {
    if (state.ep[pos] < 0 || state.ep[pos] > 3) return false;
  }
  return true;
}

const PURE_EDGE_BASES = [];
{
  const seen = new Set();
  const algorithms = [
    "R U' R U R U R U' R' U' R2",                 // Ua-perm
    "R2 U R U R' U' R' U' R' U R'",               // Ub-perm
    "R2 U2 R U2 R2 U2 R2 U2 R U2 R2",             // H-perm
    "R U R' U R U R' U' R' U' R U' R' U2 R U' R'",// Z-perm candidate
    "R' U' R U' R U R U' R' U R U R2 U' R' U2"    // Z-perm candidate
  ];
  for (const text of algorithms) {
    const action = makeAction('EP', parseSequence(text));
    if (!isPureEdgePermutation(action.effect)) continue;
    addUniqueAction(PURE_EDGE_BASES, seen, action);
    const inverse = makeAction('EP', invertSequence(action.sequence));
    if (isPureEdgePermutation(inverse.effect)) {
      addUniqueAction(PURE_EDGE_BASES, seen, inverse);
    }
  }
}

const PURE_EDGE_ACTIONS = [];
{
  const seen = new Set();
  const powers = [
    { pre: [], post: [] },
    { pre: parseSequence('U'), post: parseSequence("U'") },
    { pre: parseSequence('U2'), post: parseSequence('U2') },
    { pre: parseSequence("U'"), post: parseSequence('U') }
  ];
  for (const base of PURE_EDGE_BASES) {
    for (const power of powers) {
      const sequence = [...power.pre, ...base.sequence, ...power.post];
      const action = makeAction('EP2', sequence);
      if (!isPureEdgePermutation(action.effect)) continue;
      addUniqueAction(PURE_EDGE_ACTIONS, seen, action);
      const inverse = makeAction('EP2', invertSequence(sequence));
      if (isPureEdgePermutation(inverse.effect)) {
        addUniqueAction(PURE_EDGE_ACTIONS, seen, inverse);
      }
    }
  }
}

const PLL_FALLBACK_ACTIONS = [];
{
  const seen = new Set();
  for (const action of U_ACTIONS) addUniqueAction(PLL_FALLBACK_ACTIONS, seen, action);
  for (const action of CP_MACROS) addUniqueAction(PLL_FALLBACK_ACTIONS, seen, action);
  for (const action of PURE_EDGE_BASES) {
    addUniqueAction(PLL_FALLBACK_ACTIONS, seen, action);
  }
  for (const action of PURE_EDGE_ACTIONS) {
    addUniqueAction(PLL_FALLBACK_ACTIONS, seen, action);
  }
}

// ---------------------------------------------------------------------------
// Last-layer BFS helpers
// ---------------------------------------------------------------------------

function topEdgeStateFromCube(state) {
  const positions = [0, 0, 0, 0];
  const orientations = [0, 0, 0, 0];
  for (let pos = 0; pos < 12; pos++) {
    const cubie = state.ep[pos];
    if (cubie >= 0 && cubie <= 3) {
      positions[cubie] = pos;
      orientations[cubie] = state.eo[pos];
    }
  }
  for (let i = 0; i < 4; i++) {
    if (positions[i] > 3) return null;
  }
  return { positions, orientations };
}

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

function encodeTopEdgeOrientation(positions, orientations) {
  return (
    positions[0] |
    (positions[1] << 2) |
    (positions[2] << 4) |
    (positions[3] << 6) |
    (orientations[0] << 8) |
    (orientations[1] << 9) |
    (orientations[2] << 10) |
    (orientations[3] << 11)
  );
}

function topEdgeOrientationPath(state) {
  if (EO_ACTIONS.length === 0) return null;
  const tracked = topEdgeStateFromCube(state);
  if (tracked === null) return null;
  if (tracked.orientations.every((value) => value === 0)) return [];
  const start = encodeTopEdgeOrientation(tracked.positions, tracked.orientations);

  const maxStates = 4096;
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
    currentOri[0] = (code >> 8) & 1;
    currentOri[1] = (code >> 9) & 1;
    currentOri[2] = (code >> 10) & 1;
    currentOri[3] = (code >> 11) & 1;

    for (let actionIndex = 0; actionIndex < EO_ACTIONS.length; actionIndex++) {
      const transition = EO_ACTIONS[actionIndex].edgeTransition;
      let valid = true;
      for (let i = 0; i < 4; i++) {
        const packed = transition[currentPositions[i] * 2 + currentOri[i]];
        const nextPos = packed >> 1;
        if (nextPos > 3) {
          valid = false;
          break;
        }
        nextPositions[i] = nextPos;
        nextOri[i] = packed & 1;
      }
      if (!valid) continue;
      const next = encodeTopEdgeOrientation(nextPositions, nextOri);
      if (visited[next]) continue;
      visited[next] = 1;
      queueCode[tail] = next;
      queueParent[tail] = head;
      queueAction[tail] = actionIndex;
      if (nextOri.every((value) => value === 0)) {
        const actions = [];
        let cursor = tail;
        while (cursor !== 0) {
          actions.push(EO_ACTIONS[queueAction[cursor]]);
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
        const packed = transition[currentPositions[i] * 3 + currentOri[i]];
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

function encodeEdgePermutation(positions) {
  return (
    positions[0] |
    (positions[1] << 2) |
    (positions[2] << 4) |
    (positions[3] << 6)
  );
}

function topEdgePermutationPath(state, actions) {
  if (actions.length === 0) return null;
  const tracked = topEdgeStateFromCube(state);
  if (tracked === null) return null;
  if (!tracked.orientations.every((value) => value === 0)) return null;
  const start = encodeEdgePermutation(tracked.positions);
  const goal = encodeEdgePermutation([0, 1, 2, 3]);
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

  const currentPositions = [0, 0, 0, 0];
  const nextPositions = [0, 0, 0, 0];

  while (head < tail) {
    const code = queueCode[head];
    currentPositions[0] = code & 3;
    currentPositions[1] = (code >> 2) & 3;
    currentPositions[2] = (code >> 4) & 3;
    currentPositions[3] = (code >> 6) & 3;

    for (let actionIndex = 0; actionIndex < actions.length; actionIndex++) {
      const transition = actions[actionIndex].edgeTransition;
      let valid = true;
      for (let i = 0; i < 4; i++) {
        const packed = transition[currentPositions[i] * 2];
        const nextPos = packed >> 1;
        if (nextPos > 3 || (packed & 1) !== 0) {
          valid = false;
          break;
        }
        nextPositions[i] = nextPos;
      }
      if (!valid) continue;
      const next = encodeEdgePermutation(nextPositions);
      if (visited[next]) continue;
      visited[next] = 1;
      queueCode[tail] = next;
      queueParent[tail] = head;
      queueAction[tail] = actionIndex;
      if (next === goal) {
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

function encodeFullLLPermutation(cornerPositions, edgePositions) {
  return (
    encodeEdgePermutation(cornerPositions) |
    (encodeEdgePermutation(edgePositions) << 8)
  );
}

function fullLLPermutationPath(state, actions) {
  if (actions.length === 0) return null;
  const corners = topCornerStateFromCube(state);
  const edges = topEdgeStateFromCube(state);
  if (corners === null || edges === null) return null;
  if (!corners.orientations.every((value) => value === 0)) return null;
  if (!edges.orientations.every((value) => value === 0)) return null;
  const start = encodeFullLLPermutation(corners.positions, edges.positions);
  const goal = encodeFullLLPermutation([0, 1, 2, 3], [0, 1, 2, 3]);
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

  const currentCorners = [0, 0, 0, 0];
  const currentEdges = [0, 0, 0, 0];
  const nextCorners = [0, 0, 0, 0];
  const nextEdges = [0, 0, 0, 0];

  while (head < tail) {
    const code = queueCode[head];
    const cornerCode = code & 255;
    const edgeCode = (code >> 8) & 255;
    currentCorners[0] = cornerCode & 3;
    currentCorners[1] = (cornerCode >> 2) & 3;
    currentCorners[2] = (cornerCode >> 4) & 3;
    currentCorners[3] = (cornerCode >> 6) & 3;
    currentEdges[0] = edgeCode & 3;
    currentEdges[1] = (edgeCode >> 2) & 3;
    currentEdges[2] = (edgeCode >> 4) & 3;
    currentEdges[3] = (edgeCode >> 6) & 3;

    for (let actionIndex = 0; actionIndex < actions.length; actionIndex++) {
      const action = actions[actionIndex];
      let valid = true;
      for (let i = 0; i < 4; i++) {
        const packedCorner = action.cornerTransition[currentCorners[i] * 3];
        const nextCornerPos = (packedCorner / 3) | 0;
        if (nextCornerPos > 3) {
          valid = false;
          break;
        }
        nextCorners[i] = nextCornerPos;

        const packedEdge = action.edgeTransition[currentEdges[i] * 2];
        const nextEdgePos = packedEdge >> 1;
        if (nextEdgePos > 3 || (packedEdge & 1) !== 0) {
          valid = false;
          break;
        }
        nextEdges[i] = nextEdgePos;
      }
      if (!valid) continue;
      const next = encodeFullLLPermutation(nextCorners, nextEdges);
      if (visited[next]) continue;
      visited[next] = 1;
      queueCode[tail] = next;
      queueParent[tail] = head;
      queueAction[tail] = actionIndex;
      if (next === goal) {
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

function solveCrossStage(state, solution) {
  const moves = crossSolutionMoves(state);
  const next = appendMoves(state, moves, solution);
  if (!crossSolved(next)) {
    throw new Error('Error: stage 1 (D cross) verification failed');
  }
  compactSolution(solution);
  return next;
}

function solveF2LStage(state, solution) {
  let best = null;
  for (const order of F2L_ORDERS) {
    const attempt = attemptF2L(state, order, F2L_BASE_ACTIONS);
    if (attempt === null) continue;
    if (best === null || attempt.moves.length < best.moves.length) {
      best = attempt;
    }
  }
  // If the fast trigger pool needed a lot of moves, the richer standard
  // algorithm pool can sometimes shorten the same F2L solve considerably.
  if (best === null || best.moves.length > 40) {
    for (const order of F2L_ORDERS) {
      const attempt = attemptF2L(state, order, F2L_EXTRA_ACTIONS);
      if (attempt === null) continue;
      if (best === null || attempt.moves.length < best.moves.length) {
        best = attempt;
      }
    }
  }
  if (best === null) {
    for (const order of F2L_ORDERS) {
      const attempt = attemptF2L(state, order, F2L_CONJUGATE_ACTIONS);
      if (attempt === null) continue;
      if (best === null || attempt.moves.length < best.moves.length) {
        best = attempt;
      }
    }
  }
  if (best === null) {
    throw new Error('Error: stage 2 (F2L) search failed');
  }
  const next = appendMoves(state, best.moves, solution);
  if (!f2lSolved(next)) {
    throw new Error('Error: stage 2 (F2L) verification failed');
  }
  compactSolution(solution);
  return next;
}

function solveEOStage(state, solution) {
  const path = topEdgeOrientationPath(state);
  if (path === null) {
    throw new Error('Error: stage 3a (OLL edge orientation) search failed');
  }
  const next = appendActions(state, path, solution);
  if (!f2lSolved(next) || !topEdgesOriented(next)) {
    throw new Error('Error: stage 3a (OLL edge orientation) verification failed');
  }
  compactSolution(solution);
  return next;
}

function solveCOStage(state, solution) {
  const path = topCornerPath(state, CO_ACTIONS, 'orient');
  if (path === null) {
    throw new Error('Error: stage 3b (OLL corner orientation) search failed');
  }
  const next = appendActions(state, path, solution);
  if (!f2lSolved(next) || !topEdgesOriented(next) || !topCornersOriented(next)) {
    throw new Error('Error: stage 3b (OLL corner orientation) verification failed');
  }
  compactSolution(solution);
  return next;
}

function solveCPStage(state, solution) {
  const path = topCornerPath(state, CP_ACTIONS, 'solved');
  if (path === null) {
    throw new Error('Error: stage 4a (PLL corner permutation) search failed');
  }
  const next = appendActions(state, path, solution);
  if (!f2lSolved(next) || !topEdgesOriented(next) || !topCornersSolved(next)) {
    throw new Error('Error: stage 4a (PLL corner permutation) verification failed');
  }
  compactSolution(solution);
  return next;
}

function solveEPStage(state, solution) {
  let next = state;
  const path = topEdgePermutationPath(next, PURE_EDGE_ACTIONS);
  if (path !== null) {
    next = appendActions(next, path, solution);
  }
  if (!isSolvedState(next)) {
    const fallback = fullLLPermutationPath(next, PLL_FALLBACK_ACTIONS);
    if (fallback === null) {
      throw new Error('Error: stage 4b (PLL edge permutation) search failed');
    }
    next = appendActions(next, fallback, solution);
  }
  if (!isSolvedState(next)) {
    throw new Error('Error: stage 4b (PLL edge permutation) verification failed');
  }
  compactSolution(solution);
  return next;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function solveCFOP(facelets) {
  try {
    const initialState = parseFacelets(facelets);
    if (isSolvedState(initialState)) return '';

    let state = initialState;
    const rawMoves = [];

    state = solveCrossStage(state, rawMoves);
    state = solveF2LStage(state, rawMoves);

    // Standard CFOP last layer: 1-look OLL (57) then 1-look PLL (21).
    // The old two-look path is only a fallback if no standard case matches.
    let nextOll = solveStandardOllStage(state, rawMoves);
    let ollStandard = nextOll !== null;
    if (nextOll === null) {
      state = solveEOStage(state, rawMoves);
      state = solveCOStage(state, rawMoves);
    } else {
      state = nextOll;
    }
    let nextPll = solveStandardPllStage(state, rawMoves);
    let pllStandard = nextPll !== null;
    if (nextPll === null) {
      state = solveCPStage(state, rawMoves);
      state = solveEPStage(state, rawMoves);
    } else {
      state = nextPll;
    }
    if (typeof console !== 'undefined') console.log('[cfop] last layer standard: OLL=' + ollStandard + ' PLL=' + pllStandard);

    const moves = simplifyMoves(rawMoves);
    if (moves.length > 200) {
      return `Error: solution has ${moves.length} moves, exceeding the 200-move limit`;
    }
    const replayed = applySequence(initialState, moves);
    if (!isSolvedState(replayed)) {
      return 'Error: final replay verification failed';
    }
    return moves.map((move) => MOVE_NAMES[move]).join(' ');
  } catch (error) {
    let message = error && error.message ? String(error.message) : String(error);
    if (!message.startsWith('Error')) message = 'Error: ' + message;
    return message;
  }
}
