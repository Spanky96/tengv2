"use strict";

const { shuffleDynamic } = require("./color-change");
const { initAlien, afterAlienPick } = require("./alien");
const { REVIVE } = require("./assists");

function isId(value) {
  return Number.isSafeInteger(value) || (typeof value === "string" && value.length > 0);
}

function requireArray(value, field) {
  if (!Array.isArray(value)) throw new Error(field + " 应为数组");
  return value;
}

// A levelData template can contain undealt type=0 tiles. Their faces cannot
// be inferred from their coordinates. The live reader supplies dealt faces.
function boardTiles(input) {
  if (input.blocks !== undefined) return requireArray(input.blocks, "blocks");
  if (!input.levelData || typeof input.levelData !== "object") throw new Error("缺少 blocks 或 levelData");
  return Object.entries(input.levelData).flatMap(([layer, group]) =>
    requireArray(group.node ?? group, "levelData[" + layer + "]").map(tile => ({
      ...tile, layer: tile.layerNum ?? Number(layer), row: tile.rowNum, rol: tile.rolNum
    }))
  );
}

function indicesInOrder(ids, expected, tiles) {
  if (!Array.isArray(ids) || ids.length !== expected.length) return null;
  const byId = new Map(expected.map(i => [tiles[i].id, i]));
  const order = ids.map(id => byId.get(id));
  return order.every(i => i !== undefined) && new Set(order).size === order.length ? order : null;
}

function readBoard(input) {
  if (!input || typeof input !== "object") throw new Error("需要棋盘 JSON 对象");
  let main = boardTiles(input);
  const spacing = input.minBlockNum ?? 8;
  if (!Number.isFinite(spacing) || spacing <= 0) throw new Error("minBlockNum 必须为正数");
  for (const b of main) {
    if (!b || ![b.layer,b.row,b.rol].every(Number.isSafeInteger)) throw new Error("主盘牌缺少整数坐标 layer/row/rol");
  }
  const ids = new Set();
  function register(tile) {
    if (!isId(tile?.id) || ids.has(tile.id)) throw new Error("牌的 id 缺失或重复");
    ids.add(tile.id);
    if (!Number.isSafeInteger(tile.type) || tile.type < 0) throw new Error("牌的 type 应为非负整数");
  }
  main.forEach(register);
  if (input.boardOrder !== undefined) {
    const order = indicesInOrder(input.boardOrder, main.map((_, i) => i), main);
    if (!order) throw new Error("boardOrder 与主盘 id 不一致");
    main = order.map(i => main[i]);
  }
  const blocks = main.map(b => ({...b, sideSlot: 0, parked:false}));
  const slots = input.moveOutSlots ?? {};
  if (typeof slots !== "object" || Object.keys(slots).some(k => !["1","2","3"].includes(k))) {
    throw new Error("moveOutSlots 应按 1、2、3 分组");
  }
  for (const [key, stack] of Object.entries(slots)) {
    for (const [depth, tile] of requireArray(stack, "移出区").entries()) {
      register(tile);
      blocks.push({...tile, sideSlot: Number(key), depth, parked:false});
    }
  }
  const tray = requireArray(input.tray ?? [], "tray").map(t => {
    if (t && typeof t === "object" && t.id !== undefined) register(t);
    const type = t?.type ?? t;
    if (!Number.isSafeInteger(type) || type <= 0) throw new Error("槽内牌缺少有效图案");
    return type;
  });
  function unknown(reason) { return {status: "unknown", reason}; }
  if (input.trayLimit != null && input.trayLimit !== 7) return unknown("当前玩法的槽位上限不是 7");
  if (input.moveOut != null && input.moveOut !== blocks.length - main.length) return unknown("缺少移出区的完整牌序");
  if (blocks.some(b => b.type === 0)) return unknown("地图含尚未发牌的 type=0，请读取已展开的棋盘");
  if (blocks.some(b => ![0, 1, 2, 3].includes(b.metaType ?? 0))) return unknown("存在尚未建模的特殊牌");
  if (tray.some((t, i) => i >= 2 && t === tray[i-1] && t === tray[i-2])) return unknown("槽内三消尚未结算，请等动画结束");
  if (input.gameIsWin || (input.gameIsStop && !(input.revivePending === true && tray.length === 7)))
    return unknown("快照记录的是已停止或已结束的牌局");
  const dynamic = main.map((_, i) => i).filter(i => main[i].metaType === 2);
  if (blocks.some(b => b.sideSlot && b.metaType === 2)) return unknown("移出区含未锁定的动态牌");
  const changeable = new Set(dynamic.map(i => main[i].type)).size > 1;
  let dynamicOrder = dynamic;
  if (input.dynamicOrder !== undefined) {
    dynamicOrder = indicesInOrder(input.dynamicOrder, dynamic, blocks);
    if (!dynamicOrder) throw new Error("dynamicOrder 与当前动态牌 id 不一致");
  } else if (changeable && !input.boardOrder) {
    return unknown("动态牌缺少引擎遍历顺序 dynamicOrder");
  }
  if (input.rngState != null && !(Array.isArray(input.rngState) && input.rngState.length === 4 &&
      input.rngState.every(n => Number.isInteger(n) && n >= -2147483648 && n <= 4294967295))) {
    throw new Error("rngState 应为四个 32 位状态字");
  }
  if (changeable && !input.rngState) return unknown("动态牌缺少当前随机数状态 rngState");
  const alien = initAlien(blocks, input);
  if (alien.status === "unknown") return alien;

  const bit = blocks.map((_, i) => 1n << BigInt(i));
  return {
    blocks, spacing, bit, dynamicOrder, changeable, availableAssists:input.assists,
    assumption: main.some(b => b.metaType == null) && !input.dynamicOrder
      ? "旧快照缺少特殊牌标记，未标记牌按普通牌计算" : undefined,
    model: alien.state ? "alien" : dynamic.length ? "color-changing" : "static",
    initial: {
      remaining: (1n << BigInt(blocks.length)) - 1n, types: blocks.map(b => b.type),
      tray, rng: input.rngState?.map(n => n|0) ?? null, alien: alien.state
    }
  };
}

