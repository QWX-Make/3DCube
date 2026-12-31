// 读取一组 facelet 状态，调用网页端的三个人类解法求解器（层先 / CFOP / 桥式），
// 输出每种解法对应的转动序列（JSON）。
//
// 用法：
//   node human_solutions.mjs <states.json> <out.json>
//   states.json 内容：["UUUU...54位", "..."]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vendor = path.resolve(__dirname, '..', 'cube-web', 'vendor');
const load = (f) => import(pathToFileURL(path.join(vendor, f)).href);

const { solveLBL } = await load('lbl.js');
const { solveCFOP } = await load('cfop.js');
const { solveRoux } = await load('roux.js');

const [inFile, outFile] = process.argv.slice(2);
if (!inFile) {
  console.error('用法: node human_solutions.mjs <states.json> <out.json>');
  process.exit(1);
}

const states = JSON.parse(fs.readFileSync(inFile, 'utf8'));
const results = [];

for (let i = 0; i < states.length; i++) {
  const st = states[i];
  const row = { state: st };
  for (const [key, fn] of [['lbl', solveLBL], ['cfop', solveCFOP], ['roux', solveRoux]]) {
    try {
      const sol = fn(st);
      row[key] = (sol && !String(sol).startsWith('Error')) ? String(sol).trim() : '';
    } catch (e) {
      row[key] = '';
    }
  }
  results.push(row);
  if ((i + 1) % 5 === 0) {
    console.error(`  ${i + 1}/${states.length}`);
  }
}

const text = JSON.stringify(results, null, 0);
if (outFile) {
  fs.writeFileSync(outFile, text, 'utf8');
} else {
  process.stdout.write(text);
}
