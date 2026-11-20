"use strict";

const { performance } = require("node:perf_hooks");
const { readBoard, covers, pick } = require("./board");
const { MOVE_THREE, REVIVE, assistMask, withAssists, parkTray } = require("./assists");
const { findGroupPlan } = require("./match-groups");

// Replay from the snapshot, checking geometric visibility from scratch. This
// does not share the search's mutable cover counters, frontier or undo stack.
function replay(board, steps, onPick) {
  if (!board.assistMask && steps.some(s => s?.kind === "moveThree" || s?.kind === "revive"))
    board = withAssists(board, assistMask(board.availableAssists));
  const byId = new Map(board.blocks.map((b, i) => [b.id, i]));
  let state = board.initial;
  for (const step of steps) {
    const alive = board.blocks.map((_, j) => j).filter(j => state.remaining & board.bit[j]);
    const visible = j => !alive.some(k => covers(board.blocks[k], board.blocks[j], board.spacing));
    if (step?.kind === "moveThree" || step?.kind === "revive") {
      const turn = parkTray(board, state, step.kind);
      if (!turn) throw new Error("回放发现不可用的道具 " + step.kind);
      if (onPick) onPick(board, state, null, turn);
      state = turn.state;
      continue;
    }
    const i = step?.kind === "side" ? alive.find(j => board.blocks[j].sideSlot === step.slot &&
      state.types[j] === step.type && visible(j)) : byId.get(step);
    if (!alive.includes(i) || !visible(i)) throw new Error("回放发现不可选的牌 " + JSON.stringify(step));
    let top = 0n;
    if (state.alien) for (const j of alive) if (visible(j)) top |= board.bit[j];
    const turn = pick(board, state, i, top);
    if (!turn.state) throw new Error("回放失败，选择了无法结算的牌 " + JSON.stringify(step));
    if (onPick) onPick(board, state, i, turn);
    state = turn.state;
  }
  if (state.remaining || state.tray.length) throw new Error("回放结束时未清盘");
}

