"use strict";

const {pick} = require("./board");
const {REVIVE, parkTray} = require("./assists");

function fits(mask, slots) {
  while (mask && slots-- > 0) mask &= mask - 1n;
  return !mask;
}

// Plan up to the next triple. To reach a target tile we must also pick every
// live ancestor. Shared blockers count once, including blockers of blockers.
function findGroupPlan(board, below, deadline, random) {
  const {blocks, bit} = board;
  const level = tile => tile.sideSlot ? tile.depth : tile.layer;
  const order = Array.from(blocks.keys()).sort((i,j) => level(blocks[j]) - level(blocks[i]));
  const above = blocks.map(() => 0n), depth = blocks.map(() => 1), descendants = blocks.map(() => 0);
  for (const i of order) {
    for (const j of below[i]) above[j] |= above[i] | bit[i];
  }
  for (const i of order.slice().reverse()) {
    for (const j of below[i]) depth[i] = Math.max(depth[i], depth[j] + 1);
  }
  const index = new Map(bit.map((key,i) => [key,i]));
  for (let ancestors of above) {
    while (ancestors) {
      descendants[index.get(ancestors & -ancestors)]++;
      ancestors &= ancestors - 1n;
    }
  }
  let nodes = 0;
  function nextGroup(state, value, slotCost, heldBonus, noise) {
    const free = 7 - state.tray.length;
    const held = new Map(), choices = new Map();
    for (const type of state.tray) held.set(type, (held.get(type) || 0) + 1);
    let bestSingle, singleScore = -Infinity;
    for (const i of order) {
      if (!(state.remaining & bit[i])) continue;
      const blockers = above[i] & state.remaining;
      if (!fits(blockers, free - 1)) continue;
      const type = state.types[i];
      const score = value[i] + 2 * (held.get(type) || 0);
      if (!blockers && score > singleScore) { bestSingle = i; singleScore = score; }
      if (!choices.has(type)) choices.set(type, []);
      choices.get(type).push(blockers | bit[i]);
    }
    let group = 0n, bestScore = -Infinity;
    for (const [type, targets] of choices) {
      const inTray = held.get(type) || 0, needed = 3 - inTray;
      if (needed < 1 || needed > free || targets.length < needed) continue;
      // At most three target tiles. Enumerate combinations, not permutations.
      function combine(start, missing, picks) {
        if (missing) {
          for (let j = start; j <= targets.length - missing; j++) {
            if (performance.now() >= deadline) return;
            const union = picks | targets[j];
            if (fits(union, free)) combine(j + 1, missing - 1, union);
          }
          return;
        }
        let score = inTray * heldBonus;
        let count = 0;
        for (let rest = picks; rest; rest &= rest - 1n) {
          score += value[index.get(rest & -rest)];
          count++;
        }
        score += slotCost * (inTray - (count - needed)) + random() * noise;
        if (score > bestScore) { bestScore = score; group = picks; }
      }
      combine(0, needed, 0n);
    }
    return {group, bestSingle};
  }
  while (performance.now() < deadline) {
    let state = board.initial;
    const steps = [];
    const slotCost = 4 + 16 * random(), noise = 14 * random(), heldBonus = 9 * random();
    const depthWeight = .3 + 1.4 * random(), widthWeight = .03 + .12 * random();
    // Free peripheral tiles are useful later. Opening a tall stack while its
    // matching reserves are still available leaves more choices at the end.
    const value = depth.map((h,i) => h * depthWeight + descendants[i] * widthWeight + 2 * random());
    function park(kind) {
      const turn = parkTray(board, state, kind);
      if (!turn) return false;
      state = turn.state;
      steps.push({kind});
      return true;
    }
    while (state.remaining && performance.now() < deadline) {
      if (state.tray.length === 7) {
        if (park("revive")) continue;
        break;
      }
      nodes++;
      const {group, bestSingle} = nextGroup(state, value, slotCost, heldBonus, noise);
      if (!group) {
        if (state.tray.length >= 3 && park("moveThree")) continue;
        if (bestSingle === undefined || !(board.assistMask & REVIVE) || state.assistsUsed & REVIVE) break;
      }
      const targets = group ? order.filter(i => group & bit[i]) : [bestSingle];
      let advanced = false;
      for (const i of targets) {
        const before = state.tray.length;
        const type = state.types[i];
        const turn = pick(board, state, i);
        if (!turn.state) break;
        state = turn.state;
        const tile = blocks[i];
        steps.push(tile.parked ? {kind:"side", slot:tile.sideSlot, type} : tile.id);
        advanced = true;
        // Any triple, even one made by the blockers, can shuffle the board.
        if (state.tray.length < before || state.tray.length === 7) break;
      }
      if (!advanced) break;
    }
    if (!state.remaining && !state.tray.length) return {steps, nodes};
  }
  return {nodes};
}

module.exports = {findGroupPlan};
