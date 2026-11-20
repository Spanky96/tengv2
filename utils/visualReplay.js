"use strict";
const { readBoard } = require("../sheep-solver/board");
const { analyzeSnapshot, checkMode } = require("./analyzeCli");
const { replay } = require("../sheep-solver/analyze");
const { solve } = require("../ten");

function classicView(input, game, budgetMs, previousSteps) {
  let board = readBoard(input);
  if (board.status) return { game, ...board, actions: [] };
  const actions = [];
  function recordTurn(replayedBoard, before, tile, turn) {
    board = replayedBoard;
    const after = turn.state;
    if (turn.parked) {
      actions.push({kind:turn.kind, parked:turn.parked.map(i => [i, after.types[i]]),
        removed:[], changes:[], gold:[], tray:after.tray});
      return;
    }
    const changes = [];
    if (before.types !== after.types) {
      for (const i of board.dynamicOrder) {
        if (before.types[i] !== after.types[i]) changes.push([i, after.types[i]]);
      }
    }
    const gold = [];
    if (before.alien) {
      for (const [i, pieces] of before.alien.pieces.entries()) {
        const next = after.alien?.pieces[i] || 0;
        if (pieces !== next) gold.push([i, next]);
      }
    }
    actions.push({ tile, type: before.types[tile], removed: turn.removed, changes, gold, tray: after.tray });
  }
  let verdict;
  if (previousSteps) {
    checkMode(input, game);
    const started = performance.now();
    const initialBoard = board;
    try {
      replay(board, previousSteps, recordTurn);
      verdict = {status:"solved", ms:Math.round(performance.now()-started), assumption:board.assumption};
    } catch {
      // The second deal can change faces, effects or the initial tray.
      actions.length = 0;
      board = initialBoard;
    }
  }
  if (!verdict) verdict = analyzeSnapshot(input, budgetMs, game, recordTurn);
  const art = {};
  for (const b of [...board.blocks, ...(input.tray ?? [])]) {
    if (typeof b.artPath === "string" && /^block\/(daily|theme\d+)\/block_\d+$/.test(b.artPath))
      art[b.type] = b.artPath;
  }
  const tiles = board.blocks.map((b) => ({
    id: b.id,
    type: b.type,
    x: b.rol,
    y: b.row,
    layer: b.layer,
    slot: b.sideSlot,
    depth: b.depth,
    special: b.metaType || 0,
    pieces: b.metaData || 0,
    ...(b.parked ? {parked:true} : {}),
  }));
  return {
    game,
    assists:{moveThree:Boolean(input.assists?.moveThree ?? true),revive:Boolean(input.assists?.revive ?? true)},
    status: verdict.status,
    reason: verdict.reason,
    assumption: verdict.assumption,
    ms: verdict.ms,
    tiles,
    art,
    spacing: board.spacing,
    tray: board.initial.tray,
    actions,
  };
}

function createReplay(input, game, budgetMs, previousSteps) {
  if (game !== "ten") {
    const plan = classicView(input, game, budgetMs, previousSteps);
    if (Number.isSafeInteger(input.level)) plan.level = input.level;
    return plan;
  }
  const grid = input?.board ?? input;
  const { steps, score, upperBound, ms } = solve(grid, budgetMs);
  const remaining = grid.map((row) => row.slice());
  const actions = steps.map((rect) => {
    const digits = [];
    for (let r = rect.startRow; r <= rect.endRow; r++) {
      for (let c = rect.startCol; c <= rect.endCol; c++) {
        if (remaining[r][c]) digits.push(remaining[r][c]);
        remaining[r][c] = 0;
      }
    }
    return { ...rect, digits };
  });
  return { game, status: "solved", grid, actions, score, upperBound, ms };
}

module.exports = { createReplay };
