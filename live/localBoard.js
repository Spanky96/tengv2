"use strict";

const { readBoard, covers, pick } = require("../sheep-solver/board");
const { assistMask, withAssists, parkTray, MOVE_THREE, REVIVE } = require("../sheep-solver/assists");
const { replay: verifyRectangles } = require("../ten");

// Game-side rules for running an exhibition on a saved board. No solution
// or predicted frames are passed to this player.
function localBoard(game, input) {
  if (game === "ten") {
    const initial = input.board ?? input;
    verifyRectangles(initial, []);
    const grid = initial.map((row) => row.slice());
    return {
      readBoard: () => ({ board: grid.map((row) => row.slice()) }),
      applyMove(move) {
        if (move.kind !== "rectangle") throw new Error("需要框选动作");
        verifyRectangles(grid, [move]);
        const {startRow, startCol, endRow, endCol} = move;
        for (let r = startRow; r <= endRow; r++) grid[r].fill(0, startCol, endCol + 1);
      },
    };
  }
  const parsed = readBoard(input);
  if (parsed.status) throw new Error(parsed.reason);
  const mask = assistMask(input.assists);
  const board = withAssists(parsed, mask);
  let state = board.initial;
  const alive = (i) => Boolean(state.remaining & board.bit[i]);
  return {
    supportsAssists:true,
    readBoard() {
      const blocks = [],
        moveOutSlots = { 1: [], 2: [], 3: [] };
      board.blocks.forEach((tile, i) => {
        if (!alive(i)) return;
        const b = { ...tile, type: state.types[i] };
        if (b.metaType === 3) b.metaData = state.alien?.pieces[i] ?? 0;
        (b.sideSlot ? moveOutSlots[b.sideSlot] : blocks).push(b);
      });
      return {
        blocks,
        moveOutSlots,
        minBlockNum: board.spacing,
        tray: state.tray.slice(),
        revivePending:state.tray.length === 7,
        assists:{moveThree:Boolean(mask & MOVE_THREE && !(state.assistsUsed & MOVE_THREE)),
          revive:Boolean(mask & REVIVE && !(state.assistsUsed & REVIVE))},
        mode: game,
        boardOrder: blocks.map((b) => b.id),
        dynamicOrder: board.dynamicOrder.filter(alive).map((i) => board.blocks[i].id),
        rngState: state.rng?.slice(),
        goldCollectCount: state.alien?.count ?? 0,
        goldBlockData: input.goldBlockData,
      };
    },
    applyMove({ kind, id, type, slot }) {
      if (kind === "moveThree" || kind === "revive") {
        const turn = parkTray(board, state, kind);
        if (!turn) throw new Error("当前无法使用该道具");
        state = turn.state;
        return;
      }
      const remaining = board.blocks.map((_, j) => j).filter(alive);
      const visible = (j) => !remaining.some((k) => covers(board.blocks[k], board.blocks[j], board.spacing));
      const i = kind === "side" ? remaining.find(j => board.blocks[j].sideSlot === slot && visible(j)) :
        board.blocks.findIndex(b => b.id === id);
      if (!["tile","side"].includes(kind) || i == null || i < 0 || !alive(i) || state.types[i] !== type)
        throw new Error("目标牌已变化");
      if (!visible(i)) throw new Error("目标牌被遮挡");
      const mask = state.alien ? remaining.reduce((m, j) => (visible(j) ? m | board.bit[j] : m), 0n) : 0n;
      const turn = pick(board, state, i, mask);
      if (!turn.state) throw new Error(turn.reason || "卡槽无法结算");
      state = turn.state;
    },
  };
}
module.exports = { localBoard };
