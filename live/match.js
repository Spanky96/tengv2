"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { readBoard } = require("../sheep-solver/board");
const { createReplay } = require("../utils/visualReplay");

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// The game may enumerate main tiles in a different order after a removal.
// Side piles and the tray, in contrast, have a meaningful order.
function classicStamp(tiles, tray, parked = new Set()) {
  const main = [],
    sides = [[], [], []];
  for (const tile of tiles) {
    if (!tile) continue;
    if (tile.slot) {
      const stack = sides[tile.slot - 1];
      stack.push([parked.has(tile.slot + ":" + stack.length) ? null : tile.id, tile.type]);
    }
    else
      main.push(
        JSON.stringify([
          tile.id,
          tile.type,
          tile.x,
          tile.y,
          tile.layer,
          tile.special,
          tile.special === 3 ? tile.pieces : 0,
        ]),
      );
  }
  return digest([main.sort(), sides, tray]);
}

function position(game, snapshot, final = false, parked) {
  if (game === "ten") return digest(snapshot.board ?? snapshot);
  const mode = snapshot.mode ?? { 3: "daily", 4: "topic", 6: "world" }[snapshot.gameType];
  if (mode && mode !== game && !(game === "topic" && mode === "world")) throw new Error("客户端已切换玩法");
  // The game can set its victory flag in the same tick as the last removal.
  // Still require the complete final positions and tray to match the plan.
  const board = readBoard(
    final && snapshot.gameIsWin ? { ...snapshot, gameIsWin: false, gameIsStop: false } : snapshot,
  );
  if (board.status) throw new Error(board.reason);
  return classicStamp(
    board.blocks.map((b) => ({
      id: b.id,
      type: b.type,
      slot: b.sideSlot,
      x: b.rol,
      y: b.row,
      layer: b.layer,
      special: b.metaType || 0,
      pieces: b.metaData || 0,
    })),
    board.initial.tray, parked,
  );
}

function checkpoints(plan) {
  if (plan.grid) {
    const grid = plan.grid.map((row) => row.slice());
    const result = [{stamp:digest(grid)}];
    for (const a of plan.actions) {
      for (let r = a.startRow; r <= a.endRow; r++) grid[r].fill(0, a.startCol, a.endCol + 1);
      result.push({stamp:digest(grid)});
    }
    return result;
  }
  const tiles = plan.tiles.map(t => t.parked ? null : {...t});
  function checkpoint(tray) {
    const depths = [0,0,0], parked = new Set();
    for (const tile of tiles) if (tile?.slot) {
      const depth = depths[tile.slot - 1]++;
      if (tile.parked) parked.add(tile.slot + ":" + depth);
    }
    return {stamp:classicStamp(tiles, tray, parked), parked};
  }
  const result = [checkpoint(plan.tray)];
  for (const a of plan.actions) {
    for (const [i, type] of a.changes) tiles[i].type = type;
    for (const [i, pieces] of a.gold) if (tiles[i]) tiles[i].pieces = pieces;
    if (a.parked) for (const [i,type] of a.parked) tiles[i] = {...plan.tiles[i],type};
    else for (const i of [a.tile, ...a.removed]) tiles[i] = null;
    result.push(checkpoint(a.tray));
  }
  return result;
}

function moveAt(plan, cursor) {
  const a = plan.actions[cursor];
  if (plan.game === "ten") {
    const { startRow, startCol, endRow, endCol } = a;
    return { kind: "rectangle", startRow, startCol, endRow, endCol };
  }
  if (a.parked) return {kind:a.kind};
  const tile = plan.tiles[a.tile];
  return tile.parked ? {kind:"side",slot:tile.slot,type:a.type} : {kind:"tile",id:tile.id,type:a.type};
}

function roundBoard(body) {
  return body.game === "ten" || body.supportsAssists === true ? body.board :
    {...body.board, assists:{moveThree:0,revive:0}};
}