function analyze(input, budgetMs = 2000, onPick, mask = 0, guide) {
  if (!Number.isFinite(budgetMs) || budgetMs < 0) throw new Error("搜索预算应为非负毫秒数");
  const start = performance.now();
  const deadline = start + budgetMs;
  const parsed = readBoard(input);
  const board = parsed.status ? parsed : withAssists(parsed, mask);
  let nodes = 0;
  function result(status, fields) {
    return {status, model: board.model, assumption: board.assumption, ...fields, nodes, ms: Math.round(performance.now() - start)};
  }
  if (board.status) return result(board.status, {reason: board.reason});
  const {blocks, initial, bit} = board;
  if (initial.tray.length > 7 || (initial.tray.length === 7 && !(mask & REVIVE)))
    return result("unsolvable", {reason: "槽已满"});
  const counts = new Map();
  for (const t of [...parsed.initial.types, ...initial.tray]) counts.set(t, (counts.get(t) || 0) + 1);
  if (!initial.alien && [...counts.values()].some(n => n % 3 !== 0)) {
    return result("unsolvable", {reason: "棋盘、移出区及槽内的同图案总数无法被 3 整除"});
  }
  if (!blocks.length && !initial.tray.length) return result("solved", {steps: []});
  if (performance.now() >= deadline) return result("unknown", {reason: "timeout"});

  const below = blocks.map(() => []);
  const covered = new Uint32Array(blocks.length);
  for (let i = 0; i < blocks.length; i++) {
    for (let j = 0; j < blocks.length; j++) {
      if (covers(blocks[i], blocks[j], board.spacing)) {
        below[i].push(j);
        if (initial.remaining & bit[i]) covered[j]++;
      }
    }
  }
  // Before the first triple, at most this many picks fit, counting the
  // pick that clears it. Every blocker needs its own pick.
  if (!initial.alien && !mask) {
    const reachable = new Map();
    for (const type of initial.tray) reachable.set(type, (reachable.get(type) || 0) + 1);
    for (let i = 0; i < blocks.length; i++) {
      if (covered[i] >= 7 - initial.tray.length) continue;
      const type = initial.types[i];
      reachable.set(type, (reachable.get(type) || 0) + 1);
    }
    if (![...reachable.values()].some(n => n >= 3)) {
      return result("unsolvable", {reason: "满槽前没有可触及的第一组三消"});
    }
  }
  const top = new Set(blocks.keys());
  for (const i of blocks.keys()) if (covered[i] || !(initial.remaining & bit[i])) top.delete(i);
  const grouped = initial.tray.every((type, i, tray) =>
    i === 0 || type === tray[i-1] || !tray.slice(0, i).includes(type));
  let seed = 42;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  // Try complete groups on larger boards first. Only exhaustive search
  // below can turn a failed search for a route into a proof of impossibility.
  if (grouped && !initial.alien && parsed.blocks.length >= 60 && performance.now() < deadline) {
    const now = performance.now();
    const trial = findGroupPlan(board, below, now + Math.min(1000, (deadline - now) * .55), random);
    nodes += trial.nodes;
    if (trial.steps) {
      replay(board, trial.steps, onPick);
      return result("solved", {steps:trial.steps});
    }
  }
  const dead = new Set();
  const path = [];
  let solution, uncertain, limit;
  function key(state) {
    if (!mask && !board.changeable && !state.alien && grouped) return state.remaining;
    const colors = board.changeable ? board.dynamicOrder.filter(i => state.remaining & bit[i]).map(i => state.types[i]) : [];
    return [state.remaining.toString(16), state.tray.join(","), colors.join(","),
      (board.changeable || state.alien) ? state.rng?.join(",") : "", state.alien ? JSON.stringify(state.alien) : "",
      mask ? state.assistsUsed + ":" + state.types.slice(board.firstParked).join(",") : ""].join("|");
  }

  // Only a fully explored subtree may enter the cache. Short randomized
  // restarts try other first triples before spending the budget on one branch.
  function visit(state, follow) {
    if (guide && path.length > guide.best.length) guide.best = path.slice();
    if (!state.remaining && (!state.tray.length || !mask)) {
      if (!state.tray.length) solution = path.slice();
      return true;
    }
    if (++nodes >= limit || performance.now() >= deadline) return false;
    const stateKey = key(state);
    if (dead.has(stateKey)) return true;
    const held = new Map(), seen = new Map();
    for (const t of state.tray) held.set(t, (held.get(t) || 0) + 1);
    for (const i of top) {
      const t = state.types[i];
      seen.set(t, (seen.get(t) || 0) + 1);
    }
    const options = [];
    let visible = 0n;
    for (const i of top) {
      if (state.alien) visible |= bit[i];
      if (state.tray.length >= 7) continue;
      const t = state.types[i], inTray = held.get(t) || 0;
      let opens = 0;
      for (const j of below[i]) if (covered[j] === 1) {
        const nextType = state.types[j];
        opens += (seen.get(nextType) || 0) + (held.get(nextType) || 0) === 2 ? 3 : 1;
      }
      const score = ((seen.get(t) + inTray >= 3 ? 4 : 0) + Math.min(2, inTray)) * 3 +
        Math.min(opens, 6) + Math.log1p(below[i].length) + random() * 5;
      options.push({i, score});
    }
    if (mask) {
      const kind = state.tray.length === 7 ? "revive" : "moveThree";
      const turn = parkTray(board, state, kind);
      if (turn) {
        const pressure = state.tray.length >= 5 && ![...seen].some(([t, n]) => n + (held.get(t) || 0) >= 3);
        options.push({kind, turn, score:pressure ? 25 : -1});
      }
    }
    const preferred = follow && guide.preferred[path.length];
    if (follow && preferred !== undefined) {
      for (const option of options) {
        const tile = blocks[option.i];
        option.guided = option.kind ? preferred?.kind === option.kind :
          tile.parked ? preferred?.slot === tile.sideSlot && preferred.type === state.types[option.i] : preferred === tile.id;
        if (option.guided) option.score += 100;
      }
    }
    options.sort((a, b) => b.score - a.score);
    for (const {i, kind, turn:assist, guided} of options) {
      if (assist) {
        for (const j of assist.parked) {
          top.add(j);
          for (const k of below[j]) { covered[k]++; top.delete(k); }
        }
        path.push({kind});
        const exhausted = visit(assist.state, guided);
        path.pop();
        for (const j of assist.parked) {
          top.delete(j);
          for (const k of below[j]) if (--covered[k] === 0 && (state.remaining & bit[k])) top.add(k);
        }
        if (solution || !exhausted) return false;
        continue;
      }
      const turn = pick(board, state, i, visible);
      if (turn.status === "unknown") { uncertain = turn.reason; continue; }
      if (!turn.state) continue;
      // An alien can remove even a covered tile. Only add surviving tiles
      // to the frontier, and restore exactly the entries present on arrival.
      const removed = [i, ...turn.removed];
      const wasTop = removed.filter(j => top.has(j));
      for (const j of removed) {
        top.delete(j);
        for (const k of below[j]) if (--covered[k] === 0 && (turn.state.remaining & bit[k])) top.add(k);
      }
      path.push(blocks[i].parked ? {kind:"side", slot:blocks[i].sideSlot, type:state.types[i]} : blocks[i].id);
      const exhausted = visit(turn.state, guided);
      path.pop();
      for (const j of removed) {
        for (const k of below[j]) if (covered[k]++ === 0) top.delete(k);
      }
      for (const j of wasTop) top.add(j);
      if (solution || !exhausted) return false;
    }
    if (dead.size < 150000) dead.add(stateKey);
    return true;
  }

  let slice = Math.max(300, blocks.length * 3);
  let restarts = 0;
  while (performance.now() < deadline) {
    limit = nodes + slice;
    const exhausted = visit(initial, guide?.preferred.length && restarts++ % 2 === 0);
    if (solution) {
      replay(board, solution, onPick);
      return result("solved", {steps: solution});
    }
    if (exhausted) return uncertain ? result("unknown", {reason: uncertain}) :
      result("unsolvable", {reason: mask ? "已穷尽当前可用道具下的走法" : "已穷尽当前棋盘的无道具走法"});
    slice = Math.ceil(slice * 1.5);
  }
  return result("unknown", {reason: "timeout"});
}

function analyzeWithAssists(input, budgetMs = 2000, onPick) {
  const mask = assistMask(input.assists);
  if (!mask) return analyze(input, budgetMs, onPick);
  const start = performance.now();
  const guide = {preferred:[],best:[]};
  const first = analyze(input, Math.min(2000, budgetMs * .35), onPick, 0, guide);
  if (first.status === "solved" || (first.status === "unknown" && first.reason !== "timeout")) return first;
  const left = () => Math.max(0, budgetMs - (performance.now() - start));
  let nodes = first.nodes;
  let result;
  if (mask === (MOVE_THREE | REVIVE) && left() > 0) {
    guide.preferred = guide.best;
    result = analyze(input, left() * .35, onPick, MOVE_THREE, guide);
    nodes += result.nodes;
  }
  if (result?.status !== "solved") {
    guide.preferred = guide.best;
    result = analyze(input, left(), onPick, mask, guide);
    nodes += result.nodes;
  }
  return {...result, nodes, ms:Math.round(performance.now() - start)};
}

module.exports = { analyze, analyzeWithAssists, replay };
