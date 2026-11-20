"use strict";

const {boardTiles} = require("./board");
const {shuffleFromSeed} = require("./util/shuffle");

// Reproduce the ordinary deal used by this project's map format. The seed and
// counts belong to the same round as the template. Never advance the game's RNG.
function prepareReplayBoard(round) {
  const level = round.level1 ?? round;
  const board = round.level1 ? {...level, level:1, mode:level.mode ?? round.mode,
    gameType:level.gameType ?? round.gameType} : level;
  const blocks = boardTiles(board);
  const blank = blocks.filter(tile => tile.type === 0 || tile.type == null).length;
  if (!blank) return {board};
  if (board.goldBlockData?.collectCount || blocks.some(tile => tile.metaType || tile.moldType) ||
      board.tray?.length || board.moveOut || Object.values(board.moveOutSlots ?? {}).some(stack => stack.length))
    return {board, reason:"这份模板含特殊规则或已有操作，需要游戏生成的完整牌面"};
  const seed = level.map_seed ?? round.map_seed;
  if (!Array.isArray(seed) || seed.length !== 4 || !Array.from(seed).every(word =>
    Number.isInteger(word) && word >= -0x80000000 && word <= 0xffffffff))
    return {board, reason:"缺少这盘第二关的有效发牌种子"};
  const counts = Object.entries(board.blockTypeData ?? {}).map(([key, count]) => [Number(key), count]);
  if (!counts.length || counts.some(([type, n]) => !Number.isSafeInteger(type) || type <= 0 ||
      !Number.isSafeInteger(n) || n < 0) || new Set(counts.map(([type]) => type)).size !== counts.length ||
      counts.reduce((sum, [,n]) => sum + n * 3, 0) !== blank)
    return {board, reason:"模板的图案组数与待配牌数不符或缺失"};
  const deck = [];
  for (const [type, n] of counts.sort(([a], [b]) => a-b)) {
    for (let i = 0; i < n * 3; i++) deck.push(type);
  }
  shuffleFromSeed(deck, seed);
  let at = 0;
  const dealt = blocks.map(tile => {
    if (tile.type != null && tile.type !== 0) return {...tile};
    return {...tile, type:deck[at++]};
  });
  return {board:{...board, blocks:dealt, seededDeal:true}};
}

// First-party builds can expose the deal on this particular level template
// without changing its tiles or serializing preview data with the game map.
function publishSecondLevelPreview(levelMap, seed) {
  const result = prepareReplayBoard({...levelMap, level:1, map_seed:seed ?? levelMap.map_seed});
  let preview;
  if (!result.reason) {
    preview = {blocks:boardTiles(result.board).map(tile => ({...tile})), seededDeal:result.board.seededDeal === true};
    for (const field of ["minBlockNum","boardOrder","dynamicOrder","rngState","goldBlockData","goldUsed","goldCollectCount",
      "tray","trayLimit","moveOut","moveOutSlots","gameIsWin","gameIsStop","assists"]) {
      const value = levelMap[field];
      if (value != null) preview[field] = typeof value === "object" ? JSON.parse(JSON.stringify(value)) : value;
    }
  }
  Object.defineProperty(levelMap, "replayBoard", {value:preview, configurable:true});
  return result.reason;
}

module.exports = {prepareReplayBoard, publishSecondLevelPreview};
