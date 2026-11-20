'use strict';
const fs = require('node:fs');
const { performance } = require('node:perf_hooks');

function validateBoard(board) {
  const width = board?.[0]?.length;
  if (!Array.isArray(board) || !board.length || board.length > 16 ||
      !Number.isInteger(width) || width < 1 || width > 10 ||
      board.some(row => !Array.isArray(row) || row.length !== width ||
        row.some(n => !Number.isInteger(n) || n < 0 || n > 9))) {
    throw Error('棋盘应为最多 16 行 × 10 列的矩形，每格填 0 至 9 的整数');
  }
}

function removeBox(grid, step) {
  let sum = 0, count = 0;
  const { startRow, endRow, startCol, endCol } = step;
  for (let r = startRow; r <= endRow; r++) {
    for (let c = startCol; c <= endCol; c++) {
      const n = grid[r][c];
      sum += n;
      if (n) count++;
    }
  }
  if (sum !== 10) return 0;
  for (let r = startRow; r <= endRow; r++) grid[r].fill(0, startCol, endCol + 1);
  return count;
}

// Visit one tight bounding box per distinct set of positive cells. For each
// row band a sliding window over nonempty columns finds every sum of ten.
function chooseBox(grid, random) {
  let best = null, priority = -Infinity;
  const width = grid[0].length;
  const sums = new Uint16Array(width);
  const columns = new Uint8Array(width);
  for (let top = 0; top < grid.length; top++) {
    sums.fill(0);
    for (let bottom = top; bottom < grid.length; bottom++) {
      let n = 0;
      for (let c = 0; c < width; c++) {
        sums[c] += grid[bottom][c];
        if (sums[c]) columns[n++] = c;
      }
      let left = 0, sum = 0;
      for (let j = 0; j < n; j++) {
        const right = columns[j];
        sum += sums[right];
        while (sum > 10) sum -= sums[columns[left++]];
        if (sum !== 10) continue;
        const first = columns[left];
        let topOccupied = false, bottomOccupied = false;
        for (let c = first; c <= right; c++) {
          if (grid[top][c]) topOccupied = true;
          if (grid[bottom][c]) bottomOccupied = true;
        }
        if (!topOccupied || !bottomOccupied) continue;
        const rank = random();
        if (rank > priority) {
          priority = rank;
          best = { startRow: top, endRow: bottom, startCol: first, endCol: right };
        }
      }
    }
  }
  return best;
}

function perturb(board, parent, random, deadline) {
  const grid = board.map(row => row.slice()), steps = [];
  let score = 0;
  // Reuse legal moves outside a random patch. Moves touching the patch and
  // their dependants can then be replaced, even near the start of a solution.
  if (parent) {
    const anchor = parent.steps[Math.floor(random() * parent.steps.length)];
    const radius = 1 + Math.floor(random() * 4);
    const dropRate = random() ** 3 * 0.35;
    for (const step of parent.steps) {
      const nearby = step.startRow <= anchor.endRow + radius && step.endRow >= anchor.startRow - radius &&
        step.startCol <= anchor.endCol + radius && step.endCol >= anchor.startCol - radius;
      if ((nearby && random() < 0.8) || random() < dropRate) continue;
      const eaten = removeBox(grid, step);
      if (eaten) { score += eaten; steps.push(step); }
    }
  }
  let exhausted = false;
  do {
    const step = chooseBox(grid, random);
    if (!step) { exhausted = true; break; }
    score += removeBox(grid, step);
    steps.push(step);
  } while (performance.now() < deadline);
  return { steps, score, exhausted };
}


// Any remaining subset must have the same sum modulo 10 as the initial board.
// Ignoring rectangle geometry gives a provable bound on the number removable.
function scoreUpperBound(board) {
  const digits = board.flat().filter(Boolean);
  let minCards = [0, ...Array(9).fill(Infinity)];
  let total = 0;
  for (const n of digits) {
    total += n;
    const next = minCards.slice();
    for (let residue = 0; residue < 10; residue++) {
      const dest = (residue + n) % 10;
      next[dest] = Math.min(next[dest], minCards[residue] + 1);
    }
    minCards = next;
  }
  return digits.length - minCards[total % 10];
}

// Independent replay on fresh cells; check all coordinates and sums again.
function replay(board, steps) {
  validateBoard(board);
  const remaining = board.map(row => row.slice());
  let score = 0;
  for (const [i, step] of steps.entries()) {
    const { startRow, endRow, startCol, endCol } = step;
    if (![startRow, endRow, startCol, endCol].every(Number.isInteger) ||
        startRow < 0 || startRow > endRow || endRow >= remaining.length ||
        startCol < 0 || startCol > endCol || endCol >= remaining[0].length) {
      throw Error(`第 ${i + 1} 步框选坐标无效`);
    }
    let sum = 0;
    for (let r = startRow; r <= endRow; r++) {
      for (let c = startCol; c <= endCol; c++) {
        const n = remaining[r][c];
        sum += n;
        if (n) score++;
        remaining[r][c] = 0;
      }
    }
    if (sum !== 10) throw Error(`第 ${i + 1} 步的格子之和是 ${sum}`);
  }
  return score;
}

function solve(board, budgetMs = 2000) {
  validateBoard(board);
  if (!Number.isSafeInteger(budgetMs) || budgetMs < 1) throw Error('--ms 必须为正整数');
  let seed = 42;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let upperBound = scoreUpperBound(board);
  const start = performance.now(), deadline = start + budgetMs;
  const pool = [];
  let best = { steps: [], score: 0 }, attempts = 0;
  do {
    const parent = pool.length && random() > 0.04 ? pool[Math.floor(random() * pool.length)] : null;
    const child = perturb(board, parent, random, deadline);
    if (child.score > best.score) best = child;
    attempts++;
    if (!child.steps.length && child.exhausted) upperBound = 0;
    if (best.score === upperBound) break;
    if (pool.length < 10) pool.push(child);
    else {
      const slot = Math.floor(random() * pool.length);
      if (child.score >= pool[slot].score || random() < 0.025) pool[slot] = child;
    }
  } while (performance.now() < deadline);
  if (replay(board, best.steps) !== best.score) throw Error('本地回放核分失败');
  return { score: best.score, upperBound, provenOptimal: best.score === upperBound,
    coordinateBase: 0, steps: best.steps, attempts, ms: Math.round(performance.now() - start) };
}

module.exports = { solve, replay };
if (require.main === module) {
  const usage = 'node ten.js --board 棋盘.json [--ms 毫秒]（--board - 从标准输入读取；行列从 0 开始，含矩形两端。）';
  try {
    const args = process.argv.slice(2);
    if (args.includes('--help')) console.log(usage);
    else {
      let file, budget = 2000;
      for (let i = 0; i < args.length;) {
        const flag = args[i++], value = args[i++];
        if (!['--board', '--ms'].includes(flag) || !value || value.startsWith('--')) throw Error(usage);
        if (flag === '--board') file = value;
        else budget = Number(value);
      }
      if (!file) throw Error(usage);
      const input = JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8'));
      console.log(JSON.stringify(solve(input?.board ?? input, budget)));
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
