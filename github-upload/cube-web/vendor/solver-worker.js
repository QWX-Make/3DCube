// 求解器 Web Worker：与主线程隔离，避免极端状态把页面卡死
import { solveFacelets, solveFaceletsAB } from './min2phase.js';

// 预热：首次调用会构建查找表（约 1 秒），提前做完
try { solveFacelets('U'.repeat(9) + 'R'.repeat(9) + 'F'.repeat(9) + 'D'.repeat(9) + 'L'.repeat(9) + 'B'.repeat(9)); } catch (e) { /* ignore */ }

self.onmessage = e => {
  const { id, facelets, faceletsA, faceletsB } = e.data || {};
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
