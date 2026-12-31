// Layer-by-layer (LBL / beginner method) solver for a 3x3x3 Rubik's cube.
//
// Facelet order and orientation are the same as Kociemba's:
//   U(0..8) R(9..17) F(18..26) D(27..35) L(36..44) B(45..53)
// Each face is row-major as seen from outside the cube.
//
// The implementation is self contained: it builds a cubie model, the 18 face
// turn tables and all search transitions from 3D sticker geometry.  The seven
// solving stages are:
//   1. D cross
//   2. D corners
//   3. middle layer edges
//   4. top edge orientation
//   5. top corner orientation
//   6. top corner permutation
//   7. top edge permutation
//
// Every stage is found by a small complete BFS in the state relevant to that
// stage.  The BFS graphs are finite, so a failed search terminates; there is
// no unbounded loop.  Each finished stage is checked independently on the full
// cubie state before the next stage starts.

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
  if (inverseTurns === 0) {
    throw new Error('Error: internal inverse of a four-quarter turn');
  }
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
      const suffix = token.slice(1);
      return faceMap[face] + suffix;
    })
    .join(' ');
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
// Action construction and stage action tables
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

function isPureEdgePermutation(state) {
  if (!f2lSolved(state)) return false;
  if (!topCornersSolved(state)) return false;
  if (!topEdgesOriented(state)) return false;
  let moved = 0;
  for (let pos = 0; pos <= 3; pos++) {
    const cubie = state.ep[pos];
    if (cubie < 0 || cubie > 3) return false;
    if (cubie !== pos) moved++;
  }
  return moved === 3;
}

const U_ACTIONS = [
  makeAction('U', parseSequence('U')),
  makeAction('U2', parseSequence('U2')),
  makeAction("U'", parseSequence("U'"))
];

// -- Bottom-corner triggers -------------------------------------------------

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

// -- Middle-layer insertion macros ------------------------------------------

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
    "U R U' R' U' F' U F",       // right-hand insertion, front-right family
    "U' L' U L U F U' F'"        // left-hand insertion, front-left family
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

// -- Last-layer macro pool --------------------------------------------------

const EO_MACROS = [];
{
  const seen = new Set();
  const algorithms = [
    "F R U R' U' F'",
    "F U R U' R' F'"
  ];
  for (const text of algorithms) {
    const action = makeAction('EO', parseSequence(text));
    if (!f2lSolved(action.effect)) continue;
    addUniqueAction(EO_MACROS, seen, action);
    const inverse = makeAction("EO'", invertSequence(action.sequence));
    if (f2lSolved(inverse.effect)) addUniqueAction(EO_MACROS, seen, inverse);
  }
}
const EO_ACTIONS = [...U_ACTIONS, ...EO_MACROS];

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
    if (
      f2lSolved(inverse.effect) &&
      topEdgesOriented(inverse.effect)
    ) {
      addUniqueAction(CO_MACROS, seen, inverse);
    }
  }
}
const CO_ACTIONS = [...U_ACTIONS, ...CO_MACROS];