function createMatch({ now = Date.now } = {}) {
  let match;
  function fail(reason) {
    match.phase = "error";
    match.reason = reason;
    match.pending = false;
  }
  function expire() {
    if (match && !["finished", "stopped", "error"].includes(match.phase) && now() - match.seen > 20000)
      fail("游戏端已断开，请从当前牌面重新接入");
  }
  function current(id) {
    expire();
    if (!match || match.id !== id) throw new Error("对局已切换，请刷新");
    return match;
  }
  function view(known) {
    expire();
    if (!match) return { phase: "offline" };
    const { id, phase, cursor, reason, plan, pending } = match;
    return {
      id,
      phase,
      cursor,
      game: plan.game,
      source: match.source,
      total: plan.actions.length,
      reason,
      pending,
      plan: known === id ? undefined : plan,
    };
  }
  function control(action, id) {
    current(id);
    if (action === "pause" && match.phase === "running") match.phase = "paused";
    else if (action === "start" && ["ready", "paused"].includes(match.phase)) match.phase = "running";
    else if (action === "stop" && ["ready", "paused", "running"].includes(match.phase)) {
      match.phase = "stopped";
      match.reason = "导播已结束本场";
      match.pending = false;
    }
    return view(id);
  }
  function client(body, source = "game", preparedPlan) {
    expire();
    if (body.op === "join") {
      if (match && !["finished", "stopped", "error"].includes(match.phase))
        throw new Error("已有游戏端连接本场直播");
      if (!["daily", "topic", "ten"].includes(body.game)) throw new Error("未知直播玩法");
      const plan = preparedPlan ?? createReplay(roundBoard(body), body.game, 2000);
      if (plan.status !== "solved" || !plan.actions.length)
        throw new Error(plan.reason || "当前盘没有可执行的走法");
      const stamps = checkpoints(plan);
      if (position(body.game, body.board) !== stamps[0].stamp) throw new Error("开局牌面与求解结果不一致");
      match = {
        id: randomUUID(),
        source,
        plan,
        stamps,
        phase: source === "game" && body.startImmediately === true ? "running" : "ready",
        cursor: 0,
        pending: false,
        seen: now(),
      };
      return { id: match.id };
    }
    current(body.id);
    if (source !== match.source) throw new Error("客户端与本场对局不匹配");
    match.seen = now();
    if (["error", "finished", "stopped"].includes(match.phase)) return { kind: "end", reason: match.reason };
    if (body.op === "leave" || body.op === "error") {
      fail(body.op === "leave" ? "游戏端已退出" : String(body.reason || "游戏动作未完成").slice(0, 200));
      return { kind: "end" };
    }
    if (body.op === "ack" && body.seq === match.cursor && match.cursor > 0) return { kind: "wait" };
    const ack = body.op === "ack";
    if (ack && (!match.pending || body.seq !== match.cursor + 1)) throw new Error("客户端确认的步号不匹配");
    if (!ack) {
      if (body.op !== "poll") throw new Error("未知客户端消息");
      if (match.phase !== "running" || match.pending) return { kind: "wait" };
      if (!body.board) return { kind: "check" };
    }
    try {
      const at = match.cursor + (ack ? 1 : 0);
      const expected = match.stamps[at];
      if (position(match.plan.game, body.board, ack && at === match.plan.actions.length, expected.parked) !== expected.stamp)
        throw new Error("实际棋盘与走法不一致，已停止派发动作");
    } catch (e) {
      if (ack && body.settle === true) {
        match.settlingSince ??= now();
        if (now() - match.settlingSince < 5000) return {kind:"settling"};
      }
      fail(e.message);
      return { kind: "end", reason: match.reason };
    }
    if (ack) {
      match.cursor++;
      match.pending = false;
      match.settlingSince = undefined;
      if (match.cursor === match.plan.actions.length) {
        match.phase = "finished";
        return { kind: "end" };
      }
      return { kind: "wait" };
    }
    const move = moveAt(match.plan, match.cursor);
    if ((move.kind === "moveThree" || move.kind === "revive") && [false,0].includes(body.board.assists?.[move.kind])) {
      fail("游戏端显示所需道具次数已用完，请按剩余道具重新求解");
      return {kind:"end", reason:match.reason};
    }
    match.pending = true;
    return { kind: "move", seq: match.cursor + 1, move };
  }
  return { client, control, view };
}

module.exports = { createMatch, roundBoard, checkpoints, position };
