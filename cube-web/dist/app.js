import * as THREE from './vendor/three.module.js';
import { RoundedBoxGeometry } from './vendor/RoundedBoxGeometry.js';
import { RoomEnvironment } from './vendor/RoomEnvironment.js';

/* ---------------- 全局错误提示（手机上不显示控制台，直接显示在页面顶部） ---------------- */
function showFatal(msg) {
  try {
    let el = document.getElementById('fatal-bar');
    if (!el) {
      el = document.createElement('div');
      el.id = 'fatal-bar';
      el.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:99999;background:#b3261e;color:#fff;' +
        'font:12px/1.5 monospace;padding:8px 10px;max-height:40vh;overflow:auto;white-space:pre-wrap;';
      document.body.appendChild(el);
    }
    el.textContent = '页面脚本错误：\n' + msg;
  } catch (e) { /* ignore */ }
}
addEventListener('error', e => {
  showFatal((e.message || 'error') + '\n' + (e.filename || '').split('/').pop() + ':' + (e.lineno || ''));
});
addEventListener('unhandledrejection', e => {
  const r = e.reason;
  showFatal('Promise 未处理：\n' + ((r && (r.message || r)) || 'unknown'));
});


/* ---------------- 基础常量 ---------------- */
// 基准色：接近 GAN / 奇艺速拧塑料色（饱和度和对比都比纯色柔和）
const BASE_COL = {
  U: 0xf3f4f6, D: 0xffd400, F: 0x2f6fd0,
  B: 0x1fa35a, R: 0xff7a1a, L: 0xd92f2f, inner: 0x0b0b12,
};
const COL = Object.assign({}, BASE_COL);   // 实际使用的颜色（随调节实时重算）
let satAdj = 1.0, lightAdj = 1.0;

/** 按饱和/明度系数调整一个颜色 */
function tuneColor(hex, sat, light) {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, Math.max(0, Math.min(1, hsl.s * sat)), Math.max(0, Math.min(1, hsl.l * light)));
  return c.getHex();
}

/** 重算 COL，并刷新 3D 模型贴纸 + 填色界面（两边共用同一份颜色） */
function applyColorTuning() {
  for (const k of Object.keys(BASE_COL)) {
    COL[k] = tuneColor(BASE_COL[k], satAdj, lightAdj * (themePer[k] || 1));
  }
  cubies.forEach(c => {
    if (mirrorMode || !c.body || !Array.isArray(c.body.material)) return;
    c.stickers.forEach((key, i) => {
      const m = c.body.material[i];
      if (m && m.color) m.color.set(COL[key] !== undefined ? COL[key] : COL.inner);
    });
  });
  if (typeof refreshFillPalette === 'function') refreshFillPalette();   // 新填色工作区的色盘
  renderLegend();
}

/** 六面颜色图例（上/下/前/后/右/左） */
const LEGEND_NAMES = [['U', '上'], ['D', '下'], ['F', '前'], ['B', '后'], ['R', '右'], ['L', '左']];
function renderLegend() {
  const el = document.getElementById('legend');
  if (!el) return;
  el.innerHTML = LEGEND_NAMES.map(([k, n]) =>
    `<span><i style="background:${hexOf(k)}"></i>${n}</span>`).join('');
}

const AXIS  = { U: 'y', D: 'y', R: 'x', L: 'x', F: 'z', B: 'z', M: 'x', E: 'y', S: 'z' };
const LAYER = { U: 1, D: -1, R: 1, L: -1, F: 1, B: -1, M: 0, E: 0, S: 0 };
// 顺时针（从该面外侧看）对应的旋转符号；M 层与 L 同向（M 跟随 L）
const SIGN  = { U: -1, D: 1, R: -1, L: 1, F: -1, B: 1, M: 1, E: 1, S: -1 };

const viewEl = document.getElementById('view');
const statusEl = document.getElementById('status');
const solutionEl = document.getElementById('solution');

/* ---------------- 场景 ---------------- */
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a0d12);

// 温和的透视：fov 20° + 相机 16.6，透视强度 16.6/2.94 ≈ 5.6，和桌面版（850/154 ≈ 5.5）一致。
// 用正交会显得"没有立体感"，用 32° 又会让边缘的箭头被压得很斜，20° 是两者的折中。
const camera = new THREE.PerspectiveCamera(20, 1, 0.1, 100);
camera.position.set(0, 0, 16.6);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
viewEl.appendChild(renderer.domElement);

// 环境反射：让 PBR 材质有真实的明暗与高光
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

scene.add(new THREE.AmbientLight(0xffffff, 0.35));
const l1 = new THREE.DirectionalLight(0xffffff, 2.1);
l1.position.set(6, 9, 7);
l1.castShadow = true;
l1.shadow.mapSize.set(1024, 1024);
l1.shadow.camera.near = 1;
l1.shadow.camera.far = 30;
l1.shadow.camera.left = -6;
l1.shadow.camera.right = 6;
l1.shadow.camera.top = 6;
l1.shadow.camera.bottom = -6;
l1.shadow.bias = -0.0006;
scene.add(l1);
const l2 = new THREE.DirectionalLight(0xffffff, 0.6);
l2.position.set(-7, -5, -6);
scene.add(l2);

// 地面只接收影子（透明），让魔方有落地感
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(40, 40),
  new THREE.ShadowMaterial({ opacity: 0.28 })
);
ground.rotation.x = -Math.PI / 2;
ground.position.y = -2.4;
ground.receiveShadow = true;
scene.add(ground);

const root = new THREE.Group();
// 默认视角：俯角略大一点，露出白色顶面的一条边；偏航保持 30° 左右
root.rotation.set(0.46, 0.52, 0);
scene.add(root);

// 初始视角（演示开始时复位到这里）
const INIT_VIEW = new THREE.Euler(0.36, 0.52, 0);
const INIT_QUAT = new THREE.Quaternion().setFromEuler(INIT_VIEW);

/** 把视角在 ms 内平滑转回初始朝向（不动魔方状态） */
function animateViewToInitial(ms = 1500) {
  const start = root.quaternion.clone();
  const target = INIT_QUAT.clone();
  if (start.angleTo(target) < 0.02) return;
  const t0 = performance.now();
  const step = () => {
    const t = Math.min(1, (performance.now() - t0) / ms);
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    root.quaternion.slerpQuaternions(start, target, e);
    if (t < 1) requestAnimationFrame(step);
  };
  step();
}

function resize() {
  const w = viewEl.clientWidth, h = viewEl.clientHeight;
  if (!w || !h) return;
  const aspect = w / h;
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
  // 窄屏（竖屏手机）横向视野会变小，固定距离会把魔方切掉：按宽高比自动拉远相机。
  // 桌面 16:9 左右时系数为 1，不改变原观感。
  const BASE_Z = 16.6, MIN_ASPECT = 1.45;
  camera.position.z = aspect < MIN_ASPECT
    ? BASE_Z * Math.min(2.2, MIN_ASPECT / Math.max(0.45, aspect))
    : BASE_Z;
  // 关键：这里必须传 false（不要给 canvas 写死 px 尺寸）。
  // 写死 style.width 会把 flex 容器撑得比视口还宽 —— 右侧面板被挤出屏幕、
  // 画布比窗口大，四周的箭头就被窗口裁剪成"残缺"的样子。
  // 尺寸交给 CSS：#view canvas { width:100%; height:100% }。
  renderer.setSize(w, h, false);
}
addEventListener('resize', resize);
// 面板/滚动条变化时 #view 尺寸会变，window 的 resize 事件收不到，用 ResizeObserver 兜住。
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => resize()).observe(viewEl);
requestAnimationFrame(resize);

/* ---------------- 建魔方 ---------------- */
const SIZE = 0.94;
const GEO = new RoundedBoxGeometry(SIZE, SIZE, SIZE, 3, 0.028);   // 小倒角：接近真实塑料块的锐边
const cubies = [];   // { mesh }

/* 磨砂颗粒：随机噪声贴图，作为粗糙度 + 凹凸微纹理 */
function makeNoiseTexture(size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 140 + Math.random() * 115;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.anisotropy = 4;
  return tex;
}
const noiseTex = makeNoiseTexture();

function mat(color) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.94,       // 接近哑光
    metalness: 0.0,
    roughnessMap: noiseTex, // 颗粒造成的粗糙度起伏
    bumpMap: noiseTex,      // 细微凹凸
    bumpScale: 0.012,
  });
}

/* ---------------- 镜面参数（与桌面版同一套比例；网页单位下总长 3） ---------------- */
const MIRROR_GAP = 0.04;
const MIRROR_L = 3;
const MIRROR_BASE = MIRROR_L / 3;
const MIRROR_DELTA = [0, 1, 2].map(a => MIRROR_BASE * 0.08 * [1, 3, 5][a]);
const MIRROR_T = [0, 1, 2].map(a => [0, 1, 2].map(i => MIRROR_BASE + (i - 1) * MIRROR_DELTA[a]));
const MIRROR_CENTER = [0, 1, 2].map(a => {
  const c = [];
  let acc = -MIRROR_L / 2;
  for (let i = 0; i < 3; i++) { c.push(acc + MIRROR_T[a][i] / 2); acc += MIRROR_T[a][i]; }
  return c;
});
// 镜面魔方的"核心"：三个轴各自中间层的中心。三个轴分割比例不同（1:3:5），
// 所以核心不在包围盒中心，而是沿对角线偏出去（约 -0.08 / -0.24 / -0.40）。
// 桌面版就是绕这个核心转：Rotate 的枢轴用的就是 MIRROR_ORIGIN = 各轴中间层中心。
const CORE = [MIRROR_CENTER[0][1], MIRROR_CENTER[1][1], MIRROR_CENTER[2][1]];
const ZERO3 = [0, 0, 0];
let mirrorMode = false;

/** 方块节点在 root 里的位置：普通模式 = 整数格点；镜面模式 = 核心 + 整数格点 */
function placeNode(c) {
  const o = mirrorMode ? CORE : ZERO3;
  c.node.position.set(o[0] + c.pos[0], o[1] + c.pos[1], o[2] + c.pos[2]);
}

// 镜面魔方材质：高漫反射 + 零高光。
// 原来是 metalness 0.85 / roughness 0.35 的金属金，高光很亮、久看刺眼；
// 现在按桌面版的磨砂观感来（粗糙度高、不带金属度），颜色可由面板调色盘实时修改。
const mirrorMat = new THREE.MeshStandardMaterial({
  color: 0x4e7e9a,      // 默认取桌面版的灰蓝 #4E7E9A
  roughness: 0.95,
  metalness: 0.0,
  roughnessMap: noiseTex,
});

/** 方块的 6 个可见面（局部顺序 +x,-x,+y,-y,+z,-z），存颜色名；内侧面为 'inner' */
function initStickers(home) {
  const [x, y, z] = home;
  return [
    x ===  1 ? 'R' : 'inner',
    x === -1 ? 'L' : 'inner',
    y ===  1 ? 'U' : 'inner',
    y === -1 ? 'D' : 'inner',
    z ===  1 ? 'F' : 'inner',
    z === -1 ? 'B' : 'inner',
  ];
}

function matsFromStickers(st) {
  return st.map(k => mat(k === 'inner' ? COL.inner : (COL[k] !== undefined ? COL[k] : COL.inner)));
}

/** 镜面：按归属层厚度设置 body 尺寸/偏移（body 是 node 的子节点，node 旋转会自动带动，不能重复旋转） */
function updateMirrorBody(c) {
  const hs = [0, 1, 2].map(a => MIRROR_T[a][c.home[a] + 1] - MIRROR_GAP);
  // 相对"机械位置"（核心 + 格点）的偏移，和桌面版 MIRROR_OFF 同一定义
  const ho = [0, 1, 2].map(a => MIRROR_CENTER[a][c.home[a] + 1] - (CORE[a] + c.home[a]));
  c.body.scale.set(hs[0], hs[1], hs[2]);
  c.body.position.set(ho[0], ho[1], ho[2]);
}

function makeBody(c) {
  let body;
  if (mirrorMode) {
    body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mirrorMat);
  } else {
    body = new THREE.Mesh(GEO, matsFromStickers(c.stickers));
  }
  body.castShadow = true;
  body.receiveShadow = true;
  return body;
}

function buildCube() {
  for (let x = -1; x <= 1; x++)
    for (let y = -1; y <= 1; y++)
      for (let z = -1; z <= 1; z++) {
        if (!x && !y && !z) continue;
        const node = new THREE.Group();
        const c = { node, body: null, home: [x, y, z], pos: [x, y, z], stickers: initStickers([x, y, z]) };
        placeNode(c);
        const body = makeBody(c);
        node.add(body);
        root.add(node);
        c.body = body;
        if (mirrorMode) updateMirrorBody(c);
        cubies.push(c);
      }
}

/** 切换模式：原地重建每个方块的可见 body，并重新摆回格点（镜面模式整体按核心偏移） */
function rebuildBodies() {
  cubies.forEach(c => {
    c.node.remove(c.body);
    const body = makeBody(c);
    c.node.add(body);
    c.body = body;
    placeNode(c);
    if (mirrorMode) updateMirrorBody(c);
  });
}

buildCube();

// 网页初次打开时的默认视角（演示从暂停恢复时回到这一视角）
const INITIAL_QUAT = root.quaternion.clone();

/* ---------------- 视角拖拽 + 箭头悬停/点击 ---------------- */
let dragging = false, lastX = 0, lastY = 0, movedPx = 0;
let dragQ0 = null, dragSX = 0, dragSY = 0;   // 按下时的起始视角 / 指针位置（绝对映射锚点）
let hoverX = -1, hoverY = -1;
const activePointers = new Set();   // 多指触控保护

// 触屏：按下高亮，松手后 0.25 秒渐暗（触屏没有 hover，用它做点按反馈）
// touchTarget 记录按下的目标：箭头 token，或 'center'（中心圆圈）
let touchTarget = null, touchDown = false, touchReleaseAt = 0;
const TOUCH_FADE_MS = 250;

/** 当前应叠加在某个目标上的触屏高亮强度 0..1 */
function touchGlow(key) {
  if (!touchTarget || key !== touchTarget) return 0;
  if (touchDown) return 1;
  const t = (performance.now() - touchReleaseAt) / TOUCH_FADE_MS;
  if (t >= 1) { touchTarget = null; return 0; }
  return 1 - t;
}

/** 找出触点命中的箭头（与点击判定同一套半径） */
function arrowAt(px, py) {
  const r = 90 * uiScale();
  let best = null, bestD = r;
  for (const a of arrows) {
    const d = Math.hypot(px - a.hx, py - a.hy);
    if (d < bestD) { bestD = d; best = a; }
  }
  return best;
}

/* ---------------- 手机端滑动转层：开关、3D 贴纸拾取、手势仲裁 ---------------- */
let swipeTurnOn = false;
try { swipeTurnOn = localStorage.getItem('cube-web.swipeTurn') === '1'; } catch (e) { /* ignore */ }
let swipeGesture = null;        // 单指待判定/转层手势
let dualView = null;            // 滑动模式下双指转视角
let _lastSwipeBest = null;      // 调试：最近一次候选匹配（含低于阈值的最高分）
const pointerPositions = new Map();
const SWIPE_MIN_PX = 24;
const SWIPE_STRAIGHT_MIN = 0.85;
const SWIPE_MATCH_MIN = 0.35;   // 边角处投影较短，候选余弦会低于 0.5；0.35 仍能保持方向唯一
const swipeToggleBtn = document.getElementById('swipe-toggle');