const CP_MACROS = [];
{
  const seen = new Set();
  const algorithms = [
    "R' F R' B2 R F' R' B2 R2",      // A-perm
    "R U R' U' R' F R2 U' R' U' R U R' F'" // T-perm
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

const PURE_EDGE_BASES = [];
{
  const seen = new Set();
  const algorithms = [
    "R U' R U R U R U' R' U' R2",    // Ua-perm
    "R2 U R U R' U' R' U' R' U R'"   // Ub-perm
  ];
  for (const text of algorithms) {
    const action = makeAction('EP', parseSequence(text));
    if (!isPureEdgePermutation(action.effect)) continue;
    addUniqueAction(PURE_EDGE_BASES, seen, action);
    const inverse = makeAction("EP'", invertSequence(action.sequence));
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
      const sequence = [
        ...power.pre,
        ...base.sequence,
        ...power.post
      ];
      const action = makeAction('EP2', sequence);
      if (!isPureEdgePermutation(action.effect)) continue;
      addUniqueAction(PURE_EDGE_ACTIONS, seen, action);
      const inverse = makeAction("EP2'", invertSequence(sequence));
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
// BFS in bottom-corner state (tracked D corner cubies 4..7)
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
// BFS in middle-edge state (tracked cubies 8..11)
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
  const tracked = topEdgeStateFromCube(state, true);
  if (tracked === null) return null;
  const start = encodeTopEdgeOrientation(tracked.positions, tracked.orientations);
  if (tracked.orientations.every((value) => value === 0)) return [];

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
  const tracked = topEdgeStateFromCube(state, false);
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
  const edges = topEdgeStateFromCube(state, false);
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
        const packedCorner =
          action.cornerTransition[currentCorners[i] * 3];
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
  return next;
}

function solveBottomCornersStage(state, solution) {
  const path = bottomCornerActionPath(state);
  if (path === null) {
    throw new Error('Error: stage 2 (D corners) search failed');
  }
  const next = appendActions(state, path, solution);
  if (!crossSolved(next) || !bottomCornersSolved(next)) {
    throw new Error('Error: stage 2 (D corners) verification failed');
  }
  return next;
}

function solveMiddleStage(state, solution) {
  const path = middleEdgeActionPath(state);
  if (path === null) {
    throw new Error('Error: stage 3 (middle edges) search failed');
  }
  const next = appendActions(state, path, solution);
  if (!f2lSolved(next)) {
    throw new Error('Error: stage 3 (middle edges) verification failed');
  }
  return next;
}

function solveTopEdgeOrientationStage(state, solution) {
  const path = topEdgeOrientationPath(state);
  if (path === null) {
    throw new Error('Error: stage 4 (top edge orientation) search failed');
  }
  const next = appendActions(state, path, solution);
  if (!f2lSolved(next) || !topEdgesOriented(next)) {
    throw new Error('Error: stage 4 (top edge orientation) verification failed');
  }
  return next;
}

function solveTopCornerOrientationStage(state, solution) {
  const path = topCornerPath(state, CO_ACTIONS, 'orient');
  if (path === null) {
    throw new Error('Error: stage 5 (top corner orientation) search failed');
  }
  const next = appendActions(state, path, solution);
  if (
    !f2lSolved(next) ||
    !topEdgesOriented(next) ||
    !topCornersOriented(next)
  ) {
    throw new Error('Error: stage 5 (top corner orientation) verification failed');
  }
  return next;
}

function solveTopCornerPermutationStage(state, solution) {
  const path = topCornerPath(state, CP_ACTIONS, 'solved');
  if (path === null) {
    throw new Error('Error: stage 6 (top corner permutation) search failed');
  }
  const next = appendActions(state, path, solution);
  if (
    !f2lSolved(next) ||
    !topEdgesOriented(next) ||
    !topCornersSolved(next)
  ) {
    throw new Error('Error: stage 6 (top corner permutation) verification failed');
  }
  return next;
}

function solveTopEdgePermutationStage(state, solution) {
  let next = state;
  let path = null;
  if (PURE_EDGE_ACTIONS.length > 0) {
    path = topEdgePermutationPath(next, PURE_EDGE_ACTIONS);
  }
  if (path !== null) {
    next = appendActions(next, path, solution);
  }
  if (!isSolvedState(next)) {
    const fallback = fullLLPermutationPath(next, PLL_FALLBACK_ACTIONS);
    if (fallback === null) {
      throw new Error('Error: stage 7 (top edge permutation) search failed');
    }
    next = appendActions(next, fallback, solution);
  }
  if (!isSolvedState(next)) {
    throw new Error('Error: stage 7 (top edge permutation) verification failed');
  }
  return next;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function solveLBL(facelets) {
  try {
    const initialState = parseFacelets(facelets);
    if (isSolvedState(initialState)) return '';

    let state = initialState;
    const rawMoves = [];

    state = solveCrossStage(state, rawMoves);
    state = solveBottomCornersStage(state, rawMoves);
    state = solveMiddleStage(state, rawMoves);
    state = solveTopEdgeOrientationStage(state, rawMoves);
    state = solveTopCornerOrientationStage(state, rawMoves);
    state = solveTopCornerPermutationStage(state, rawMoves);
    state = solveTopEdgePermutationStage(state, rawMoves);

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
