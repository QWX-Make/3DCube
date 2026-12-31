// 求解器 Web Worker：与主线程隔离，避免极端状态把页面卡死
import { solveFacelets, solveFaceletsAB } from './min2phase.js?v=14';
import { solveABPartial } from './ab-partial.js?v=14';

// 预热：首次调用会构建查找表（约 1 秒），提前做完
try { solveFacelets('U'.repeat(9) + 'R'.repeat(9) + 'F'.repeat(9) + 'D'.repeat(9) + 'L'.repeat(9) + 'B'.repeat(9)); } catch (e) { /* ignore */ }

// 标准 Roux 的 stage solver 在模块求值时会构建大表（主线程约 1.7s）。
// 所以 roux.js 只在 Worker 里按需 import：初始化/求解都不阻塞界面。
let rouxModulePromise = null;
function loadRouxModule() {
  if (!rouxModulePromise) {
    rouxModulePromise = import('./roux.js?v=16').catch(err => { rouxModulePromise = null; throw err; });
  }
  return rouxModulePromise;
}

self.onmessage = e => {
  const d = e.data || {};
  const { id, facelets, faceletsA, faceletsB } = d;
  if (d.kind === 'roux-warm') {
    // 预热只用 Worker CPU；主线程不参与
    loadRouxModule().then(
      () => self.postMessage({ id, warm: true }),
      err => self.postMessage({ id, warm: false, err: String(err) })
    );
    return;
  }
  if (d.kind === 'roux') {
    loadRouxModule().then(mod => {
      let sol;
      try { sol = mod.solveRoux(facelets) || ''; }
      catch (err) { sol = 'Error: ' + (err && err.message ? err.message : err); }
      self.postMessage({ id, sol });
    }, err => self.postMessage({ id, sol: 'Error: ' + (err && err.message ? err.message : err) }));
    return;
  }
  if (d.kind === 'ab-partial') {
    // A → 部分 B（点到群）：枚举补全采样 / θ-PDB constraint3（与桌面 Java 版对齐）
    let r;
    try {
      r = solveABPartial(d.a, d.target, d.options || {});
    } catch (err) {
      r = { ok: false, err: (err && err.message ? err.message : String(err)), ms: 0 };
    }
    self.postMessage(Object.assign({ id }, r));
    return;
  }
  let sol;
  try {
    sol = (faceletsA && faceletsB)
      ? (solveFaceletsAB(faceletsA, faceletsB) || '')
      : (solveFacelets(facelets) || '');
  } catch (err) {
    sol = 'Error: ' + (err && err.message ? err.message : err);
  }
  self.postMessage({ id, sol });
};
