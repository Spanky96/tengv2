"use strict";

const MOVE_THREE = 1;
const REVIVE = 2;

function assistMask(availability = {}) {
  const available = kind => {
    const value = availability[kind] ?? 1;
    if (![true, false, 0, 1].includes(value)) throw new Error(kind + " 需要为 0 或 1");
    return Boolean(value);
  };
  return (available("moveThree") ? MOVE_THREE : 0) | (available("revive") ? REVIVE : 0);
}

// Reserve stable indices for cards parked by either action. They enter the
// board only on that action, with the face they had in the tray at that time.
function withAssists(board, mask) {
  if (!mask) return board;
  const firstParked = board.blocks.length;
  const blocks = board.blocks.slice(), bit = board.bit.slice();
  const depths = [0, 0, 0];
  const ids = new Set(blocks.map(b => b.id));
  for (const b of blocks) if (b.sideSlot) depths[b.sideSlot - 1] = Math.max(depths[b.sideSlot - 1], b.depth + 1);
  const count = mask === (MOVE_THREE | REVIVE) ? 6 : 3;
  for (let n = 0; n < count; n++) {
    const column = n % 3;
    let id = "parked-" + n;
    while (ids.has(id)) id += "-";
    ids.add(id);
    bit.push(1n << BigInt(blocks.length));
    blocks.push({id, type:0, metaType:0, sideSlot:column+1, depth:depths[column]++, parked:true});
  }
  const initial = {...board.initial, assistsUsed:0, types:board.initial.types.concat(Array(count).fill(0))};
  if (initial.alien) initial.alien = {...initial.alien, pieces:initial.alien.pieces.concat(Array(count).fill(0))};
  return {...board, blocks, bit, firstParked, assistMask:mask, initial};
}

function parkTray(board, state, kind) {
  const flag = kind === "moveThree" ? MOVE_THREE : kind === "revive" ? REVIVE : 0;
  if (!(board.assistMask & flag) || state.assistsUsed & flag) return null;
  if (flag === REVIVE ? state.tray.length !== 7 : !state.tray.length || state.tray.length >= 7) return null;
  const first = board.firstParked + (state.assistsUsed ? 3 : 0);
  const lifted = state.tray.slice(0, 3), parked = [];
  const types = state.types.slice();
  let remaining = state.remaining;
  for (const [column, type] of lifted.entries()) {
    const i = first + column;
    parked.push(i);
    remaining |= board.bit[i];
    types[i] = type;
  }
  return {kind, parked, removed:[], state:{...state, types, remaining, tray:state.tray.slice(3),
    assistsUsed:state.assistsUsed | flag}};
}

module.exports = {MOVE_THREE, REVIVE, assistMask, withAssists, parkTray};
