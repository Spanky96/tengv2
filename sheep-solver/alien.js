"use strict";

const { nextRandom } = require("./color-change");

const inactive = { status: "ok", state: null };
const unknown = reason => ({ status: "unknown", reason });

// blocks is the stable board in chessboard.foreachBlockComponent order.
// Parts are lost only while a gold tile is lit. A zero-part tile is ordinary.
function initAlien(blocks, snapshot) {
  const threshold = snapshot.goldBlockData?.collectCount;
  const hasGold = blocks.some(block => block.metaType === 3);
  if (!threshold && !hasGold) return inactive;
  if (!Number.isSafeInteger(threshold) || threshold <= 0)
    return unknown("missing-gold-threshold");
  if (blocks.some(block => block.metaType == null)) return unknown("missing-tile-meta");
  const pieces = blocks.map(block => block.metaType === 3 ? block.metaData : 0);
  if (pieces.some(n => !Number.isInteger(n) || n < 0 || n > 4))
    return unknown("missing-gold-pieces");

  const count = snapshot.goldCollectCount;
  const liveGold = pieces.filter(n => n > 0).length;
  if (Number.isInteger(count) && count >= threshold) return unknown("pending-alien-effect");
  if (!liveGold) return inactive;
  if (snapshot.goldUsed) return unknown("inconsistent-gold-state");
  if (!Number.isSafeInteger(count) || count < 0) return unknown("missing-gold-count");
  if (liveGold + count < threshold) return inactive;
  if (snapshot.moveOut != null && snapshot.moveOut !== blocks.filter(b => b.sideSlot > 0).length)
    return unknown("missing-alien-move-out");
  if (blocks.some(block => ![0, 1, 2, 3].includes(block.metaType)))
    return unknown("combined-special-tiles");
  // A card moved from the tray to a side pile has already been picked. A
  // changing face must have been fixed and a gold card stripped of its parts.
  if (blocks.some(b => b.sideSlot > 0 && (b.metaType === 2 || (b.metaType === 3 && b.metaData > 0))))
    return unknown("unsettled-alien-move-out");
  if (!Array.isArray(snapshot.boardOrder)) return unknown("missing-alien-board-order");
  return { status: "ok", state: { pieces, count, threshold } };
}

// The caller has selected picked and resolved any natural consecutive triples.
// visibleBefore uses the masks from before the click, since refreshMask happens
// after onAfterBlockRemoved. remaining includes both the board and side piles.
function afterAlienPick(state, { blocks, picked, visibleBefore, remaining, types, tray, rng }) {
  const result = { status: "ok", state, remaining, tray, rng, removed: [], triggered: false };
  if (!state) return result;
  const count = state.count + Number(state.pieces[picked] > 0);
  if (count < state.threshold) {
    const pieces = state.pieces.slice();
    pieces[picked] = 0;
    let liveGold = 0;
    for (let i = 0; i < pieces.length; i++) {
      if (!pieces[i]) continue;
      if (!blocks[i].sideSlot && (visibleBefore & (1n << BigInt(i)))) pieces[i]--;
      if (pieces[i] > 0) liveGold++;
    }
    result.state = count + liveGold >= state.threshold ?
      { pieces, count, threshold: state.threshold } : null;
    return result;
  }

  // The client iterates tray runs and fills each run to three. If two runs
  // share a type, it can enqueue the same board tile more than once. The
  // resulting animation cannot be reduced to a guaranteed settled removal.
  const needs = new Map();
  for (let i = 0; i < tray.length; i++) {
    const type = tray[i];
    if (i && tray[i - 1] === type) {
      needs.set(type, needs.get(type) - 1);
      if (needs.get(type) <= 0) return unknown("unsettled-alien-tray");
    } else {
      if (needs.has(type)) return unknown("split-alien-tray");
      needs.set(type, 2);
    }
  }

  result.state = null;
  result.triggered = true;
  const next = Array.isArray(rng) && rng.length === 4 && rng.every(Number.isInteger) ? rng.slice() : null;
  const candidates = [];
  const side = [];
  for (let i = 0; i < types.length; i++) {
    if (!(remaining & (1n << BigInt(i))) || blocks[i].metaType === 2) continue;
    if (blocks[i].sideSlot > 0) side.push(i);
    else candidates.push(i);
  }
  if (!needs.size) {
    // With no tray and no eligible main-board tile the client calls no
    // animation or unlock callback. An already-cleared board has won earlier
    // in the click. Otherwise we cannot advance to a playable stable state.
    if (!candidates.length) return remaining ? unknown("empty-alien-target") : result;
    if (!next) return unknown("missing-alien-rng");
    const index = Math.floor(nextRandom(next) * candidates.length);
    needs.set(types[candidates[index]], 3);
  }

  // The caller appends side stacks by slot number, bottom-to-top in each.
  side.sort((i, j) => blocks[i].sideSlot - blocks[j].sideSlot || blocks[i].depth - blocks[j].depth);
  const remainingTray = [];
  for (const [type, needed] of needs) {
    const matches = candidates.filter(i => types[i] === type);
    let selected;
    if (matches.length < needed) {
      const extra = side.filter(i => types[i] === type).slice(0, needed - matches.length);
      selected = matches.concat(extra);
    } else {
      if (!next) return unknown("missing-alien-rng");
      // Partial shuffle from the end includes a draw for i=0.
      for (let i = matches.length - 1; i >= matches.length - needed; i--) {
        const j = Math.floor(nextRandom(next) * (i + 1));
        [matches[i], matches[j]] = [matches[j], matches[i]];
      }
      selected = matches.slice(-needed);
    }
    for (const i of selected) {
      result.removed.push(i);
      result.remaining &= ~(1n << BigInt(i));
    }
    if (selected.length < needed) {
      const leftovers = 3 - needed + selected.length;
      for (let i = 0; i < leftovers; i++) remainingTray.push(type);
    }
  }
  result.tray = remainingTray;
  result.rng = next ?? rng;
  return result;
}

module.exports = { initAlien, afterAlienPick };