function covers(upper, lower, spacing) {
  if (upper.sideSlot || lower.sideSlot) {
    return upper.sideSlot === lower.sideSlot && upper.depth > lower.depth;
  }
  return upper.layer > lower.layer && Math.abs(upper.row - lower.row) < spacing &&
    Math.abs(upper.rol - lower.rol) < spacing;
}

function addToTray(tray, type) {
  const next = tray.slice();
  const matches = tray.reduce((n, t) => n + (t === type), 0);
  const pos = matches % 3 === 0 ? tray.length : tray.lastIndexOf(type) + 1;
  next.splice(pos, 0, type);
  let triples = 0;
  for (let i = 2; i < next.length; i++) {
    if (next[i] === next[i-1] && next[i] === next[i-2]) {
      next.splice(i - 2, 3);
      triples++;
      i = 1; // Removal can make two formerly separated runs adjacent.
    }
  }
  return {next, triples};
}

function pick(board, state, i, visibleBefore) {
  if (state.tray.length >= 7) return {status:"full"};
  let remaining = state.remaining ^ board.bit[i];
  let {next: tray, triples} = addToTray(state.tray, state.types[i]);
  let {types, rng, alien} = state;
  let removed = [], triggered = false;
  if (alien) {
    const result = afterAlienPick(alien, {blocks: board.blocks, picked: i, visibleBefore, remaining, types, tray, rng});
    if (result.status === "unknown") return result;
    ({remaining, tray, rng, removed, triggered, state: alien} = result);
  }
  // The alien puts the tray into its effect state before the natural triple
  // animation. That triple still clears, but skips the usual color shuffle.
  if (!triggered && triples && (board.changeable || (alien && rng))) {
    const active = board.dynamicOrder.filter(j => (remaining & board.bit[j]) !== 0n);
    for (let n = 0; n < triples && active.length > 1; n++) {
      const change = shuffleDynamic(types, active, rng);
      types = change.types;
      rng = change.rngState;
    }
  }
  if (tray.length >= 7 && !(tray.length === 7 && (board.assistMask & REVIVE) && !(state.assistsUsed & REVIVE)))
    return {status: "full"};
  return {state: {...state, remaining, tray, types, rng, alien}, removed};
}

module.exports = {readBoard, boardTiles, covers, pick};