function swipeIsMobile() { return window.matchMedia('(max-width: 768px)').matches; }
function swipeActive() { return swipeTurnOn && swipeIsMobile(); }
function syncSwipeUi() {
  const on = swipeActive();
  document.body.classList.toggle('swipe-mode', on);
  if (swipeToggleBtn) {
    swipeToggleBtn.classList.toggle('on', on);
    swipeToggleBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  if (on) { touchTarget = null; touchDown = false; hoverX = -1; hoverY = -1; }
}
if (swipeToggleBtn) swipeToggleBtn.onclick = () => {
  if (fillOpen) return;
  swipeTurnOn = !swipeTurnOn;
  try { localStorage.setItem('cube-web.swipeTurn', swipeTurnOn ? '1' : '0'); } catch (e) { /* ignore */ }
  swipeGesture = null; dualView = null; dragging = false;
  syncSwipeUi();
  if (swipeTurnOn) {
    setStatus('滑动操作已开启：单指在模型表面直滑转层；双指或模型外转视角');
    toast('滑动操作已开启');
  } else {
    setStatus('已切回常规转层操作');
    toast('已切回常规转层操作');
  }
};
addEventListener('resize', syncSwipeUi);
syncSwipeUi();

/** 3D 模型射线拾取：屏幕点 → URFDLB 的 global facelet index（0..53），没命中返回 -1。 */
const _pickRay = new THREE.Raycaster();
const _pickNdc = new THREE.Vector2();
function pickFaceletAt(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return -1;
  _pickNdc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  root.updateMatrixWorld(true);
  camera.updateMatrixWorld();
  _pickRay.setFromCamera(_pickNdc, camera);
  const bodies = [];
  cubies.forEach(c => { if (c.body) bodies.push(c.body); });
  const hits = _pickRay.intersectObjects(bodies, false);
  if (!hits.length) return -1;
  const hit = hits[0];
  const c = cubies.find(q => q.body === hit.object);
  if (!c) return -1;
  // 命中处法向 → root 局部方向（去掉视角旋转）→ 取主导轴 → 该 cubie 的局部面下标
  const nm = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
  const n = hit.face.normal.clone().applyMatrix3(nm).normalize();
  n.applyQuaternion(root.quaternion.clone().invert()).normalize();
  const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
  const dir = [0, 0, 0];
  if (ax >= ay && ax >= az) dir[0] = n.x >= 0 ? 1 : -1;
  else if (ay >= az) dir[1] = n.y >= 0 ? 1 : -1;
  else dir[2] = n.z >= 0 ? 1 : -1;
  const li = localFaceForDir(c, dir);
  if (li < 0) return -1;
  // 再用 faceletsFromModel 的同一套 grid 反查 global index
  for (let fi = 0; fi < 6; fi++) {
    for (let k = 0; k < 9; k++) {
      const pd = cellToPosDir(PAINT_FACES[fi], Math.floor(k / 3), k % 3);
      if (pd[0][0] !== c.pos[0] || pd[0][1] !== c.pos[1] || pd[0][2] !== c.pos[2]) continue;
      if (localFaceForDir(c, pd[1]) === li) return fi * 9 + k;
    }
  }
  return -1;
}

const _swipeMoves = [];
for (const b of ['U', 'D', 'R', 'L', 'F', 'B', 'E', 'M', 'S']) _swipeMoves.push(b, b + "'");
function _projectClient(p) {
  const v = p.clone().project(camera);
  const r = viewEl.getBoundingClientRect();
  return [r.left + (v.x * 0.5 + 0.5) * r.width, r.top + (-v.y * 0.5 + 0.5) * r.height];
}
/** 该 facelet 所在 cubie 的格点（用于判层）；实际贴在表面的中心还要沿法向外移半个块。 */
function _faceletLocalCenter(faceletIndex) {
  const fi = Math.floor(faceletIndex / 9), k = faceletIndex % 9;
  const pd = cellToPosDir(PAINT_FACES[fi], Math.floor(k / 3), k % 3);
  return new THREE.Vector3(pd[0][0], pd[0][1], pd[0][2]);
}
function _faceletSurfaceCenter(faceletIndex) {
  const fi = Math.floor(faceletIndex / 9), k = faceletIndex % 9;
  const pd = cellToPosDir(PAINT_FACES[fi], Math.floor(k / 3), k % 3);
  return new THREE.Vector3(pd[0][0], pd[0][1], pd[0][2])
    .addScaledVector(new THREE.Vector3(pd[1][0], pd[1][1], pd[1][2]), SIZE / 2);
}
function faceletClientPoint(faceletIndex) {
  const c = _faceletSurfaceCenter(faceletIndex);
  if (mirrorMode) c.add(new THREE.Vector3(CORE[0], CORE[1], CORE[2])); // 镜面模式核心偏移的近似中心
  c.applyQuaternion(root.quaternion);
  return _projectClient(c);
}

/**
 * 滑动 → 底层 90° 动作匹配。
 * 候选 = 18 个单步四分之一转 (U/U' ... E/M/S)。先按命中 cubie 是否在该层过滤，再把候选的
 * 初始小角度旋转投影到屏幕，与手指拖动向量比余弦；分数最高且够高才执行。
 */
function swipeTokenFor(faceletIndex, dx, dy) {
  if (faceletIndex < 0 || !Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const dlen = Math.hypot(dx, dy);
  if (dlen < 1) return null;
  const lc = _faceletLocalCenter(faceletIndex);
  const surface = _faceletSurfaceCenter(faceletIndex);
  const rotQ = root.quaternion;
  const faceCi = Math.floor(faceletIndex / 9);
  const faceAxis = AXIS[PAINT_FACES[faceCi]];
  const faceAi = faceAxis === 'x' ? 0 : (faceAxis === 'y' ? 1 : 2);
  let best = null;
  for (const tok of _swipeMoves) {
    const base = tok[0];
    const ai = AXIS[base] === 'x' ? 0 : (AXIS[base] === 'y' ? 1 : 2);
    if (Math.round(lc.getComponent(ai)) !== LAYER[base]) continue;
    // 滑动的是“该行/列所在的那一层”，不是把脚下面整个面自转：
    // 排除与命中面同轴的 F/R/U 等整面旋转（否则顶部横滑会被 F 的余弦抢走）。
    if (ai === faceAi) continue;
    const axis = new THREE.Vector3(ai === 0 ? 1 : 0, ai === 1 ? 1 : 0, ai === 2 ? 1 : 0);
    const angle = SIGN[base] * (tok.includes("'") ? -1 : 1) * Math.PI / 2;
    const eps = angle / 18;                 // 5°
    let p0, p1;
    if (mirrorMode) {
      // 与 playMove/applyMoveInstant 相同：绕 CORE 的轴心（沿轴分量任意）转
      const pv = new THREE.Vector3(CORE[0], CORE[1], CORE[2]); pv.setComponent(ai, 0);
      p0 = surface.clone().add(new THREE.Vector3(CORE[0], CORE[1], CORE[2]));
      p1 = p0.clone().sub(pv).applyAxisAngle(axis, eps).add(pv);
    } else {
      p0 = surface.clone();
      p1 = surface.clone().applyAxisAngle(axis, eps);
    }
    const s0 = _projectClient(p0.clone().applyQuaternion(rotQ));
    const s1 = _projectClient(p1.clone().applyQuaternion(rotQ));
    const px = s1[0] - s0[0], py = s1[1] - s0[1];
    const plen = Math.hypot(px, py);
    if (plen < 0.25) continue;
    const score = (px * dx + py * dy) / (plen * dlen);
    if (!best || score > best.score) best = { token: tok, score, plen };
  }
  _lastSwipeBest = best;
  if (best && best.score >= SWIPE_MATCH_MIN) return best;
  return null;
}

function _applyViewDrag(dx, dy, q0) {
  const LIM = 320;
  const cdx = Math.max(-LIM, Math.min(LIM, dx));
  const cdy = Math.max(-LIM, Math.min(LIM, dy));
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(cdy * 0.008, cdx * 0.008, 0, 'XYZ'));
  root.quaternion.copy(q0).premultiply(q);
}
function _pointerCentroid() {
  let sx = 0, sy = 0, n = 0;
  pointerPositions.forEach(p => { sx += p.x; sy += p.y; n++; });
  return n ? [sx / n, sy / n] : null;
}
function _beginDualView() {
  const c = _pointerCentroid();
  if (!c) return;
  dualView = { q0: root.quaternion.clone(), sx: c[0], sy: c[1] };
  dragging = false;
  swipeGesture = null;
}

renderer.domElement.addEventListener('pointerdown', e => {
  activePointers.add(e.pointerId);
  pointerPositions.set(e.pointerId, { x: e.clientX, y: e.clientY });
  // 只在"正在播放"时锁视角；暂停/终止后应立即可以拖动
  if (isDemoPlaying()) {
    toast('演示中已锁定视角，点击结束解锁');
    return;
  }
  // 填色工作区优先级最高：即使手机滑动模式开过，填色时点模型也必须是“涂色”而不是被判成滑层。
  const swipeNow = !fillOpen && swipeActive() && e.pointerType !== 'mouse';
  if (swipeNow) {
    if (activePointers.size >= 2) {
      swipeGesture = null;
      dragging = false;
      _beginDualView();
      return;
    }
    if (!busy && !solving) {
      const idx = pickFaceletAt(e.clientX, e.clientY);
      if (idx >= 0) {
        swipeGesture = {
          id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY,
          pathLen: 0, facelet: idx, q0: root.quaternion.clone(), t0: performance.now(),
        };
        return;                     // 先不旋转：待判定是转层还是视角
      }
    }
  }
  // 多指触控：不做旋转，避免相机乱转 / WebGL 异常
  if (activePointers.size > 1) return;
  dragging = true;
  lastX = e.clientX; lastY = e.clientY;
  movedPx = 0;
  dragSX = e.clientX; dragSY = e.clientY;
  dragQ0 = root.quaternion.clone();
  // 触屏按下：命中中心圆或箭头 → 立刻高亮
  if (e.pointerType === 'touch') {
    const r = viewEl.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    touchDown = true;
    if (centerPx && Math.hypot(px - centerPx[0], py - centerPx[1]) < centerRadiusPx) {
      touchTarget = 'center';
    } else {
      const hit = arrowAt(px, py);
      touchTarget = hit ? hit.token : null;
    }
  }
});
addEventListener('pointerup', e => {
  activePointers.delete(e.pointerId);
  pointerPositions.delete(e.pointerId);
  if (dualView) {
    dualView = null;
    dragging = false;
    if (e.pointerType === 'touch') { touchDown = false; touchReleaseAt = performance.now(); hoverX = -1; hoverY = -1; }
    return;
  }
  if (swipeGesture && swipeGesture.id === e.pointerId) {
    const g = swipeGesture;
    swipeGesture = null;
    const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
    const dist = Math.hypot(dx, dy);
    const straight = g.pathLen > 0 ? dist / g.pathLen : 0;
    if (dist >= SWIPE_MIN_PX && straight >= SWIPE_STRAIGHT_MIN) {
      const hit = swipeTokenFor(g.facelet, dx, dy);
      if (hit) { setStatus('滑动识别：' + hit.token); queueMove(hit.token, 240); }
      else setStatus('滑动未匹配到转层，请沿着贴纸的某一行/列滑动');
    }
    if (e.pointerType === 'touch') { touchDown = false; touchReleaseAt = performance.now(); hoverX = -1; hoverY = -1; }
    return;                           // 滑动模式下点模型不触发挥旧箭头
  }
  if (dragging && movedPx < 6) handleCanvasClick(e);
  dragging = false;
  // 触屏没有真正的 hover：松手后开始渐暗，并清掉悬停位置
  if (e.pointerType === 'touch') {
    touchDown = false;
    touchReleaseAt = performance.now();
    hoverX = -1; hoverY = -1;
  }
});
addEventListener('pointercancel', e => {
  activePointers.delete(e.pointerId);
  pointerPositions.delete(e.pointerId);
  if (dualView) dualView = null;
  if (swipeGesture && swipeGesture.id === e.pointerId) swipeGesture = null;
  dragging = false;
  if (e.pointerType === 'touch') {
    touchDown = false;
    touchReleaseAt = performance.now();
    hoverX = -1; hoverY = -1;
  }
});
addEventListener('pointermove', e => {
  if (pointerPositions.has(e.pointerId)) pointerPositions.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const r = viewEl.getBoundingClientRect();
  hoverX = e.clientX - r.left;
  hoverY = e.clientY - r.top;
  if (dualView) {
    const c = _pointerCentroid();
    if (c) _applyViewDrag(c[0] - dualView.sx, c[1] - dualView.sy, dualView.q0);
    return;
  }
  if (swipeGesture && swipeGesture.id === e.pointerId) {
    const g = swipeGesture;
    g.pathLen += Math.hypot(e.clientX - g.lx, e.clientY - g.ly);
    g.lx = e.clientX; g.ly = e.clientY;
    const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
    const dist = Math.hypot(dx, dy);
    if (dist >= 10 && g.pathLen > 1) {
      const straight = dist / g.pathLen;
      if (straight < 0.78) {
        // 明显弯曲 → 不是转层，把同一根手指的拖动交还给视角旋转
        dragging = true; dragSX = g.sx; dragSY = g.sy; dragQ0 = g.q0;
        movedPx = Math.max(10, Math.abs(dx) + Math.abs(dy));
        swipeGesture = null;
      } else {
        return;                        // 还在“待判定为直线滑层”的阶段
      }
    } else {
      return;
    }
  }
  if (!dragging) return;
  if (activePointers.size > 1) { dragging = false; return; }   // 多指：停止旋转
  // 相对【按下点】的总位移（绝对映射），不是相对上一帧的增量
  const dx = e.clientX - dragSX;
  const dy = e.clientY - dragSY;
  // 取到过的最大位移：拖出去再拖回原点仍算"拖动过"，不会被当成点击
  movedPx = Math.max(movedPx, Math.abs(dx) + Math.abs(dy));
  _applyViewDrag(dx, dy, dragQ0);
});

/* ---------------- 操作队列：最多缓存 7 个转层，超出提示"操作过快" ---------------- */
const moveQueue = [];
const MAX_QUEUE = 7;
let queueRunning = false;

/** 把一个转层操作放进队列（连续点击不会丢，也不会把模型转乱） */
function queueMove(tok, dur = 300, opts = null) {
  if (fillOpen) return;
  if (isDemoActive()) { toast('正在演示中，请先终止演示再手动转动'); return; }
  if (moveQueue.length >= MAX_QUEUE) {
    toast('操作过快，请稍候再点');
    return;
  }
  // logical=true：公式按钮的 U/F/R… 是“中心色坐标”，执行时再按当前中心帧换成物理 token。
  // 箭头、滑动等直接命中物理层的入口用 logical=false（默认）。
  moveQueue.push({ tok, dur, logical: !!(opts && opts.logical) });
  pumpQueue();
}

/** 依次执行队列里的操作 */
async function pumpQueue() {
  if (queueRunning) return;
  queueRunning = true;
  while (moveQueue.length && !isDemoActive()) {
    const { tok, dur, logical } = moveQueue.shift();
    let moveTok = tok;
    if (logical) {
      const q = centerFrameQuat();
      if (!q) { setStatus('中心块颜色布局异常，无法换算公式'); continue; }
      moveTok = resolveTokenToPhysical(tok, q);
    }
    busy = true;
    history.push(tok);
    await playMove(moveTok, dur);
    busy = false;
    setStatus('已执行 ' + tok + (moveQueue.length ? `（队列剩余 ${moveQueue.length}）` : ''));
  }
  queueRunning = false;
}

/** 清空队列（打乱/复原/求解/演示前调用） */
function clearMoveQueue() {
  moveQueue.length = 0;
}

/* ---------------- 转动引擎 ---------------- */
let busy = false;
let solving = false;   // 求解互斥：防止快速连点触发并发求解
const history = [];      // 从"已还原"到当前状态的完整转动序列
let painted = false;     // 是否处于"填色自定义"状态（贴纸颜色是手填的，没有转动历史）
let solutionText = '';

let activeMoveAnim = null;   // { finish } — 当前是否有一次转动动画正在进行

/** 安全收尾当前动画：直接转到最终角度并把 cubie 挂回 root（可重复调用） */
function finishActiveMoveNow() {
  if (activeMoveAnim) activeMoveAnim.finish();
}
function playMove(tok, dur = 300) {
  return new Promise(resolve => {
    const face = tok[0].toUpperCase();
    const prime = tok.includes("'");
    const dbl = tok.includes('2');
    const axisKey = AXIS[face];
    const layer = LAYER[face];
    const axis = new THREE.Vector3(
      axisKey === 'x' ? 1 : 0,
      axisKey === 'y' ? 1 : 0,
      axisKey === 'z' ? 1 : 0
    );
    const angle = SIGN[face] * (prime ? -1 : 1) * (dbl ? 2 : 1) * Math.PI / 2;

    const ai = axisKey === 'x' ? 0 : (axisKey === 'y' ? 1 : 2);
    // 镜面模式绕"核心"转（核心不在包围盒中心，见 CORE）；普通模式绕原点
    const pivot = new THREE.Group();
    if (mirrorMode) {
      const pv = CORE.slice();
      pv[ai] = 0;            // 沿转轴方向的偏移不影响转动结果
      pivot.position.set(pv[0], pv[1], pv[2]);
    }
    root.add(pivot);
    const sel = cubies.filter(c => c.pos[ai] === layer);
    sel.forEach(c => pivot.attach(c.node));
    const q = new THREE.Quaternion().setFromAxisAngle(axis, angle);
    const t0 = performance.now();

    let finished = false;
    let rafId = 0;
    // 自然完成或被打断：都先把 pivot 转到最终角度，再把 cubie 从 pivot 挂回 root。
    // 不能在 pivot 还挂着 cubie 的时候调用 restoreSnapshot / playerSeek，否则会炸模。
    const finish = () => {
      if (finished) return;
      finished = true;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      pivot.setRotationFromAxisAngle(axis, angle);
      pivot.updateMatrixWorld(true);
      sel.forEach(c => {
        root.attach(c.node);
        // 格点跟着转，再用精确格点回写（避免 attach 后的浮点误差）
        const v = new THREE.Vector3(c.pos[0], c.pos[1], c.pos[2]).applyQuaternion(q);
        c.pos = [Math.round(v.x), Math.round(v.y), Math.round(v.z)];
        placeNode(c);
        if (mirrorMode) updateMirrorBody(c);
      });
      root.remove(pivot);
      if (activeMoveAnim && activeMoveAnim.finish === finish) activeMoveAnim = null;
      resolve();
    };
    const step = () => {
      if (finished) return;
      const t = Math.min(1, (performance.now() - t0) / dur);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      pivot.setRotationFromAxisAngle(axis, angle * e);
      if (t < 1) { rafId = requestAnimationFrame(step); return; }
      finish();
    };
    activeMoveAnim = { finish };
    rafId = requestAnimationFrame(step);
  });
}
async function runMoves(moves, dur, onStep) {
  busy = true;
  for (let i = 0; i < moves.length; i++) {
    if (onStep) onStep(moves[i], i);
    await playMove(moves[i], dur);
  }
  busy = false;
}

/** 给状态条一个可着色的语义：错误红 / 进行中蓝 / 完成绿，其余保持中性。 */
function statusTone(s) {
  const text = String(s || '');
  if (/通过/.test(text) && /0\s*失败/.test(text)) return 'success';
  if (/失败|异常|错误|无法|非法|没有成功|未找到/.test(text)) return 'error';
  if (/求解中|打乱中|打乱\s+\d+\/\d+|第\s*\d+\/\d+\s*步|正在|请稍候|请稍等|等待/.test(text)) return 'busy';
  if (/完成|已生成|已复原|已记录|已保存|已载入|已切换|已暂停|已执行|已退出|已回到|已设为/.test(text)) return 'success';
  return 'info';
}
function setStatus(s) {
  statusEl.textContent = s;
  statusEl.dataset.tone = statusTone(s);
}

/* ---------------- 语音 ---------------- */
function moveToChinese(tok) {
  const f = tok[0].toUpperCase();
  const prime = tok.includes("'");
  const deg = tok.includes('2') ? '180' : '90';
  const m = {
    U: prime ? '上面一层，向右旋转' : '上面一层，向左旋转',
    D: prime ? '下面一层，向左旋转' : '下面一层，向右旋转',
    R: prime ? '右边一列，向下旋转' : '右边一列，向上旋转',
    L: prime ? '左边一列，向上旋转' : '左边一列，向下旋转',
    F: prime ? '正面，逆时针旋转' : '正面，顺时针旋转',
    B: prime ? '背面，顺时针旋转' : '背面，逆时针旋转',
    E: prime ? '中间一层，向右旋转' : '中间一层，向左旋转',
    M: prime ? '中间一列，向上旋转' : '中间一列，向下旋转',
    S: prime ? '中间一层，逆时针旋转' : '中间一层，顺时针旋转',
  };
  return (m[f] || '转动 ') + deg + '度。';
}

/* ---------------- 语音：优先选与桌面版一致的中文音色（晓晓） ---------------- */
let preferredVoice = null;

function pickVoice() {
  if (!('speechSynthesis' in window)) return;
  const vs = speechSynthesis.getVoices();
  if (!vs.length) return;
  preferredVoice =
    vs.find(v => /Xiaoxiao/i.test(v.name)) ||
    vs.find(v => /Huihui|Yaoyao|Kangkang/i.test(v.name)) ||
    vs.find(v => (v.lang || '').toLowerCase() === 'zh-cn') ||
    vs.find(v => (v.lang || '').toLowerCase().startsWith('zh')) ||
    vs.find(v => /chinese|mandarin/i.test(v.name)) ||
    null;
}
if ('speechSynthesis' in window) {
  pickVoice();
  speechSynthesis.onvoiceschanged = pickVoice;
  setTimeout(pickVoice, 300);
}

/* ---------------- 语音：统一使用原语速 wav，倍率仅由「更多工具」里的语速滑杆控制 ---------------- */
const voiceMap = new Map();   // 文本 → 文件名
const voiceReady = fetch('./voice/manifest.json?v=2')
  .then(r => (r.ok ? r.json() : {}))
  .then(obj => {
    for (const k in obj) voiceMap.set(k, obj[k]);
    vdebug('语音清单已加载：' + voiceMap.size + ' 句');
  })
  .catch(err => { vdebug('语音清单加载失败：' + err.message); });

const VOICE_DIR = './voice/';   // 原语速样本；1.00× = 原语速

/** 语音日志：面板上的日志框已移除，统一只打到浏览器控制台 */
function vdebug(msg) {
  console.log('[voice]', msg);
}

let currentAudio = null;   // 保持引用，避免播放中被回收

// 语音播放速度：以原语速 wav 为 1.00×，可调 0.10×–2.00×。
let speakRate = 1.0;
(function initSpeakRate() {
  const el = document.getElementById('speak-rate');
  const val = document.getElementById('speak-rate-val');
  if (!el) return;
  try {
    const saved = parseFloat(localStorage.getItem('cube-web.speakRate'));
    if (saved >= 0.1 && saved <= 2.0) { speakRate = saved; el.value = String(saved); }
  } catch (e) { /* ignore */ }
  const sync = () => {
    speakRate = parseFloat(el.value) || 1;
    if (val) val.textContent = speakRate.toFixed(2) + '×';
    el.setAttribute('aria-valuetext', speakRate.toFixed(2) + ' 倍原语速');
    try { localStorage.setItem('cube-web.speakRate', String(speakRate)); } catch (e) { /* ignore */ }
  };
  el.addEventListener('input', sync);
  sync();
})();

/** 立刻停掉正在播放的语音（wav + TTS），用于切换解法 / 终止演示时防止叠音 */
function stopSpeech() {
  try {
    if (currentAudio) { currentAudio.pause(); currentAudio.src = ''; currentAudio = null; }
  } catch (e) { /* ignore */ }
  try {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  } catch (e) { /* ignore */ }
}

function playWav(url) {
  return new Promise(resolve => {
    // 播放新音频前先停掉旧的，避免两路声音叠在一起
    try {
      if (currentAudio) { currentAudio.pause(); currentAudio.src = ''; }
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    } catch (e) { /* ignore */ }
    const a = new Audio(url);
    currentAudio = a;
    a.preload = 'auto';
    try { a.playbackRate = Math.max(0.1, Math.min(2, speakRate)); } catch (e) { /* ignore */ }
    let done = false;
    const fin = () => { if (!done) { done = true; resolve(); } };
    const t0 = performance.now();
    a.onended = () => {
      vdebug(`wav 用时 ${Math.round(performance.now() - t0)}ms  ${url.split('/').pop()}`);
      fin();
    };
    a.onerror = () => { vdebug('wav 加载失败: ' + url); fin(); };
    a.play().then(() => vdebug('播放 ' + url))
      .catch(err => { vdebug('播放被拦截: ' + err.message); fin(); });
    setTimeout(fin, 30000);
  });
}

async function say(...parts) {
  for (const p of parts) {
    if (!p) continue;
    const file = voiceMap.get(p);
    if (file) await playWav(VOICE_DIR + file);
    else await speakTTS(p);
  }
}

function speakTTS(text) {
  return new Promise(resolve => {
    if (!('speechSynthesis' in window)) { resolve(); return; }
    const u = new SpeechSynthesisUtterance(text);
    if (preferredVoice) {
      u.voice = preferredVoice;
      u.lang = preferredVoice.lang || 'zh-CN';
    } else {
      u.lang = 'zh-CN';
    }
    u.rate = Math.max(0.1, Math.min(2, 0.85 * speakRate * 1.18));   // 0.85 基准 × 滑杆倍率（+18% 抵消 TTS 偏慢）
    u.pitch = 1;
    let done = false;
    const fin = () => { if (!done) { done = true; resolve(); } };
    u.onend = fin;
    u.onerror = fin;
    setTimeout(fin, Math.max(3000, text.length * 300));
    vdebug('播放 TTS  ×' + u.rate + '  ' + text);
    speechSynthesis.speak(u);
  });
}

/* ---------------- 按钮 ---------------- */
const movesRow = document.getElementById('moves');
// 上排：六个面的顺时针；下排：各自的逆时针 —— 同一列上下就是相反操作
['U', 'D', 'R', 'L', 'F', 'B', "U'", "D'", "R'", "L'", "F'", "B'", 'E', 'M', 'S', "E'", "M'", "S'"].forEach(tok => {
  const b = document.createElement('button');
  b.textContent = tok;
  b.onclick = () => {
    if (fillOpen) return;
    if (isDemoActive()) { toast('正在演示中，请先终止演示再手动转动'); return; }
    queueMove(tok, 240, { logical: true });
  };
  movesRow.appendChild(b);
});

document.getElementById('scramble').onclick = async () => {
  if (fillOpen) return;
  if (busy) return;
  playerStop(false);
  clearMoveQueue();
  PLAYER.active = false;
  // 新局面生成前，旧解法和它冻结的中心帧/快照都已失效。
  solSet = [];
  solBase = '';
  solBaseSnap = null;
  solFrameQuat = null;
  currentSolIdx = -1;
  updatePlayerUI();
  const seq = randomScramble(20).split(' ');
  history.length = 0;
  history.push(...seq);
  solutionText = '';
  solutionEl.value = '';
  setStatus('打乱中…');
  await runMoves(seq, 140, (mv, i) => setStatus(`打乱 ${i + 1}/${seq.length}`));
  // 打乱按字面物理层执行并保留真实中心位置，不做整立方归位。
  setStatus('打乱完成：' + seq.join(' '));
};

/* 序列化简：相邻同面合并（X X' → 取消，X X → X2，X2 X → X' 等），等价但更短 */
function simplifySequence(seq) {
  const amtOf = t => (t.includes('2') ? 2 : (t.includes("'") ? 3 : 1));
  const out = [];
  for (const m of seq) {
    const f = m[0];
    const a = amtOf(m);
    if (out.length) {
      const last = out[out.length - 1];
      if (last[0] === f) {
        const total = (amtOf(last) + a) % 4;
        out.pop();
        if (total === 1) out.push(f);
        else if (total === 2) out.push(f + '2');
        else if (total === 3) out.push(f + "'");
        continue;
      }
    }
    out.push(m);
  }
  return out;
}

/* 解法 = 化简后打乱序列的逆序列（倒序 + 每步取反），必然正确 */
function invertSequence(moves) {
  const inv = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    if (m.includes('2')) inv.push(m);
    else if (m.includes("'")) inv.push(m[0]);
    else inv.push(m + "'");
  }
  return inv;
}

// 求解器跑在 Web Worker 里：极端状态卡住也只丢 worker，主线程不受影响
let solverWorker = makeSolverWorker();
let workerSeq = 0;
const workerPending = new Map();

function makeSolverWorker() {
  const w = new Worker('./vendor/solver-worker.js?v=15', { type: 'module' });
  w.onmessage = e => {
    const cb = workerPending.get(e.data.id);
    if (cb) { workerPending.delete(e.data.id); cb(e.data); }
  };
  w.onerror = () => { /* 交给超时逻辑兜底 */ };
  // 让 Worker 在空闲时把 Roux 的 stage-solver 表建好（只在 worker 线程，不冻结界面）
  try { w.postMessage({ id: 0, kind: 'roux-warm' }); } catch (e) { /* ignore */ }
  return w;
}

/** 在 worker 里求解；faceletsB 存在时走 A→B；超时则丢弃该 worker 并返回错误串 */
function solveInWorker(facelets, timeoutMs = 30000, faceletsB = null) {
  return new Promise(resolve => {
    const id = ++workerSeq;
    workerPending.set(id, data => resolve(data && data.sol !== undefined ? data.sol : 'Error'));
    try {
      if (faceletsB) solverWorker.postMessage({ id, faceletsA: facelets, faceletsB });
      else solverWorker.postMessage({ id, facelets });
    } catch (err) {
      workerPending.delete(id);
      resolve('Error ' + (err && err.message ? err.message : err));
      return;
    }
    setTimeout(() => {
      if (!workerPending.has(id)) return;      // 已经返回
      workerPending.delete(id);
      try { solverWorker.terminate(); } catch (e) { /* ignore */ }
      solverWorker = makeSolverWorker();       // 卡死的 worker 直接换掉
      resolve('Error 超时');
    }, timeoutMs);
  });
}

/** A→部分B（点到群）：结果为 {ok,moves,len,ms,solver,err,...}；超时则终止并重建 Worker */
function solveABPartialInWorker(a, target, timeoutMs = 120000) {
  return new Promise(resolve => {
    const id = ++workerSeq;
    workerPending.set(id, data => resolve(data));
    try {
      solverWorker.postMessage({ id, kind: 'ab-partial', a, target, options: { maxDepth: 21, enumBudgetMs: 8000 } });
    } catch (err) {
      workerPending.delete(id);
      resolve({ ok: false, err: 'Error ' + (err && err.message ? err.message : err), ms: 0 });
      return;
    }
    setTimeout(() => {
      if (!workerPending.has(id)) return;
      workerPending.delete(id);
      try { solverWorker.terminate(); } catch (e) { /* ignore */ }
      solverWorker = makeSolverWorker();
      resolve({ ok: false, err: '求解超时（' + Math.round(timeoutMs / 1000) + ' s），已终止后台 Worker', ms: timeoutMs });
    }, timeoutMs);
  });
}

/** 桥式：标准 Roux 初始化在 Worker 里按需进行（主线程直接 import 会产生约 1.7s 长任务）。 */
function solveRouxInWorker(facelets, timeoutMs = 60000) {
  return new Promise(resolve => {
    const id = ++workerSeq;
    workerPending.set(id, data => resolve(data && data.sol !== undefined ? data.sol : 'Error'));
    try {
      solverWorker.postMessage({ id, kind: 'roux', facelets });
    } catch (err) {
      workerPending.delete(id);
      resolve('Error ' + (err && err.message ? err.message : err));
      return;
    }
    setTimeout(() => {
      if (!workerPending.has(id)) return;
      workerPending.delete(id);
      try { solverWorker.terminate(); } catch (e) { /* ignore */ }
      solverWorker = makeSolverWorker();
      resolve('Error 超时');
    }, timeoutMs);
  });
}

// 层先法 / CFOP：文件小，文件就绪后自动接入
let solveLBL = null;
let solveCFOP = null;
import('./vendor/lbl.js')
  .then(m => { solveLBL = m.solveLBL; })
  .catch(() => { console.warn('[solver] lbl.js 未加载（层先法暂不可用）'); });
import('./vendor/cfop.js?v=16')
  .then(m => { solveCFOP = m.solveCFOP; })
  .catch(() => { console.warn('[solver] cfop.js 未加载（CFOP 暂不可用）'); });

document.getElementById('solve').onclick = async () => {
  if (fillOpen) return;
  if (busy || solving) return;
  clearMoveQueue();
  if (isDemoActive()) { toast('演示进行中，请先点 ⏹ 终止再求解'); return; }
  solving = true;
  const solveBtn = document.getElementById('solve');
  solveBtn.disabled = true;
  solveBtn.classList.add('is-loading');
  solveBtn.setAttribute('aria-busy', 'true');
  try {
  // 不旋转模型：按当前中心帧把状态“读取为”标准中心坐标系的一份副本，再交给求解器。
  const frameAtSolve = centerFrameQuat();
  if (!frameAtSolve) { setStatus('中心块颜色布局异常，无法确定中心基准'); return; }
  const fcPhysical = faceletsFromModel();
  if (fcPhysical.includes('?')) { setStatus('当前魔方状态读不出来（贴纸颜色异常）'); return; }
  const fc = rotateFaceletsByQuat(fcPhysical, frameAtSolve);
  if (!fc || fc.includes('?')) { setStatus('中心块颜色布局异常，无法确定中心基准'); return; }

  const found = [];
  const add = (key, solStr) => {
    if (!solStr || solStr.startsWith('Error')) return false;
    const moves = solStr.match(/[URFDLBMES][2']?/g) || [];
    if (!moves.length) return false;
    found.push({ key, name: SOL_NAMES[key] || key, moves });
    return true;
  };

  setStatus('求解中…（min2phase）');
  // ① min2phase：在 worker 里跑，卡住也不冻结页面
  const m2p = await solveInWorker(fc, 30000);
  if (m2p.startsWith('Error')) {
    // 极限状态（深度 21 附近）phase-1 搜索量爆炸 → 降级用层先法顶上，保证一定有解法
    let fb = '';
    if (solveLBL) { try { fb = solveLBL(fc) || ''; } catch (e) { fb = ''; } }
    if (fb && !fb.startsWith('Error') && add('m2p-fallback', fb)) {
      setStatus('min2phase 超时（该状态搜索量过大），已自动改用层先法给出解法');
    } else {
      setStatus('min2phase 求解失败：' + m2p);
    }
  } else if (!add('m2p', m2p)) {
    setStatus('魔方已经是还原状态');
    solSet = [];
    solutionEl.value = '';
    solFrameQuat = null;
    updatePlayerUI();
    return;
  }

  // ② 层先法 ③ CFOP ④ 桥式：对应求解器就绪后自动附加
  if (solveLBL) { try { add('lbl', solveLBL(fc)); } catch (e) { console.warn('[solve] lbl:', e.message); } }
  if (solveCFOP) { try { add('cfop', solveCFOP(fc)); } catch (e) { console.warn('[solve] cfop:', e.message); } }
  setStatus('求解中…（桥式）');
  try {
    const rouxSol = await solveRouxInWorker(fc, 60000);
    if (!add('roux', rouxSol)) console.warn('[solve] roux:', rouxSol);
  } catch (e) { console.warn('[solve] roux:', e.message); }

  solSet = found;
  if (!solSet.length) {
    solutionEl.value = '';
    solFrameQuat = null;
    updatePlayerUI();
    return;
  }
  solBase = fcPhysical;         // 物理局面：用于“是不是起点”的比较与重放
  solBaseSnap = snapshotCube(); // 连几何一起存（镜面模式的打乱在几何上）
  solFrameQuat = frameAtSolve;  // 解法 token 属于这个中心帧（冻结，不在播放中按当前中心重算）
  currentSolIdx = -1;           // 重置为"还没选"，必须由用户点 1/2/3/4
  renderSolutions();
  updatePlayerUI();             // 解法按钮变为可点，等用户选择
  setStatus(`已生成 ${solSet.length} 种解法：` + solSet.map((s, i) => `${i + 1}=${s.name}(${s.moves.length}步)`).join('，') + ' —— 请点 1/2/3/4 选择演示');
  } finally {
    solving = false;            // 释放互斥，防止连点造成并发求解
    solveBtn.disabled = false;
    solveBtn.classList.remove('is-loading');
    solveBtn.removeAttribute('aria-busy');
  }
};

/* ---------------- A→B 路径求解（起点 A 转到终点 B） ----------------
 * 与桌面版 ABPathSolver 同原理：构造虚拟状态 V = B⁻¹·A，求 V 的逆序列，
 * 作用于 A 即得到 B（min2phase 直接求近最优解，≤21 步）。
 */
let pointA = null;   // { fc, snap }
let pointB = null;

const abLabel = p => (p ? p.fc.slice(0, 3) + '…' + p.fc.slice(-3) : '未设');
function renderABStatus() {
  const el = document.getElementById('fill-ab-status');
  if (!el) return;
  const bt = pointB ? (pointB.target || pointB.fc) : null;
  const unk = bt ? (bt.match(/\?/g) || []).length : 0;
  const bTxt = bt ? (unk ? abLabel({ fc: bt }) + ` · 约束态（${unk} 格未知）` : abLabel(pointB) + ' · 点状态') : '未设';
  el.textContent = `A：${pointA ? abLabel(pointA) : '未设'} · B：${bTxt}`;
}

function setABPoint(which) {
  const fc = faceletsFromModel();
  if (fc.includes('?')) { setStatus('当前状态读取失败（贴纸颜色异常）'); return; }
  const rec = { fc, snap: snapshotCube(), target: fc };
  if (which === 'A') pointA = rec; else pointB = rec;
  console.log('[ab] 设' + which + ': ' + fc.slice(0, 6) + '  A=' + (pointA ? pointA.fc.slice(0, 6) : '-') + '  B=' + (pointB ? pointB.fc.slice(0, 6) : '-'));
  renderABStatus();
  setStatus(`已记录${which === 'A' ? '起点 A' : '终点 B'}：${abLabel(rec)}`);
  toast(`已设为${which === 'A' ? '起点 A' : '终点 B'}`);
}

const abAmt = t => (t.includes('2') ? 2 : (t.includes("'") ? 3 : 1));
/** 相邻同面合并：X X' 抵消、X X → X2、X2 X → X' */
function abSimplify(seq) {
  const out = [];
  for (const m of seq) {
    const f = m[0], a = abAmt(m);
    if (out.length && out[out.length - 1][0] === f) {
      const total = (abAmt(out.pop()) + a) % 4;
      if (total === 1) out.push(f);
      else if (total === 2) out.push(f + '2');
      else if (total === 3) out.push(f + "'");
      continue;
    }
    out.push(m);
  }
  return out;
}
function abInvert(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    out.push(m.includes('2') ? m : (m.includes("'") ? m[0] : m + "'"));
  }
  return out;
}
const abParse = s => (s.match(/[URFDLBMES][2']?/g) || []);

async function solveAB() {
  if (busy || solving) return;
  if (!pointA || !pointB) { setStatus('请先「设 A 态」和「设 B 态」'); toast('先设置 A 和 B'); return; }
  if (pointA.fc === pointB.fc) { setStatus('A 与 B 相同，无需转动'); toast('A 与 B 相同'); return; }
  if (isDemoActive()) { toast('演示进行中，请先点 ⏹ 终止'); return; }
  if ((pointB.target || pointB.fc).includes('?')) { return solveABPartialFlow(); }
  solving = true;
  try {
    console.log('[ab] solveAB: A=' + (pointA.fc || '').slice(0, 6) + ' B=' + (pointB.fc || '').slice(0, 6));
    setStatus('求解 A→B 中…（虚拟状态 V = B⁻¹·A）');
    const sol = await solveInWorker(pointA.fc, 30000, pointB.fc);
    if (sol.startsWith('Error')) { setStatus('A→B 求解失败：' + sol); return; }
    const moves = abSimplify(abParse(sol));
    if (!moves.length) { setStatus('A 与 B 相同，无需转动'); return; }

    // 回放校验：把 A 载入并执行 moves，结果应等于 B（校验后恢复现场）
    const keepSnap = snapshotCube();
    const keepHistory = history.slice();
    const keepPainted = painted;
    let ok = false;
    try {
      loadFacelets(pointA.fc);
      moves.forEach(applyMoveInstant);
      ok = faceletsFromModel() === pointB.fc;
    } catch (e) { ok = false; }
    restoreSnapshot(keepSnap);
    history.length = 0; history.push(...keepHistory);
    painted = keepPainted;

    solSet = [{ key: 'ab', name: 'A→B' + (ok ? ' ✓' : ' ✗'), moves }];
    solBase = pointA.rawFc || pointA.fc;
    solBaseSnap = pointA.snap;
    solFrameQuat = pointA.frame || centerFrameQuat();
    currentSolIdx = 0;
    renderSolutions();
    updatePlayerUI();
    setStatus(`A→B：${moves.length} 步${ok ? '（回放校验通过）' : '（回放校验失败，请检查 A/B）'} —— 点 1 或「演示」播放`);
    toast(ok ? 'A→B 解法已生成' : 'A→B 校验失败');
  } finally {
    solving = false;
  }
}

/** A → 部分 B（点到群）流程：调用 Worker，再回放校验（B 的灰格不比较） */
async function solveABPartialFlow() {
  if (busy || solving) return;
  const target = pointB.target || pointB.fc;
  const verr = validateBConstraint(target);
  if (verr) { setStatus('B 约束不合法：' + verr); toast('B 约束不合法'); return; }
  if (isDemoActive()) { toast('演示进行中，请先点 ⏹ 终止'); return; }
  solving = true;
  try {
    const unknownCount = (target.match(/\?/g) || []).length;
    setStatus('求解 A→部分 B 中…（点到群：' + unknownCount + ' 个不确定色块）');
    const r = await solveABPartialInWorker(pointA.fc, target, 180000);
    if (!r || !r.ok) {
      setStatus('A→部分 B 求解失败：' + (r && r.err ? r.err : '未知错误'));
      toast('A→部分 B 求解失败');
      return;
    }
    const moves = abSimplify(abParse((r.moves || []).join(' ')));
    const keepSnap = snapshotCube();
    const keepHistory = history.slice();
    const keepPainted = painted;
    let ok = false;
    try {
      loadFacelets(pointA.fc);
      moves.forEach(applyMoveInstant);
      const got = faceletsFromModel();
      ok = true;
      for (let i = 0; i < 54; i++) if (target[i] !== '?' && target[i] !== got[i]) { ok = false; break; }
    } catch (e) { ok = false; }
    restoreSnapshot(keepSnap);
    history.length = 0; history.push(...keepHistory);
    painted = keepPainted;

    solSet = [{ key: 'ab-partial', name: 'A→B约束' + (ok ? ' ✓' : ' ✗') + '（' + unknownCount + '未知）', moves }];
    solBase = pointA.rawFc || pointA.fc;
    solBaseSnap = pointA.snap;
    solFrameQuat = pointA.frame || centerFrameQuat();
    currentSolIdx = 0;
    renderSolutions();
    updatePlayerUI();
    setStatus(`A→部分 B：${moves.length} 步（${r.solver || ''}，${r.ms || 0} ms，${unknownCount} 个未知色块）${ok ? ' · 回放校验通过' : ' · 回放校验失败'}`);
    toast(ok ? 'A→部分 B 解法已生成' : 'A→部分 B 校验失败');
  } finally {
    solving = false;
  }
}

const mirrorColorRow = document.getElementById('mirror-color-row');
const mirrorColorInput = document.getElementById('mirror-color');
const themeStdBtn = document.getElementById('theme-std');
const themeHalfBtn = document.getElementById('theme-half');

// 两套配色预设：标准 / 半亮（黄、绿、橙提亮改善对比，红蓝白保持平衡）
const THEMES = {
  std:  { sat: 1.00, light: 1.00, per: {} },
  half: { sat: 0.88, light: 1.00, per: { D: 1.22, B: 1.18, R: 1.12, U: 1.04, F: 1.00, L: 1.00 } },
};
let themePer = {};
function applyTheme(name) {
  const t = THEMES[name] || THEMES.std;
  satAdj = t.sat;
  lightAdj = t.light;
  themePer = t.per || {};
  applyColorTuning();
  if (themeStdBtn) themeStdBtn.classList.toggle('on', name === 'std');
  if (themeHalfBtn) themeHalfBtn.classList.toggle('on', name === 'half');
  if (themeStdBtn) themeStdBtn.setAttribute('aria-pressed', String(name === 'std'));
  if (themeHalfBtn) themeHalfBtn.setAttribute('aria-pressed', String(name === 'half'));
  try { localStorage.setItem('cube-web.theme', name); } catch (e) { /* ignore */ }
}
if (themeStdBtn) themeStdBtn.onclick = () => applyTheme('std');
if (themeHalfBtn) themeHalfBtn.onclick = () => applyTheme('half');
const mirrorOverlay = document.getElementById('mirror-overlay');

// 模型切换：视图右上角的悬浮按钮
if (mirrorOverlay) {
  mirrorOverlay.onclick = () => {
    if (fillOpen) return;
    if (busy) return;
    if (isDemoActive()) { toast('演示进行中，请先点 ⏹ 终止再切换模型'); return; }
    mirrorMode = !mirrorMode;
    rebuildBodies();
    mirrorOverlay.classList.toggle('on', mirrorMode);
    mirrorOverlay.setAttribute('aria-pressed', String(mirrorMode));
    mirrorOverlay.textContent = mirrorMode ? '普通模型' : '镜面模型';
    if (mirrorColorRow) mirrorColorRow.style.display = mirrorMode ? '' : 'none';
    setStatus(mirrorMode ? '已切换：镜面魔方（右上角可调颜色）' : '已切换：普通魔方');
  };
}

// 调色盘：只改镜面材质 mirrorMat，普通魔方的贴纸材质是各自独立的，不受影响
if (mirrorColorInput) {
  mirrorColorInput.addEventListener('input', e => {
    mirrorMat.color.set(e.target.value);
  });
}

/* ---------------- 填色：十字展开图 ---------------- */
const PAINT_FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
const PAINT_LABEL = { U: '白', R: '橙', F: '蓝', D: '黄', L: '红', B: '绿' };
const LOCAL_AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

const fillOverlay = document.getElementById('fill-overlay');
const fillPalette = document.getElementById('fill-palette');
const fillMsgEl = document.getElementById('fill-msg');
const paintBtn = document.getElementById('paint');
const fillFrameEl = fillOverlay.querySelector('.fill-frame');
const glassEdgeMapEl = document.getElementById('glass-edge-map');
const glassEdgeDisplaceEl = document.getElementById('glass-edge-displace');
let glassRefractionKey = '';

let paint = null;          // 当前填色草稿 { U:[9], R:[9], ... }，值可为 '?' = 未知
let brush = 'U';           // 当前笔刷颜色（面字母；'?' = 灰）
let fillOpen = false;
let fillBackup = null;
const FILL_SWATCH_ORDER = [['U', '白'], ['D', '黄'], ['F', '蓝'], ['B', '绿'], ['R', '橙'], ['L', '红'], ['?', '灰']];
// 取色键的字面色（独立于主题调色/COL；QQ/X5 的强制暗色会把纯 CSS 白键做灰，
// 所以每个键另带一个自绘 SVG <img> 色环，合成器反色管线对 <img> 会做二次校正）。
const FILL_SWATCH_HEX = { U: '#ffffff', D: '#ffd400', F: '#2f6fd0', B: '#1fa35a', R: '#ff7a1a', L: '#d92f2f', '?': '#808080' };

/**
 * 生成圆角玻璃的折射位移图（R=水平、G=垂直）。中心中性，越靠边/角越向内部采样，
 * 形成倒角玻璃把背景从边缘“折进来”的效果。只在 Chromium/Edge 生效；图按面板尺寸缓存。
 */
function updateGlassRefractionMap() {
  if (!fillOpen || !fillFrameEl || !glassEdgeMapEl || !glassEdgeDisplaceEl) return;
  // offsetWidth/Height 是不含弹入缩放 transform 的布局尺寸。
  const w = fillFrameEl.offsetWidth, h = fillFrameEl.offsetHeight;
  if (w < 8 || h < 8) return;
  const key = w + 'x' + h;
  if (key === glassRefractionKey) return;
  const mw = Math.max(96, Math.round(w / 2)), mh = Math.max(96, Math.round(h / 2));
  const c = document.createElement('canvas');
  c.width = mw; c.height = mh;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(mw, mh);
  const d = img.data;
  for (let j = 0; j < mh; j++) {
    const ny = ((j + 0.5) / mh) * 2 - 1;
    for (let i = 0; i < mw; i++) {
      const nx = ((i + 0.5) / mw) * 2 - 1;
      // 超椭圆等值线贴合圆角矩形；中心较平，边缘与角逐渐增强，中心不发生位移。
      const q = Math.pow(Math.pow(Math.abs(nx), 6) + Math.pow(Math.abs(ny), 6), 1 / 6);
      const t = Math.pow(Math.min(1, q), 2.2);
      const k = (j * mw + i) * 4;
      d[k] = 127.5 - nx * t * 127.5;
      d[k + 1] = 127.5 - ny * t * 127.5;
      d[k + 2] = 128;
      d[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  glassEdgeMapEl.setAttribute('href', c.toDataURL('image/png'));
  glassEdgeDisplaceEl.setAttribute('scale', String(Math.max(20, Math.min(46, Math.min(w, h) * 0.042))));
  fillFrameEl.classList.add('glass-refract');
  glassRefractionKey = key;
}
if (typeof ResizeObserver === 'function' && fillFrameEl) {
  new ResizeObserver(() => { if (fillOpen) requestAnimationFrame(updateGlassRefractionMap); }).observe(fillFrameEl);
}

function solvedPaint() {
  const o = {};
  PAINT_FACES.forEach(f => { o[f] = Array(9).fill(f); });
  return o;
}

/** 展开图格子 -> [世界格点, 世界法向] */
function cellToPosDir(face, r, c) {
  switch (face) {
    case 'F': return [[c - 1, 1 - r, 1], [0, 0, 1]];
    case 'B': return [[1 - c, 1 - r, -1], [0, 0, -1]];
    case 'R': return [[1, 1 - r, 1 - c], [1, 0, 0]];
    case 'L': return [[-1, 1 - r, c - 1], [-1, 0, 0]];
    case 'U': return [[c - 1, 1, r - 1], [0, 1, 0]];
    case 'D': return [[c - 1, -1, 1 - r], [0, -1, 0]];
  }
  return null;
}

/** 该方块上朝向世界方向 d 的那个局部面（0..5，顺序 +x,-x,+y,-y,+z,-z） */
function localFaceForDir(c, d) {
  for (let i = 0; i < 6; i++) {
    const v = new THREE.Vector3(...LOCAL_AXES[i]).applyQuaternion(c.node.quaternion);
    if (Math.round(v.x) === d[0] && Math.round(v.y) === d[1] && Math.round(v.z) === d[2]) return i;
  }
  return -1;
}

function hexOf(k) { return '#' + COL[k].toString(16).padStart(6, '0'); }

/** 颜色值 -> 面字母（供求解器使用）；不认识的颜色返回 '?' */
function colorLetterOf(v) {
  for (const k of PAINT_FACES) if (COL[k] === v) return k;
  return '?';
}

/** 把 54 字符状态写回模型：先把所有块复位到已还原，再按颜色改贴纸 */
function applyFaceletsToModel(fc, showUnknown = false) {
  for (let fi = 0; fi < PAINT_FACES.length; fi++) {
    const face = PAINT_FACES[fi];
    for (let i = 0; i < 9; i++) {
      const letter = fc[fi * 9 + i];
      if (!letter) continue;
      if (letter === '?' && !showUnknown) continue;
      const pd = cellToPosDir(face, Math.floor(i / 3), i % 3);
      if (!pd) continue;
      const [pos, dir] = pd;
      const c = cubies.find(k => k.pos[0] === pos[0] && k.pos[1] === pos[1] && k.pos[2] === pos[2]);
      if (!c) continue;
      const li = localFaceForDir(c, dir);
      if (li < 0) continue;
      c.stickers[li] = letter;
      if (c.body && c.body.material && c.body.material[li] && c.body.material[li].color) {
        c.body.material[li].color.set(letter === '?' ? 0x808080 : (COL[letter] !== undefined ? COL[letter] : COL.inner));
      }
    }
  }
}

/** 给当前魔方拍快照（位置 / 朝向 / 贴纸），镜面模式也能精确还原 */
function snapshotCube() {
  return cubies.map(c => ({
    c, pos: c.pos.slice(), q: c.node.quaternion.clone(), stickers: c.stickers.slice(),
  }));
}

/** 恢复到快照状态 */
function restoreSnapshot(snap) {
  if (!snap) return;
  snap.forEach(s => {
    s.c.pos = s.pos.slice();
    s.c.node.quaternion.copy(s.q);
    s.c.stickers = s.stickers.slice();
    placeNode(s.c);
    if (mirrorMode) updateMirrorBody(s.c);
    if (s.c.body && Array.isArray(s.c.body.material)) {
      s.c.stickers.forEach((k, i) => {
        const m = s.c.body.material[i];
        if (m && m.color) m.color.set(k === '?' ? 0x808080 : (k === 'inner' ? COL.inner : (COL[k] !== undefined ? COL[k] : COL.inner)));
      });
    }
  });
}

/** 载入任意状态：原位复位成已还原（保留 cubies 对象，避免外部快照失效）→ 写入颜色 */
function loadFacelets(fc) {
  cubies.forEach(c => {
    c.pos = [c.home[0], c.home[1], c.home[2]];
    c.node.quaternion.identity();
    c.stickers = initStickers(c.home);
    // 普通模式把 body 的 6 个材质颜色恢复成初始（镜面模式是单材质，跳过）
    if (c.body && Array.isArray(c.body.material)) {
      for (let i = 0; i < 6; i++) {
        const k = c.stickers[i];
        const m = c.body.material[i];
        if (m && m.color) m.color.set(k === 'inner' ? COL.inner : (COL[k] !== undefined ? COL[k] : COL.inner));
      }
    }
    placeNode(c);
    if (mirrorMode) updateMirrorBody(c);
  });
  applyFaceletsToModel(fc);
  history.length = 0;
  painted = false;
}

/* ---------------- 全局提示条 ---------------- */
const toastEl = document.getElementById('toast');
let toastTimer = null;
function toast(text, ms = 1600) {
  if (!toastEl) return;
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}
/** 从当前 3D 模型导出 54 字符状态串（顺序 U,R,F,D,L,B，每面行优先，与 min2phase 一致） */
function faceletsFromModel() {
  const out = [];
  for (const face of PAINT_FACES) {
    for (let i = 0; i < 9; i++) {
      const pd = cellToPosDir(face, Math.floor(i / 3), i % 3);
      if (!pd) { out.push('?'); continue; }
      const [pos, dir] = pd;
      const c = cubies.find(k => k.pos[0] === pos[0] && k.pos[1] === pos[1] && k.pos[2] === pos[2]);
      const li = c ? localFaceForDir(c, dir) : -1;
      const k = c && li >= 0 ? c.stickers[li] : 'inner';
      out.push(k === 'inner' ? '?' : k);
    }
  }
  return out.join('');
}

/* ---------------- 中心块坐标系：E/M/S 会移动中心块，U/F/R 必须继续以中心色为准 ---------------- */
const CENTER_NORMALS = {
  U: [0, 1, 0], R: [1, 0, 0], F: [0, 0, 1],
  D: [0, -1, 0], L: [-1, 0, 0], B: [0, 0, -1],
};
function _normalLetter(v) {
  const ax = Math.abs(v.x), ay = Math.abs(v.y), az = Math.abs(v.z);
  if (ax >= ay && ax >= az) return v.x >= 0 ? 'R' : 'L';
  if (ay >= az) return v.y >= 0 ? 'U' : 'D';
  return v.z >= 0 ? 'F' : 'B';
}
/** 当前中心布局对应的“整立方旋转补偿”四元数：应用到状态后中心回到标准布局；非法中心布局返回 null。 */
function centerFrameQuat(fc = faceletsFromModel()) {
  const cs = PAINT_FACES.map((_, i) => fc[i * 9 + 4]);   // 各位置上的中心色
  for (const c of cs) if (!CENTER_NORMALS[c]) return null;
  // 物理 +x/+y/+z 位置依次是 R/U/F。把这三个位置上的中心色送还各自的 home 方向。
  const vx = new THREE.Vector3(...CENTER_NORMALS[cs[1]]);
  const vy = new THREE.Vector3(...CENTER_NORMALS[cs[0]]);
  const vz = new THREE.Vector3(...CENTER_NORMALS[cs[2]]);
  const m = new THREE.Matrix4().makeBasis(vx, vy, vz);
  if (Math.abs(m.determinant() - 1) > 1e-5) return null;
  const q = new THREE.Quaternion().setFromRotationMatrix(m).normalize();
  for (let i = 0; i < 6; i++) {
    const n = new THREE.Vector3(...CENTER_NORMALS[PAINT_FACES[i]]).applyQuaternion(q);
    if (_normalLetter(n) !== cs[i]) return null;
  }
  return q;
}
/** 54 个 facelet 的 (格点, 法向) → 下标查表；用于在“副本”上做整立方坐标变换。 */
const FACELET_PD_INDEX = (() => {
  const m = new Map();
  PAINT_FACES.forEach((face, fi) => {
    for (let k = 0; k < 9; k++) {
      const pd = cellToPosDir(face, Math.floor(k / 3), k % 3);
      m.set(pd[0].join(',') + '|' + pd[1].join(','), fi * 9 + k);
    }
  });
  return m;
})();

/** 返回把整个状态旋转 q（current → canonical）后的 54 格副本，不修改模型。 */
function rotateFaceletsByQuat(fc, q) {
  if (!fc || fc.length !== 54 || !q) return null;
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const fi = Math.floor(i / 9), k = i % 9;
    const pd = cellToPosDir(PAINT_FACES[fi], Math.floor(k / 3), k % 3);
    const p = new THREE.Vector3(pd[0][0], pd[0][1], pd[0][2]).applyQuaternion(q);
    const d = new THREE.Vector3(pd[1][0], pd[1][1], pd[1][2]).applyQuaternion(q);
    const key = [Math.round(p.x), Math.round(p.y), Math.round(p.z)].join(',') + '|' +
      [Math.round(d.x), Math.round(d.y), Math.round(d.z)].join(',');
    const j = FACELET_PD_INDEX.get(key);
    if (j === undefined) return null;
    out[j] = fc[i];
  }
  return out.join('');
}

/**
 * 把中心坐标（当前中心颜色定义的 U/F/R…）的公式 token 转成物理层的 token。
 * q 是 centerFrameQuat()（current → canonical）；即把标准动作共轭 q⁻¹ · T · q。
 * 例：M 后白中心到了前面，此时逻辑 U 会映射为物理 F。
 */
function resolveTokenToPhysical(tok, q) {
  if (!tok || !q) return tok;
  if (Math.abs(q.w) >= 1 - 1e-7) return tok;
  const base = tok[0];
  if (!AXIS[base]) return tok;
  const ai = AXIS[base] === 'x' ? 0 : (AXIS[base] === 'y' ? 1 : 2);
  const n = new THREE.Vector3(ai === 0 ? 1 : 0, ai === 1 ? 1 : 0, ai === 2 ? 1 : 0)
    .applyQuaternion(q.clone().invert());
  const comps = [n.x, n.y, n.z];
  let ai2 = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(comps[i]) > Math.abs(comps[ai2])) ai2 = i;
  const neg = comps[ai2] < 0;
  const amt = tok.includes('2') ? 2 : (tok.includes("'") ? 3 : 1);
  let outBase;
  if (base === 'E' || base === 'M' || base === 'S') {
    outBase = ai2 === 0 ? 'M' : (ai2 === 1 ? 'E' : 'S');
  } else {
    const l = LAYER[base] * (neg ? -1 : 1);
    if (ai2 === 0) outBase = l > 0 ? 'R' : 'L';
    else if (ai2 === 1) outBase = l > 0 ? 'U' : 'D';
    else outBase = l > 0 ? 'F' : 'B';
  }
  let r = ((neg ? -1 : 1) * SIGN[base] * amt) % 4;
  if (r < 0) r += 4;
  const amt2 = SIGN[outBase] === 1 ? r : (4 - r) % 4;
  if (amt2 === 0) return tok;
  return outBase + (amt2 === 1 ? '' : (amt2 === 2 ? '2' : "'"));
}
/** 演示前按中心色校准视角：正对蓝色面、白色面在上、红色面在左侧；中心异常返回 null。 */
function centerViewQuat() {
  const frame = centerFrameQuat();
  if (!frame) return null;
  // root.quaternion = INITIAL_QUAT * frame ⇒ 当前中心色映射到初始视角里“蓝前/白上/红左”的位置。
  return INITIAL_QUAT.clone().multiply(frame).normalize();
}

/* ---- 填色合法性：每色 9 格 + 角/棱块组合必须是魔方上真实存在的 ---- */
/** 按格点收集每个小块的贴纸颜色：角块 3 张、棱块 2 张 */
function piecesOf(p) {
  const byPos = new Map();
  PAINT_FACES.forEach(face => {
    for (let i = 0; i < 9; i++) {
      const pd = cellToPosDir(face, Math.floor(i / 3), i % 3);
      if (!pd) continue;
      const key = pd[0].join(',');
      if (!byPos.has(key)) byPos.set(key, []);
      byPos.get(key).push(p[face][i]);
    }
  });
  const corners = [], edges = [];
  byPos.forEach((colors, key) => {
    const nz = key.split(',').filter(v => v !== '0').length;
    const sig = colors.slice().sort().join('');
    if (nz === 3) corners.push(sig);
    else if (nz === 2) edges.push(sig);
  });
  return { corners: corners.sort(), edges: edges.sort() };
}

const SOLVED_PIECES = piecesOf(solvedPaint());

/* ---- B 约束（灰 = 不确定）：整块规则，对应桌面 validateBConstraint ---- */
const AB_CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const AB_EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const AB_C_COLORS = AB_CORNER_FACELET.map(a => a.map(i => Math.floor(i / 9)));
const AB_E_COLORS = AB_EDGE_FACELET.map(a => a.map(i => Math.floor(i / 9)));

function targetToPaint(t) {
  const o = {};
  PAINT_FACES.forEach((f, fi) => { o[f] = t.slice(fi * 9, fi * 9 + 9).split(''); });
  return o;
}
function paintToTarget(p) {
  return PAINT_FACES.map(f => p[f].join('')).join('');
}

/** B 约束严格校验（与桌面 validateBConstraint 一致）；合法返回 null，否则返回原因串 */
function validateBConstraint(target) {
  if (typeof target !== 'string' || target.length !== 54) return 'B 约束长度必须是 54';
  const t = new Array(54);
  for (let i = 0; i < 54; i++) {
    const ch = target[i];
    if (ch === '?') { t[i] = -1; continue; }
    const k = PAINT_FACES.indexOf(ch);
    if (k < 0) return '存在非法颜色：' + ch;
    t[i] = k;
  }
  for (let f = 0; f < 6; f++) {
    const c = t[4 + f * 9];
    if (c === -1) return '中心块不能是灰色（中心色用来确定颜色命名）';
    if (c !== f) return '中心块颜色非法或重复';
  }
  const cdet = new Array(8).fill(false);
  for (let c = 0; c < 8; c++) {
    let unk = 0;
    for (let k = 0; k < 3; k++) if (t[AB_CORNER_FACELET[c][k]] === -1) unk++;
    if (unk > 0 && unk < 3) return '角块 #' + c + ' 只有部分格子灰色（请整块涂灰）';
    cdet[c] = unk === 0;
  }
  const edet = new Array(12).fill(false);
  for (let e = 0; e < 12; e++) {
    let unk = 0;
    for (let k = 0; k < 2; k++) if (t[AB_EDGE_FACELET[e][k]] === -1) unk++;
    if (unk > 0 && unk < 2) return '棱块 #' + e + ' 只有部分格子灰色（请整块涂灰）';
    edet[e] = unk === 0;
  }
  let nknown = 0;
  const cs = new Array(8).fill(false), es = new Array(12).fill(false);
  for (let c = 0; c < 8; c++) {
    if (!cdet[c]) continue;
    nknown++;
    let found = null;
    for (let ori = 0; ori < 3 && !found; ori++) {
      for (let j = 0; j < 8; j++) {
        if (t[AB_CORNER_FACELET[c][ori]] === AB_C_COLORS[j][0]
            && t[AB_CORNER_FACELET[c][(ori + 1) % 3]] === AB_C_COLORS[j][1]
            && t[AB_CORNER_FACELET[c][(ori + 2) % 3]] === AB_C_COLORS[j][2]) {
          found = { piece: j, ori };
          break;
        }
      }
    }
    if (!found) return '角块 #' + c + ' 的颜色组合不是真实存在的角块';
    if (cs[found.piece]) return '同一个角块在 B 里出现了两次';
    cs[found.piece] = true;
  }
  for (let e = 0; e < 12; e++) {
    if (!edet[e]) continue;
    nknown++;
    let found = null;
    for (let j = 0; j < 12; j++) {
      if (t[AB_EDGE_FACELET[e][0]] === AB_E_COLORS[j][0]
          && t[AB_EDGE_FACELET[e][1]] === AB_E_COLORS[j][1]) { found = { piece: j, ori: 0 }; break; }
      if (t[AB_EDGE_FACELET[e][0]] === AB_E_COLORS[j][1]
          && t[AB_EDGE_FACELET[e][1]] === AB_E_COLORS[j][0]) { found = { piece: j, ori: 1 }; break; }
    }
    if (!found) return '棱块 #' + e + ' 的颜色组合不是真实存在的棱块';
    if (es[found.piece]) return '同一个棱块在 B 里出现了两次';
    es[found.piece] = true;
  }
  if (nknown === 0) return '至少要确定一块（不能全是灰色）';
  return null;
}

/** 返回不合法原因；合法返回 null */
function validatePaint() {
  const cnt = {};
  PAINT_FACES.forEach(f => paint[f].forEach(k => { cnt[k] = (cnt[k] || 0) + 1; }));
  const bad = PAINT_FACES.filter(f => (cnt[f] || 0) !== 9);
  if (bad.length) {
    return '填色不合法：每种颜色必须正好 9 格（' +
      bad.map(f => PAINT_LABEL[f] + ' ' + (cnt[f] || 0) + '/9').join('，') + '）';
  }
  const now = piecesOf(paint);
  if (now.corners.join('|') !== SOLVED_PIECES.corners.join('|')) {
    return '填色不合法：出现了魔方上不存在的角块';
  }
  if (now.edges.join('|') !== SOLVED_PIECES.edges.join('|')) {
    return '填色不合法：出现了魔方上不存在的棱块';
  }
  return null;
}

/* ==================== 新填色工作区（3D 直接填色 + A/B） ==================== */

function fillBrushName() { return brush === '?' ? '灰' : PAINT_LABEL[brush]; }

function refreshFillPalette() {
  if (!fillPalette) return;
  fillPalette.querySelectorAll('.fill-sw').forEach(b => {
    const k = b.dataset.color;
    b.classList.toggle('sel', k === brush);
    b.setAttribute('aria-pressed', k === brush ? 'true' : 'false');
  });
}

function fillMessage(text, bad = false) {
  if (!fillMsgEl) return;
  fillMsgEl.textContent = text;
  fillMsgEl.classList.toggle('bad', !!bad);
}

/** 每次涂色后实时跑一遍视觉校验并显示在绿区（只提示，不阻止继续修改）。 */
function fillCurrentStateMessage(prefix = '') {
  if (!paint) return;
  const t = paintToTarget(paint);
  const unk = (t.match(/\?/g) || []).length;
  const frame = centerFrameQuat();
  const tCanon = frame ? rotateFaceletsByQuat(t, frame) : null;
  let text, bad = false;
  if (unk) {
    const err = validateBConstraint(tCanon || t);
    if (err) { text = err; bad = true; }
    else text = '约束态草稿：' + unk + ' 格灰色未知（都是整块）。「设 B 态」会保存为约束态 B；设 A 态/应用到模型不可用。';
  } else {
    const err = validatePaint();
    if (err) { text = err; bad = true; }
    else text = '完整合法状态：可设 A 态、设 B 态（点状态）或应用到模型。';
  }
  fillMessage((prefix ? prefix + ' · ' : '') + text, bad);
}

function renderFillDraftToModel() {
  if (!paint) return;
  applyFaceletsToModel(paintToTarget(paint), true);   // '?' 显示为灰，便于直接看 B 约束
}

/** 3D 模型命中 → 改一个贴纸的草稿颜色。只改草稿和预览，不动 history/solSet。 */
function paintAtClientPoint(clientX, clientY) {
  if (!fillOpen || !paint || solving) return false;
  const idx = pickFaceletAt(clientX, clientY);
  if (idx < 0) return false;
  const local = idx % 9;
  if (local === 4) { fillMessage('中心块固定，不能填色。', true); return true; }
  paint[PAINT_FACES[Math.floor(idx / 9)]][local] = brush;
  renderFillDraftToModel();
  fillCurrentStateMessage('已选：' + fillBrushName());
  return true;
}

function buildFillPalette() {
  if (!fillPalette) return;
  fillPalette.innerHTML = '';
  FILL_SWATCH_ORDER.forEach(([k, label]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fill-sw' + (k === '?' ? ' fill-sw-gray' : '');
    b.dataset.color = k;
    b.title = label;
    b.setAttribute('aria-label', label + '色');
    const img = document.createElement('img');
    img.className = 'fill-sw-img';
    img.alt = '';
    img.draggable = false;
    img.setAttribute('aria-hidden', 'true');
    img.src = 'data:image/svg+xml,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="' + FILL_SWATCH_HEX[k] + '"/></svg>');
    b.appendChild(img);
    if (k === '?') {
      const q = document.createElement('span');
      q.className = 'fill-sw-q';
      q.textContent = '?';
      b.appendChild(q);
    }
    b.onclick = () => {
      if (!fillOpen || solving) return;
      brush = k;
      refreshFillPalette();
      fillCurrentStateMessage('已选：' + label);
    };
    fillPalette.appendChild(b);
  });
  refreshFillPalette();
}

function openFillMode() {
  if (fillOpen || busy || solving) return;
  if (isDemoActive()) { toast('演示进行中，请先点 ⏹ 终止再填色'); return; }
  if (mirrorMode) { toast('请先切回普通模型再填色'); setStatus('请先切回普通模型再填色'); return; }
  if (!centerFrameQuat()) { setStatus('中心块颜色布局异常，无法进入填色'); return; }
  const fc = faceletsFromModel();
  if (fc.includes('?')) { setStatus('当前状态读取失败（贴纸颜色异常）'); return; }
  fillBackup = {
    snap: snapshotCube(),
    history: history.slice(),
    painted, solutionText,
    solutionValue: solutionEl.value,
    solSet, solBase, solBaseSnap, solFrameQuat, currentSolIdx,
    brush,
  };
  paint = targetToPaint(fc);
  brush = 'U';
  fillOpen = true;
  document.body.classList.add('fill-mode');
  fillOverlay.classList.remove('hidden');
  fillOverlay.setAttribute('aria-hidden', 'false');
  updateGlassRefractionMap();
  refreshFillPalette();
  fillCurrentStateMessage('已进入填色 · 点模型贴纸改色');
  setStatus('填色模式：选颜色后点 3D 模型贴纸；拖动模型可旋转视角。');
}

/** restore=true 丢弃草稿并回到进入前（包括模型、历史、解法列表等）。 */
function closeFillMode(restore = true) {
  if (!fillOpen) return false;
  const b = fillBackup;
  fillOpen = false;
  document.body.classList.remove('fill-mode');
  fillOverlay.classList.add('hidden');
  fillOverlay.setAttribute('aria-hidden', 'true');
  fillBackup = null;
  paint = null;
  if (restore && b) {
    restoreSnapshot(b.snap);
    history.length = 0; history.push(...b.history);
    painted = b.painted;
    solutionText = b.solutionText;
    solutionEl.value = b.solutionValue;
    solSet = b.solSet; solBase = b.solBase; solBaseSnap = b.solBaseSnap; solFrameQuat = b.solFrameQuat; currentSolIdx = b.currentSolIdx;
    brush = b.brush || 'U';
    renderSolutions();
    updatePlayerUI();
    renderABStatus();
  }
  return true;
}

/** 设 A 态 必须是完整合法状态（不能有灰）；设 B 态 自动按灰格判定点状态/约束态。 */
function fillSetPoint(which) {
  if (!fillOpen || solving) return;
  const t = paintToTarget(paint);
  const unk = (t.match(/\?/g) || []).length;
  const frame = centerFrameQuat();
  const tCanon = frame ? rotateFaceletsByQuat(t, frame) : null;
  if (!tCanon) { fillMessage('中心块颜色布局异常，无法确定 U/F/R 基准。', true); return; }
  if (which === 'A') {
    if (unk) { fillMessage('不能设 A 态：当前还有 ' + unk + ' 格灰色未知色块。设 A 态必须是无灰的完整状态。', true); return; }
    const err = validatePaint();
    if (err) { fillMessage('不能设 A 态：' + err, true); return; }
    pointA = { fc: tCanon, target: tCanon, rawFc: t, frame, snap: snapshotCube() };
    renderABStatus();
    setStatus('已设 A 态（完整状态）');
    fillMessage('已设 A 态：完整状态。');
    console.log('[fill] set A: ' + t.slice(0, 9) + '…');
    return;
  }
  // ===== 设 B 态：有灰 → 约束态；无灰 → 点状态 =====
  if (unk) {
    const err = validateBConstraint(tCanon);
    if (err) { fillMessage('不能设 B 态：' + err, true); return; }
    pointB = { fc: tCanon, target: tCanon, rawFc: t, frame, snap: snapshotCube() };
    renderABStatus();
    setStatus('已设 B 态：约束态（' + unk + ' 格灰色未知）');
    fillMessage('已设 B 态：约束态（' + unk + ' 格灰色未知，整块）。');
    console.log('[fill] set B: constraint, unknown=' + unk);
  } else {
    const err = validatePaint();
    if (err) { fillMessage('不能设 B 态：' + err, true); return; }
    pointB = { fc: tCanon, target: tCanon, rawFc: t, frame, snap: snapshotCube() };
    renderABStatus();
    setStatus('已设 B 态：点状态（完整状态）');
    fillMessage('已设 B 态：点状态（完整状态）。');
    console.log('[fill] set B: point');
  }
}

/** 应用到模型：必须是完整合法状态（灰格只能用于 B 约束）。 */
function fillApplyToModel() {
  if (!fillOpen || solving) return;
  const t = paintToTarget(paint);
  const unk = (t.match(/\?/g) || []).length;
  if (unk) { fillMessage('不能应用：当前还有 ' + unk + ' 格灰色未知色块。灰色只用于「设 B 态」约束态。', true); return; }
  const err = validatePaint();
  if (err) { fillMessage('不能应用：' + err, true); return; }
  applyFaceletsToModel(t, false);
  history.length = 0;
  painted = true;
  solutionText = '';
  solutionEl.value = '';
  solSet = []; solBase = ''; solBaseSnap = null; solFrameQuat = null; currentSolIdx = -1;
  playerStop(false);
  renderSolutions();
  updatePlayerUI();
  closeFillMode(false);                   // 已提交：不恢复旧快照
  setStatus('已把填色应用到模型（可重新求解）；可再点「填色」继续修改。');
  toast('填色已应用到模型');
}

/** 从填色工作区求 A→B；成功后退出填色，把新解法留在原播放面板。 */
async function fillSolveAB() {
  if (solving) return;
  if (!pointA || !pointB) { fillMessage('请先「设 A 态」和「设 B 态」再求 A→B。', true); return; }
  const before = solSet;
  fillMessage('正在求 A→B 解法…', false);
  await solveAB();
  if (solSet !== before && solSet.length && solSet[0].key && solSet[0].key.indexOf('ab') === 0) {
    const newSolSet = solSet, newSolBase = solBase, newSolSnap = solBaseSnap, newSolFrame = solFrameQuat;
    const newIdx = currentSolIdx, newValue = solutionEl.value, newText = solutionText;
    closeFillMode(true);                   // 回到进入前的模型；解法另行保留
    solSet = newSolSet; solBase = newSolBase; solBaseSnap = newSolSnap; solFrameQuat = newSolFrame;
    currentSolIdx = newIdx; solutionEl.value = newValue; solutionText = newText;
    renderSolutions();
    updatePlayerUI();
    renderABStatus();
  } else {
    fillMessage('A→B 没有成功：' + statusEl.textContent, true);
  }
}

function fillExitClick() {
  if (solving) { fillMessage('正在求解 A→B，请等它结束再退出。', true); return; }
  if (closeFillMode(true)) setStatus('已退出填色（未应用的草稿已丢弃）');
}

buildFillPalette();
paintBtn.onclick = openFillMode;
document.getElementById('fill-exit').onclick = fillExitClick;
document.getElementById('fill-set-a').onclick = () => fillSetPoint('A');
document.getElementById('fill-set-b').onclick = () => fillSetPoint('B');
document.getElementById('fill-ab-go').onclick = fillSolveAB;
document.getElementById('fill-apply').onclick = fillApplyToModel;
renderABStatus();

document.getElementById('reset').onclick = () => {
  if (fillOpen) return;
  if (busy) return;
  playerStop(false);
  clearMoveQueue();
  PLAYER.active = false;
  // 复原也是新局面：清掉旧解法，主操作回到「求解」。
  solSet = [];
  solBase = '';
  solBaseSnap = null;
  solFrameQuat = null;
  currentSolIdx = -1;
  updatePlayerUI();
  resetCubiesInPlace();
  history.length = 0;
  painted = false;
  solutionText = '';
  solutionEl.value = '';
  setStatus('已复原');
};

/* ---------------- 播放器（演示状态机） ---------------- */
let solSet = [];
let solBase = '';          // 生成解法时的物理局面，用于回退/切换
let solBaseSnap = null;    // 同一局面的完整快照（镜面模式需要几何信息）
let solFrameQuat = null;   // 生成解法时冻结的中心帧（当前坐标 → 标准坐标）
const SOL_NAMES = {
  m2p: 'min2phase', lbl: '层先法', cfop: 'CFOP', roux: '桥式',
  'm2p-fallback': '层先法（min2phase 超时降级）',
};
const solBtns = [1, 2, 3, 4].map(i => document.getElementById('sol' + i));
const solHint = document.getElementById('sol-hint');

const PLAYER = {
  active: false, playing: false, idx: 0, moves: [], name: '',
  base: '', speed: 420, voice: true, seq: 0, demoView: null, solveFrame: null,
};
let currentSolIdx = -1;      // 当前选中的解法序号（-1 = 还没选）

const playpauseBtn = document.getElementById('playpause');
const prevBtn = document.getElementById('prev');
const next2Btn = document.getElementById('next2');
const stopBtn = document.getElementById('stop');
const voiceChk = document.getElementById('voice-on');

/** 演示是否在进行（视角锁定判断用） */
function isDemoActive() {
  try { return !!(PLAYER && PLAYER.active); } catch (e) { return false; }
}
/** 是否正在播放（暂停时返回 false，用于解锁视角） */
function isDemoPlaying() {
  try { return !!(PLAYER && PLAYER.active && PLAYER.playing); } catch (e) { return false; }
}

const subtitleEl = document.getElementById('subtitle');
function showSubtitle(text) {
  if (!subtitleEl) return;
  if (!text) { subtitleEl.classList.remove('show'); subtitleEl.textContent = ''; return; }
  subtitleEl.textContent = text;
  subtitleEl.classList.add('show');
}

/** 左上角面名提示：上：白，下：黄 … */
function renderFaceHints() {
  const el = document.getElementById('facehints');
  if (!el) return;
  const names = [['U', '上'], ['D', '下'], ['F', '前'], ['B', '后'], ['R', '右'], ['L', '左']];
  const cn = { U: '白', D: '黄', F: '蓝', B: '绿', R: '橙', L: '红' };
  el.innerHTML = names.map(([k, n]) => `<b>${n}</b> ${cn[k]}`).join(' · ');
}

function updatePlayerUI() {
  const on = PLAYER.active;  if (playpauseBtn) { playpauseBtn.disabled = !(on || solSet.length); playpauseBtn.textContent = PLAYER.playing ? '⏸ 暂停' : '▶ 播放'; }
  if (prevBtn) prevBtn.disabled = !on || PLAYER.idx === 0;
  if (next2Btn) next2Btn.disabled = !on || PLAYER.idx >= PLAYER.moves.length;
  if (stopBtn) stopBtn.disabled = !on;
  solBtns.forEach((b, i) => {
    if (!b) return;
    b.disabled = !solSet[i];
    b.classList.toggle('on', !!solSet[i] && i === currentSolIdx);
  });
  if (solHint) solHint.textContent = solSet.length ? '解法：' : '解法选择：';
  syncPrimaryAction();
}

/** 每一步只留一个实心主操作：有解法后让位给「播放」，打乱/复原/载入后再回到「求解」。 */
function syncPrimaryAction() {
  const solveBtn = document.getElementById('solve');
  const readyToPlay = solSet.length > 0;
  if (solveBtn) solveBtn.classList.toggle('primary', !readyToPlay);
  if (playpauseBtn) playpauseBtn.classList.toggle('is-next', readyToPlay);
}

function setSolButtons() { updatePlayerUI(); }

function renderSolutions() {
  if (!solSet.length) { solutionEl.value = ''; return; }
  const mark = ['①', '②', '③', '④'];
  solutionEl.value = solSet.map((s, i) =>
    `${mark[i]} ${s.name}（${s.moves.length} 步）\n${s.moves.join(' ')}`).join('\n\n');
}

function playerSeek(target) {
  target = Math.max(0, Math.min(target, PLAYER.moves.length));
  // 用快照恢复起始局面：镜面模式的打乱体现在几何上，只重建颜色会看起来像已还原
  if (PLAYER.snap) {
    restoreSnapshot(PLAYER.snap);
  } else {
    loadFacelets(PLAYER.base);
  }
  for (let i = 0; i < target; i++) applyMoveInstant(resolveTokenToPhysical(PLAYER.moves[i], PLAYER.solveFrame));
  PLAYER.idx = target;
  updatePlayerUI();
}

function playerStop(toBase = true) {
  PLAYER.playing = false;
  PLAYER.seq++;
  PLAYER.demoView = null;
  PLAYER.solveFrame = null;
  stopSpeech();                       // 终止时立即静音
  if (toBase && PLAYER.active) playerSeek(0);
  PLAYER.active = false;
  showSubtitle('');
  updatePlayerUI();
}

async function playerPlay() {
  if (!PLAYER.active || PLAYER.playing) return;
  const startSeq = PLAYER.seq;
  if (busy) await waitIdle();          // 等上一次转动结束，避免动画叠加
  // 等待期间可能已经暂停/停止/切换了解法：这时旧调用不能再继续设置状态。
  if (!PLAYER.active || PLAYER.playing || PLAYER.seq !== startSeq || busy) return;
  // 演示视角：开始演示时按中心块颜色校准并锁定（蓝前/白上/红左）；暂停再恢复仍用同一个视角。
  restoreView(PLAYER.demoView || INITIAL_QUAT, 280);
  if (PLAYER.idx >= PLAYER.moves.length) playerSeek(0);
  PLAYER.playing = true;
  updatePlayerUI();
  const seq = ++PLAYER.seq;
  while (PLAYER.playing && seq === PLAYER.seq && PLAYER.idx < PLAYER.moves.length) {
    const tok = PLAYER.moves[PLAYER.idx];
    const voicePart = `第 ${PLAYER.idx + 1} 步，`;                       // 语音只念步号
    const statusPart = `第 ${PLAYER.idx + 1}/${PLAYER.moves.length} 步，`; // 状态栏带进度
    setStatus(statusPart + moveToChinese(tok));
    showSubtitle(tok);                                                  // 画面底部只显示当前一步
    if (PLAYER.voice) await say(voicePart, moveToChinese(tok));
    if (!PLAYER.playing || seq !== PLAYER.seq) break;
    busy = true;
    await playMove(resolveTokenToPhysical(tok, PLAYER.solveFrame), PLAYER.speed);
    busy = !!activeMoveAnim;             // 若已被新动画接管，不要把 busy 清掉
    if (seq !== PLAYER.seq) break;
    PLAYER.idx++;
    updatePlayerUI();
  }
  if (seq !== PLAYER.seq) return;
  PLAYER.playing = false;
  updatePlayerUI();
  if (PLAYER.idx >= PLAYER.moves.length) {
    setStatus(`还原完成（${PLAYER.name}，共 ${PLAYER.moves.length} 步）`);
    showSubtitle('');
    if (PLAYER.voice) say('还原完成');
  }
}

/** 平滑把魔方视角恢复到某个朝向（从暂停恢复演示时用） */
function restoreView(q, ms = 280) {
  if (!q) return;
  const from = root.quaternion.clone();
  const t0 = performance.now();
  const step = () => {
    const t = Math.min(1, (performance.now() - t0) / ms);
    const e = t * t * (3 - 2 * t);
    root.quaternion.copy(from).slerp(q, e);
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** 装载某条解法并从头开始播 */
function playerStart(idx, autoPlay = true) {
  clearMoveQueue();
  const pick = solSet[idx];
  if (!pick || !pick.moves.length) { setStatus('该解法暂无内容'); return; }
  if (busy) {
    // 播放中的动画：安全收尾并接管（高频切换解法时不再直接丢弃点击）；
    // 其他 busy（手动转动/打乱/求解）仍不抢占。
    if (!PLAYER.active || !activeMoveAnim) return;
    PLAYER.playing = false;
    PLAYER.seq++;
    activeMoveAnim.finish();
    busy = false;
  }
  // 切换解法：先彻底停掉上一轮的播放与语音，避免动画错乱和声音叠加
  stopSpeech();
  currentSolIdx = idx;
  PLAYER.playing = false;
  PLAYER.seq++;
  PLAYER.moves = pick.moves.slice();
  PLAYER.name = pick.name;
  PLAYER.base = solBase || faceletsFromModel();
  PLAYER.snap = solBaseSnap || snapshotCube();
  PLAYER.baseQuat = root.quaternion.clone();   // 记录演示起始视角
  PLAYER.active = true;
  // 确认演示时检查当前模型状态：不是起点 A 就先切回 A；已经是 A 就直接演示
  const curFc = faceletsFromModel();
  console.log('[ab] playerStart: base=' + (PLAYER.base || '').slice(0, 6)
    + ' cur=' + curFc.slice(0, 6) + ' same=' + (curFc === PLAYER.base)
    + ' snap=' + (PLAYER.snap ? 'yes' : 'no') + ' moves=' + PLAYER.moves.length);
  if (curFc !== PLAYER.base) {
    if (PLAYER.snap) restoreSnapshot(PLAYER.snap);
    else loadFacelets(PLAYER.base);
    setStatus('当前不是起点 A，已切回 A 再演示');
    console.log('[ab] switched to A, now=' + faceletsFromModel().slice(0, 6));
  }
  // 还原回基准后，当前中心帧就是本场演示的中心坐标系（与求解时冻结的 frame 相同）。
  PLAYER.solveFrame = solFrameQuat ? solFrameQuat.clone() : centerFrameQuat();
  // 演示前核验中心颜色：正对蓝中心、白中心在上、红中心在左；据此校准并锁定本场演示的视角。
  // 不写 root 当前角度为“中心基准”；root.quaternion 只是本场 playback 的观察角度。
  const demoView = centerViewQuat();
  if (!demoView) {
    PLAYER.playing = false;
    PLAYER.active = false;
    PLAYER.demoView = null;
    updatePlayerUI();
    setStatus('中心块颜色布局异常，无法确定演示视角');
    toast('中心块颜色布局异常，已停止演示');
    return;
  }
  PLAYER.demoView = demoView;
  PLAYER.idx = 0;
  updatePlayerUI();
  setStatus(`已装载：${pick.name}（${pick.moves.length} 步）`);
  if (autoPlay) playerPlay();
}

solBtns.forEach((b, i) => { if (b) b.onclick = () => playerStart(i, true); });

/** 等待当前正在播放的转动动画结束（避免重建状态和动画收尾互相覆盖） */
function waitIdle(timeoutMs = 1200) {
  return new Promise(resolve => {
    const t0 = performance.now();
    const tick = () => {
      if (!busy || performance.now() - t0 > timeoutMs) resolve();
      else setTimeout(tick, 30);
    };
    tick();
  });
}

if (playpauseBtn) playpauseBtn.onclick = () => {
  if (!PLAYER.active) {
    // 求解后还没装载：点 ▶ 也能直接开始演示（playerStart 内部会判断是否切回 A）
    if (solSet.length) playerStart(currentSolIdx >= 0 ? currentSolIdx : 0, true);
    return;
  }
  if (PLAYER.playing) { PLAYER.playing = false; updatePlayerUI(); setStatus('已暂停'); }
  else playerPlay();
};
if (prevBtn) prevBtn.onclick = () => {
  if (!PLAYER.active) return;
  const wasAnimating = !!activeMoveAnim;
  PLAYER.playing = false;
  PLAYER.seq++;
  if (activeMoveAnim) activeMoveAnim.finish();  // 先把正在转的这一步安全收尾（geometry 回 root）
  busy = false;
  stopSpeech();
  if (wasAnimating) PLAYER.idx = Math.min(PLAYER.moves.length, PLAYER.idx + 1);
  playerSeek(Math.max(0, PLAYER.idx - 1));
  setStatus(`已回到第 ${PLAYER.idx} 步`);
};
if (next2Btn) next2Btn.onclick = async () => {
  if (!PLAYER.active || busy) return;
  PLAYER.playing = false; PLAYER.seq++;
  const tok = PLAYER.moves[PLAYER.idx];
  if (!tok) return;
  const mySeq = PLAYER.seq;
  busy = true;
  await playMove(resolveTokenToPhysical(tok, PLAYER.solveFrame), PLAYER.speed);
  busy = !!activeMoveAnim;
  // 这期间如果用户点了终止/切换/单步等，让本轮作废，避免旧调用再 playerSeek 覆盖状态。
  if (mySeq !== PLAYER.seq || !PLAYER.active) return;
  PLAYER.idx++;
  playerSeek(PLAYER.idx);   // 用精确状态覆盖，避免动画误差累积
  setStatus(`第 ${PLAYER.idx}/${PLAYER.moves.length} 步：${tok}`);
  showSubtitle(tok);
};
if (stopBtn) stopBtn.onclick = () => {
  // 立刻让旧循环失效；把正在转的那一步安全收尾后，再恢复快照。
  PLAYER.playing = false;
  PLAYER.seq++;
  if (activeMoveAnim) activeMoveAnim.finish();
  busy = false;
  playerStop(true);
  setStatus('演示已终止');
};

if (voiceChk) {
  voiceChk.onchange = () => { PLAYER.voice = voiceChk.checked; };
  PLAYER.voice = voiceChk.checked;
}

// 点「演示」：复用解法按钮的选择；还没选过就提示先点 1/2/3/4
function replayDemo() {
  if (!solSet.length) { setStatus('请先点「求解」得到解法'); say('请先求解。'); return; }
  if (currentSolIdx < 0) {
    setStatus('请先在「演示控制」里点 1/2/3/4 选择一种解法');
    toast('请先点 1/2/3/4 选择解法');
    say('请先选择解法。');
    return;
  }
  playerStart(currentSolIdx, true);
}
document.getElementById('demo').onclick = replayDemo;

// 液态玻璃按钮：指针所在处的一团柔和镜面高光。只写两个 CSS 变量，不改布局/状态。
let glassPointerEl = null, glassPointerX = 0, glassPointerY = 0, glassPointerRaf = 0;
addEventListener('pointermove', e => {
  if (e.pointerType === 'touch' || !(e.target instanceof Element)) return;
  const btn = e.target.closest('button:not(:disabled):not(.fill-sw):not(.ce-sw)');
  if (!btn) return;
  glassPointerEl = btn;
  glassPointerX = e.clientX;
  glassPointerY = e.clientY;
  if (glassPointerRaf) return;
  glassPointerRaf = requestAnimationFrame(() => {
    glassPointerRaf = 0;
    const el = glassPointerEl;
    if (!el || !el.isConnected) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${(((glassPointerX - r.left) / Math.max(1, r.width)) * 100).toFixed(1)}%`);
    el.style.setProperty('--my', `${(((glassPointerY - r.top) / Math.max(1, r.height)) * 100).toFixed(1)}%`);
  });
}, { passive: true });

// 空格 = 播放 / 暂停
addEventListener('keydown', e => {
  if (e.code === 'Escape' && fillOpen) { e.preventDefault(); fillExitClick(); return; }
  if (e.code === 'Space' && !e.repeat && !fillOpen && !e.target.matches('input,textarea,select')) {
    e.preventDefault();
    if (playpauseBtn && !playpauseBtn.disabled) playpauseBtn.click();
  }
});

// 局面保存 / 载入（localStorage）
// v2 同时保存普通模型的 facelets 与镜面模型所需的整副几何快照（每块的位置 / 朝向 / 贴纸）。
// 旧版的 54 字符纯 facelets 仍可载入，但无法恢复旧版没记录过的镜面几何。
const STATE_STORE_KEY = 'cube-web.state';
const STATE_STORE_VERSION = 2;
const FACELETS_RE = /^[URFDLB?]{54}$/;

function serializeCubeState() {
  return {
    version: STATE_STORE_VERSION,
    normal: { facelets: faceletsFromModel() },
    mirror: {
      cubies: cubies.map(c => ({
        home: c.home.slice(),
        pos: c.pos.slice(),
        q: c.node.quaternion.toArray(),
        stickers: c.stickers.slice(),
      })),
    },
    savedAt: new Date().toISOString(),
  };
}

/** 校验磁盘上的 JSON / 旧版纯 facelets，不合法就返回 null，绝不把半截数据装进模型。 */
function parseCubeState(raw) {
  if (!raw) return null;
  if (raw.length === 54) {
    return FACELETS_RE.test(raw) ? { version: 1, normal: { facelets: raw } } : null;
  }
  let d;
  try { d = JSON.parse(raw); } catch { return null; }
  if (!d || d.version !== STATE_STORE_VERSION || !d.normal) return null;
  if (typeof d.normal.facelets !== 'string' || !FACELETS_RE.test(d.normal.facelets)) return null;
  if (!d.mirror || !Array.isArray(d.mirror.cubies) || d.mirror.cubies.length !== cubies.length) return null;
  const seen = new Set();
  for (const r of d.mirror.cubies) {
    if (!r || !Array.isArray(r.home) || r.home.length !== 3) return null;
    if (r.home.some(v => !Number.isInteger(v) || Math.abs(v) > 1)) return null;
    if (!Array.isArray(r.pos) || r.pos.length !== 3) return null;
    if (r.pos.some(v => !Number.isInteger(v) || Math.abs(v) > 1)) return null;
    if (!Array.isArray(r.q) || r.q.length !== 4 || r.q.some(v => !Number.isFinite(v))) return null;
    const qn = Math.hypot(...r.q);
    if (qn < 0.5 || qn > 1.5) return null;
    if (!Array.isArray(r.stickers) || r.stickers.length !== 6) return null;
    if (r.stickers.some(v => typeof v !== 'string' || !/^(?:[URFDLB?]|inner)$/.test(v))) return null;
    const key = r.home.join(',');
    if (seen.has(key)) return null;
    seen.add(key);
  }
  for (const c of cubies) if (!seen.has(c.home.join(','))) return null;
  return d;
}

/** 把 v2 保存的块记录还原成 restoreSnapshot 能接受的带 c 引用形式。 */
function snapshotFromSavedState(d) {
  const byHome = new Map(d.mirror.cubies.map(r => [r.home.join(','), r]));
  return cubies.map(c => {
    const r = byHome.get(c.home.join(','));
    return {
      c,
      pos: r.pos.slice(),
      q: new THREE.Quaternion(r.q[0], r.q[1], r.q[2], r.q[3]).normalize(),
      stickers: r.stickers.slice(),
    };
  });
}

document.getElementById('save-state').onclick = () => {
  try {
    localStorage.setItem(STATE_STORE_KEY, JSON.stringify(serializeCubeState()));
    setStatus('当前局面已保存：普通模型 + 镜面模型');
    toast('已保存普通与镜面局面');
  } catch (e) { setStatus('保存失败：' + e.message); toast('局面保存失败'); }
};
document.getElementById('load-state').onclick = () => {
  if (busy) { setStatus('有转动动画正在进行，请先停止再载入局面'); toast('请先停止当前转动'); return; }
  if (solving) { setStatus('正在求解中，请等求解结束再载入局面'); toast('正在求解，请稍后再载入'); return; }
  const raw = (() => { try { return localStorage.getItem(STATE_STORE_KEY); } catch { return null; } })();
  if (!raw) { setStatus('还没有保存过局面'); toast('没有已保存的局面'); return; }
  const saved = parseCubeState(raw);
  if (!saved) { setStatus('保存的局面数据损坏，无法载入'); toast('保存的数据无效，请重新保存'); return; }
  playerStop(false);
  clearMoveQueue();
  if (saved.version === 1) {
    loadFacelets(saved.normal.facelets);
  } else {
    restoreSnapshot(snapshotFromSavedState(saved));
  }
  history.length = 0;
  painted = false;
  solSet = [];
  solBase = '';
  solBaseSnap = null;
  solFrameQuat = null;
  currentSolIdx = -1;
  solutionText = '';
  solutionEl.value = '';
  renderSolutions();
  setSolButtons();
  setStatus(saved.version === 1
    ? '已载入旧版保存的普通局面；请重新保存一次以同时记录镜面状态'
    : '已载入保存的局面（普通模型 + 镜面模型）');
  toast('已载入局面');
};

/* ---------------- 面操作箭头（1:1 照搬桌面版 CubeApp.updateArrows / draw2D） ---------------- */
const ARROWS_BUILD = 'arrows-2026-11-28-r2';   // 每次都改这里，页面状态栏会显示，用来确认浏览器跑的是新代码
const arrowCanvas = document.getElementById('arrows');
const actx = arrowCanvas.getContext('2d');

// 桌面版坐标：+X=R -X=L +Y=D -Y=U +Z=B -Z=F（+Y 向下，相机在 -Z）
// 网页坐标：  +x=R -x=L +y=U -y=D +z=F -z=B（+y 向上，相机在 +Z）
// 两者只差绕 X 轴 180°：(x,y,z)网页 = (x,-y,-z)桌面。
// 下面每个向量都是把桌面版 FACE_NORMAL / FACE_U / FACE_V / FACE_LABELS 原样过一遍这个换算，
// 顺序、下标、公式都跟桌面版一一对应，不要再手工"调整"某一行。
const FACE_INDEX = ['R', 'L', 'D', 'U', 'B', 'F'];   // 桌面版面索引 0..5
const FACE_NORMAL = {
  R: [1, 0, 0], L: [-1, 0, 0], D: [0, -1, 0], U: [0, 1, 0], B: [0, 0, -1], F: [0, 0, 1],
};
const FACE_U = {   // 从外面看的"右"
  R: [0, 0, -1], L: [0, 0, 1], D: [0, 0, 1], U: [0, 0, 1], B: [-1, 0, 0], F: [1, 0, 0],
};
const FACE_V = {   // 从外面看的"上"
  R: [0, 1, 0], L: [0, 1, 0], D: [-1, 0, 0], U: [1, 0, 0], B: [0, 1, 0], F: [0, 1, 0],
};
const FACE_LABELS = {
  R: ["F'", 'B', 'F', "B'", 'U', "D'", "U'", 'D'],
  L: ["B'", 'F', 'B', "F'", 'U', "D'", "U'", 'D'],
  D: ["B'", 'F', 'B', "F'", 'L', "R'", "L'", 'R'],
  U: ["B'", 'F', 'B', "F'", 'R', "L'", "R'", 'L'],
  B: ["R'", 'L', 'R', "L'", 'U', "D'", "U'", 'D'],
  F: ["L'", 'R', 'L', "R'", 'U', "D'", "U'", 'D'],
};
// 8 个箭头在面内的基准位置：上棱左/右、下棱左/右、左棱上/下、右棱上/下（与桌面版 ARROW_UV 相同）
const ARROW_UV = [[-2 / 3, 1], [2 / 3, 1], [-2 / 3, -1], [2 / 3, -1],
                  [-1, 2 / 3], [-1, -2 / 3], [1, 2 / 3], [1, -2 / 3]];
const FACE_S = 1.47;
const CUBIE_PITCH = 1.0;      // 普通魔方层中心间距（桌面版 SPACING=52，折算成网页单位就是 1）
const DESK_HALF = 77;         // 桌面版魔方半边长（SPACING + CUBIE_SIZE/2），用来折算箭头粗细
// 转动方向 = 桌面版 baseSign（U/L/F = +1，D/R/B = -1）经坐标换算后的结果：
// 桌面版绕 +Y/+Z 的转动，在网页里等价于绕 -Y/-Z 同角度。
const MV_AXIS = { U: ['y', -1], D: ['y', 1], R: ['x', -1], L: ['x', 1], F: ['z', -1], B: ['z', 1] };

let arrows = [];
let currentFace = 'F';
let centerPx = null, centerRadiusPx = 60, lastCenterTs = 0, centerTimer = null;

function moveAxis(tok) {
  const k = MV_AXIS[tok[0].toUpperCase()][0];
  return new THREE.Vector3(k === 'x' ? 1 : 0, k === 'y' ? 1 : 0, k === 'z' ? 1 : 0);
}
function moveAngle(tok) {
  const base = MV_AXIS[tok[0].toUpperCase()][1];
  const prime = tok.includes("'");
  const dbl = tok.includes('2');
  return base * (prime ? -1 : 1) * (dbl ? 2 : 1) * Math.PI / 2;
}
function worldPoint(p) { return p.clone().applyQuaternion(root.quaternion); }
function projectPoint(p) {
  const v = p.clone().project(camera);
  return [(v.x * 0.5 + 0.5) * arrowCanvas.width, (-v.y * 0.5 + 0.5) * arrowCanvas.height];
}

/** 面内轴向量的分量下标 0/1/2（桌面版 axisOfDir） */
function axisIndexOf(v) {
  const ax = Math.abs(v.x), ay = Math.abs(v.y), az = Math.abs(v.z);
  if (ax >= ay && ax >= az) return 0;
  return ay >= az ? 1 : 2;
}
function componentOf(v, a) { return a === 0 ? v.x : (a === 1 ? v.y : v.z); }

/** 第 i 层沿该轴的世界中心（桌面版 layerCenterAlong：普通按等距，镜面按实际厚度） */
function layerCenterAlong(a, i) {
  return mirrorMode ? MIRROR_CENTER[a][i] : (i - 1) * CUBIE_PITCH;
}

/** 桌面版 updateArrows 的面内坐标换算：±2/3、±1 → 该层真实中心在面内坐标里的位置 */
function arrowFaceCoord(raw, axisVec, half) {
  const a = axisIndexOf(axisVec);
  const sign = componentOf(axisVec, a) > 0 ? 1 : -1;      // 桌面版 signU / signV
  if (Math.abs(raw) > 0.9) return Math.sign(raw);          // 贴边的两个箭头保持 ±1
  const c0 = layerCenterAlong(a, 0), c2 = layerCenterAlong(a, 2);
  const world = raw < 0 ? (sign > 0 ? c0 : c2) : (sign > 0 ? c2 : c0);
  return world * sign / half;
}

/** 中间层中心的面内坐标（镜面模式下中间层也是偏心的） */
function centerFaceCoord(axisVec, half) {
  const a = axisIndexOf(axisVec);
  const sign = componentOf(axisVec, a) > 0 ? 1 : -1;
  return layerCenterAlong(a, 1) * sign / half;
}

function drawArrows() {
  const W = viewEl.clientWidth, H = viewEl.clientHeight;
  if (!W || !H) return;
  if (arrowCanvas.width !== W || arrowCanvas.height !== H) {
    arrowCanvas.width = W;
    arrowCanvas.height = H;
  }
  actx.clearRect(0, 0, W, H);
  arrows = [];
  centerPx = null;
  // 填色工作区 / 手机滑动模式：不显示旧的箭头转层与中心圆入口
  if (fillOpen || swipeActive()) return;

  let best = 'F', bestZ = -Infinity;
  for (const letter of FACE_INDEX) {
    const n = new THREE.Vector3(...FACE_NORMAL[letter]).applyQuaternion(root.quaternion);
    if (n.z > bestZ) { bestZ = n.z; best = letter; }
  }
  currentFace = best;
  const U = new THREE.Vector3(...FACE_U[best]);
  const V = new THREE.Vector3(...FACE_V[best]);
  const N = new THREE.Vector3(...FACE_NORMAL[best]);
  const labels = FACE_LABELS[best];
  // 面半边长：普通 1.47；镜面 1.5（桌面版两种模式都是 s = MIRROR_LENGTH/2 = 77）
  const half = mirrorMode ? MIRROR_L / 2 : FACE_S;
  const unit = half / DESK_HALF;                 // 桌面版世界单位 → 网页单位
  const NSEG = 8;
  const SWEEP = 0.1;                             // 桌面版 sweep = 9°，即 9/90 = 0.1 个直角
  const WIDTH = 12 * unit;                       // 带子宽度（桌面版 w = 12）
  const HEAD_W = 22 * unit;                      // 箭头宽度（桌面版 headW = 22）
  const HEAD_LEN = 10 * unit;                    // 箭头长度（桌面版 headLen = 10）

  for (let k = 0; k < 8; k++) {
    const tok = labels[k];
    const su = arrowFaceCoord(ARROW_UV[k][0], U, half);
    const sv = arrowFaceCoord(ARROW_UV[k][1], V, half);
    const p0 = U.clone().multiplyScalar(su * half)
      .add(V.clone().multiplyScalar(sv * half))
      .add(N.clone().multiplyScalar(half + 4 * unit));
    const axis = moveAxis(tok);
    const ang = moveAngle(tok);

    // 桌面版 draw2D：沿旋转弧采样，带宽沿转轴 → 贴在棱扫过的圆柱面上
    const left = [], right = [];
    let lastP = null, prevP = null;
    for (let i = 0; i <= NSEG; i++) {
      const t = i / NSEG;
      const p = p0.clone().applyAxisAngle(axis, ang * SWEEP * t);
      left.push(projectPoint(worldPoint(p.clone().add(axis.clone().multiplyScalar(WIDTH / 2)))));
      right.push(projectPoint(worldPoint(p.clone().sub(axis.clone().multiplyScalar(WIDTH / 2)))));
      prevP = lastP;
      lastP = p;
    }
    // 头部必须在"局部坐标"里构造，再整体做一次 root 旋转后投影。
    // 如果拿世界坐标点去加未旋转的 axis 偏移，箭头头会被扭成折角/旗子形状。
    const tanL = lastP.clone().sub(prevP).normalize();
    const tip = projectPoint(worldPoint(lastP.clone().add(tanL.multiplyScalar(HEAD_LEN))));
    const hlPt = projectPoint(worldPoint(lastP.clone().add(axis.clone().multiplyScalar(HEAD_W / 2))));
    const hrPt = projectPoint(worldPoint(lastP.clone().sub(axis.clone().multiplyScalar(HEAD_W / 2))));

    const [hx, hy] = projectPoint(worldPoint(p0));
    const dd = (hoverX < 0) ? 999 : Math.hypot(hoverX - hx, hoverY - hy);
    const nearHover = Math.max(0, 1 - dd / (90 * uiScale()));
    const near = Math.max(nearHover, touchGlow(tok));
    const hue = 200 - 140 * near;
    // 静止时更浅（不抢注意力），鼠标靠近才逐渐亮起来
    const alpha = 0.22 + 0.62 * near;

    actx.beginPath();
    actx.moveTo(left[0][0], left[0][1]);
    for (let i = 1; i <= NSEG; i++) actx.lineTo(left[i][0], left[i][1]);
    actx.lineTo(hlPt[0], hlPt[1]);
    actx.lineTo(tip[0], tip[1]);
    actx.lineTo(hrPt[0], hrPt[1]);
    for (let i = NSEG; i >= 0; i--) actx.lineTo(right[i][0], right[i][1]);
    actx.closePath();
    actx.fillStyle = `hsla(${hue}, 85%, 62%, ${alpha})`;
    actx.fill();

    arrows.push({ token: tok, hx, hy });
  }

  // 中心圆圈：单击 = 该面顺时针，双击 = 逆时针（镜面模式跟随中间层实际位置）
  const cu = centerFaceCoord(U, half);
  const cv = centerFaceCoord(V, half);
  const centerPt3 = N.clone().multiplyScalar(half + 4 * unit)
    .add(U.clone().multiplyScalar(cu * half))
    .add(V.clone().multiplyScalar(cv * half));
  const cp = projectPoint(worldPoint(centerPt3));
  centerPx = cp;

  // 用投影测出"棱长"的像素长度：面半宽 half（世界单位）投影后的两倍
  const edgePx = projectPoint(worldPoint(centerPt3.clone().add(U.clone().multiplyScalar(half))));
  const faceHalfPx = Math.hypot(edgePx[0] - cp[0], edgePx[1] - cp[1]);
  const edgeLenPx = Math.max(12, faceHalfPx * 2);
  // 显示圆：直径 = 棱长 / 3，再缩到 0.8
  const rDraw = (edgeLenPx / 6) * 0.8;
  // 判定圆：面积 = 单面面积 / 8  →  r = L / √(8π)
  centerRadiusPx = edgeLenPx / Math.sqrt(8 * Math.PI);

  const cd = (hoverX < 0) ? 999 : Math.hypot(hoverX - cp[0], hoverY - cp[1]);
  const cnearHover = Math.max(0, 1 - cd / (centerRadiusPx * 1.15));
  const cnear = Math.max(cnearHover, touchGlow('center'));
  actx.beginPath();
  actx.arc(cp[0], cp[1], rDraw, 0, Math.PI * 2);
  actx.strokeStyle = `hsla(${200 - 140 * cnear}, 60%, 68%, ${0.18 + 0.5 * cnear})`;
  actx.lineWidth = 3;
  actx.stroke();
}

function doFaceTurn(tok) {
  queueMove(tok, 300);
}

function doCenterClick() {
  const now = performance.now();
  if (centerTimer && now - lastCenterTs < 340) {
    clearTimeout(centerTimer);
    centerTimer = null;
    lastCenterTs = 0;
    doFaceTurn(currentFace + "'");   // 双击：逆时针
  } else {
    lastCenterTs = now;
    centerTimer = setTimeout(() => {
      centerTimer = null;
      lastCenterTs = 0;
      doFaceTurn(currentFace);       // 单击：顺时针
    }, 240);
  }
}

/** 触控判定半径的缩放：桌面按原尺寸，小屏按比例缩小（最小 0.55） */
function uiScale() {
  const m = Math.min(viewEl.clientWidth, viewEl.clientHeight);
  return Math.max(0.55, Math.min(1, m / 700));
}

function handleCanvasClick(e) {
  if (busy) return;
  if (fillOpen) { paintAtClientPoint(e.clientX, e.clientY); return; }
  if (swipeActive()) return;
  if (isDemoActive()) { toast('正在演示中，请先终止演示再操作箭头'); return; }
  const r = viewEl.getBoundingClientRect();
  const mx = e.clientX - r.left, my = e.clientY - r.top;
  const k = uiScale();
  if (centerPx && Math.hypot(mx - centerPx[0], my - centerPx[1]) < centerRadiusPx) {
    doCenterClick();
    return;
  }
  // 和悬停发光用完全相同的度量和半径：哪个箭头最亮，点下去就是哪个
  let best = null, bestD = 90 * k;
  for (const a of arrows) {
    const d = Math.hypot(mx - a.hx, my - a.hy);
    if (d < bestD) { bestD = d; best = a; }
  }
  if (!best) return;
  setStatus('箭头操作：' + best.token);
  queueMove(best.token, 300);
}

/* ---------------- 版本标记：状态栏会显示，用来确认浏览器加载的是新代码 ---------------- */
setStatus('就绪 · 拖拽旋转视角');
renderLegend();
renderFaceHints();
(function restoreTheme() {
  let name = 'std';
  try { name = localStorage.getItem('cube-web.theme') || 'std'; } catch (e) { /* ignore */ }
  applyTheme(name);
})();
console.log('[cube-web] build =', ARROWS_BUILD);

/* ---------------- 页面内自测（打开 …/index.html#selftest） ---------------- */
/** 瞬时转动（与 playMove 同一套选择/旋转，但不做动画） */
function applyMoveInstant(tok) {
  const face = tok[0].toUpperCase();
  const prime = tok.includes("'");
  const dbl = tok.includes('2');
  const axisKey = AXIS[face];
  const layer = LAYER[face];
  const ai = axisKey === 'x' ? 0 : (axisKey === 'y' ? 1 : 2);
  const axis = new THREE.Vector3(ai === 0 ? 1 : 0, ai === 1 ? 1 : 0, ai === 2 ? 1 : 0);
  const angle = SIGN[face] * (prime ? -1 : 1) * (dbl ? 2 : 1) * Math.PI / 2;
  const q = new THREE.Quaternion().setFromAxisAngle(axis, angle);
  const pv = mirrorMode ? [CORE[0], CORE[1], CORE[2]] : [0, 0, 0];
  pv[ai] = 0;
  cubies.filter(c => c.pos[ai] === layer).forEach(c => {
    const v = new THREE.Vector3(c.pos[0], c.pos[1], c.pos[2]).applyQuaternion(q);
    c.pos = [Math.round(v.x), Math.round(v.y), Math.round(v.z)];
    c.node.quaternion.premultiply(q);
    placeNode(c);
    if (mirrorMode) updateMirrorBody(c);
  });
}

function randomScramble(n = 22) {
  const fs = ['U', 'D', 'R', 'L', 'F', 'B', 'E', 'M', 'S'];
  const ss = ['', "'", '2'];
  const out = [];
  let last = '';
  let slices = 0;
  for (let i = 0; i < n; i++) {
    let f;
    if (i === n - 1 && slices === 0) {
      // 保证每次 scramble 至少含一个中间层操作
      do { f = ['E', 'M', 'S'][Math.floor(Math.random() * 3)]; } while (f === last);
    } else {
      do { f = fs[Math.floor(Math.random() * 9)]; } while (f === last);
    }
    last = f;
    if ('EMS'.includes(f)) slices++;
    out.push(f + ss[Math.floor(Math.random() * 3)]);
  }
  return out.join(' ');
}

/** 原位复位到已还原（保留 cubie 对象，避免 A/B 等外部快照失效） */
function resetCubiesInPlace() {
  cubies.forEach(c => {
    c.pos = [c.home[0], c.home[1], c.home[2]];
    c.node.quaternion.identity();
    c.stickers = initStickers(c.home);
    if (c.body && Array.isArray(c.body.material)) {
      for (let i = 0; i < 6; i++) {
        const k = c.stickers[i];
        const m = c.body.material[i];
        if (m && m.color) m.color.set(k === 'inner' ? COL.inner : (COL[k] !== undefined ? COL[k] : COL.inner));
      }
    }
    placeNode(c);
    if (mirrorMode) updateMirrorBody(c);
  });
}

function rebuildSolvedCube() {
  resetCubiesInPlace();
  history.length = 0;
  painted = false;
}

const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

async function runSelfTest(n = 5) {
  const solvers = [];
  solvers.push(['min2phase', fc => solveInWorker(fc, 30000)]);
  if (solveLBL) solvers.push(['层先法', fc => solveLBL(fc)]);
  if (solveCFOP) solvers.push(['CFOP', fc => solveCFOP(fc)]);
  solvers.push(['桥式', fc => solveRouxInWorker(fc, 60000)]);

  const lines = [];
  let pass = 0, fail = 0;
  for (let i = 0; i < n; i++) {
    const scr = randomScramble();
    for (const [name, fn] of solvers) {
      rebuildSolvedCube();
      scr.split(' ').forEach(applyMoveInstant);
      const frameAtScramble = centerFrameQuat();
      const fc = frameAtScramble ? rotateFaceletsByQuat(faceletsFromModel(), frameAtScramble) : null;
      if (!fc) { fail++; lines.push(`✗ ${name}  ${scr}\n    中心颜色布局异常`); continue; }
      let sol = '';
      try { sol = await fn(fc); } catch (e) { sol = 'Error ' + e.message; }
      if (!sol || sol.startsWith('Error')) {
        fail++; lines.push(`✗ ${name}  ${scr}\n    求解失败: ${sol}`); continue;
      }
      const moves = sol.match(/[URFDLBMES][2']?/g) || [];
      moves.forEach(mv => applyMoveInstant(resolveTokenToPhysical(mv, frameAtScramble)));
      const after = faceletsFromModel();
      const fAfter = centerFrameQuat();
      const afterCanon = fAfter ? rotateFaceletsByQuat(after, fAfter) : null;
      const ok = afterCanon === SOLVED_FACELETS;
      if (ok) { pass++; lines.push(`✓ ${name}  ${moves.length} 步`); }
      else { fail++; lines.push(`✗ ${name}  ${moves.length} 步  回放后未复原\n    ${scr}\n    ${sol}`); }
    }
  }
  // A→B 路径自测：随机状态 A、B，求 A→B 后回放应精确到达 B
  {
    rebuildSolvedCube();
    randomScramble().split(' ').forEach(applyMoveInstant);
    const fA = centerFrameQuat();
    const fcA = fA ? rotateFaceletsByQuat(faceletsFromModel(), fA) : null;
    randomScramble().split(' ').forEach(applyMoveInstant);
    const fB = centerFrameQuat();
    const fcB = fB ? rotateFaceletsByQuat(faceletsFromModel(), fB) : null;
    const solAB = await solveInWorker(fcA, 30000, fcB);
    if (solAB.startsWith('Error')) {
      fail++; lines.push('✗ A→B  求解失败: ' + solAB);
    } else {
      const moves = abSimplify(abParse(solAB));
      rebuildSolvedCube();
      loadFacelets(fcA);
      moves.forEach(applyMoveInstant);
      if (faceletsFromModel() === fcB) { pass++; lines.push(`✓ A→B  ${moves.length} 步`); }
      else { fail++; lines.push('✗ A→B  回放后未到达 B'); }
    }
  }

  rebuildSolvedCube();
  const head = `自测：${pass} 通过 / ${fail} 失败（${n} 个随机状态 × ${solvers.length} 种解法 + A→B）`;
  setStatus(head);
  document.title = head;                 // 标题也写上，便于定位/截图
  solutionEl.value = head + '\n\n' + lines.join('\n');
  return { pass, fail, lines };
}

if (location.hash === '#selftest') {
  // 等求解器动态导入完成
  setTimeout(() => { runSelfTest(5); }, 1500);
}

/* 调试钩子（只读）：便于自动化验证 A/B 状态记录 */
try {
  window.__cube = {
    facelets: () => faceletsFromModel(),
    pointA: () => pointA,
    pointB: () => pointB,
    moves: () => (solSet[0] && solSet[0].moves) || [],
    mirror: () => mirrorMode,
    snapshot: () => serializeCubeState().mirror.cubies,
    quat: () => root.quaternion.toArray(),   // 视角四元数（只读，便于验证视角拖拽）
    fillOpen: () => fillOpen,
    swipeOn: () => swipeActive(),
    pick: (x, y) => pickFaceletAt(x, y),
    faceletPoint: i => faceletClientPoint(i),
    swipeMatch: (i, dx, dy) => swipeTokenFor(i, dx, dy),
    lastSwipeBest: () => _lastSwipeBest,
    centerFrame: () => { const q = centerFrameQuat(); return q ? q.toArray() : null; },
    centerView: () => { const q = centerViewQuat(); return q ? q.toArray() : null; },
    demoView: () => (PLAYER.demoView ? PLAYER.demoView.toArray() : null),
    randomScramble: n => randomScramble(n),
    resolveToken: tok => { const q = centerFrameQuat(); return q ? resolveTokenToPhysical(tok, q) : null; },
    canonical: () => { const q = centerFrameQuat(); return q ? rotateFaceletsByQuat(faceletsFromModel(), q) : null; },
    canonicalize: fc => { const q = centerFrameQuat(fc); return q ? rotateFaceletsByQuat(fc, q) : null; },
  };
} catch (e) { /* ignore */ }

/* ---------------- 渲染循环 ---------------- */

resize();
function loop() {
  requestAnimationFrame(loop);
  renderer.render(scene, camera);
  drawArrows();
}
loop();
