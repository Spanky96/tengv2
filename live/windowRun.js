"use strict";
const {spawn} = require("node:child_process");
const {randomUUID} = require("node:crypto");
const readline = require("node:readline");
const path = require("node:path");
const {setTimeout: delay} = require("node:timers/promises");
const {isDeepStrictEqual} = require("node:util");
const {backgroundSolve} = require("../utils/backgroundSolve");
const {checkpoints, position} = require("./match");
const {checkMode} = require("../utils/analyzeCli");

function sameClassicRound(run, snapshot) {
  const {plan, cursor} = run;
  checkMode(snapshot, plan.game);
  if (plan.level != null && snapshot.level !== plan.level) return false;
  const remaining = new Map(plan.tiles.filter(t => !t.slot).map(t => [t.id,t]));
  for (const step of plan.actions.slice(0, cursor)) {
    if (!step.parked) for (const i of [step.tile,...step.removed]) remaining.delete(plan.tiles[i].id);
  }
  return snapshot.minBlockNum === plan.spacing && snapshot.blocks?.length > 0 && snapshot.blocks.every(b => {
    const t = remaining.get(b.id);
    return t && t.x === b.rol && t.y === b.row && t.layer === b.layer && t.special === (b.metaType || 0) &&
      (t.special === 2 || t.type === b.type);
  });
}

function gridAt(plan, cursor) {
  const grid = plan.grid.map(row => row.slice());
  for (const rect of plan.actions.slice(0, cursor))
    for (let r = rect.startRow; r <= rect.endRow; r++) grid[r].fill(0, rect.startCol, rect.endCol + 1);
  return grid;
}

// A legal gesture clears digits summing to ten without moving any other cell.
function movesSince(expected, actual) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return null;
  let sum = 0;
  for (const [r,row] of expected.entries()) {
    if (!Array.isArray(actual[r]) || actual[r].length !== row.length) return null;
    for (const [c,n] of row.entries()) {
      if (actual[r][c] === n) continue;
      if (actual[r][c] !== 0) return null;
      sum += n;
    }
  }
  return sum % 10 === 0 ? sum / 10 : null;
}

function createWindowRun({readSnapshot = require("../utils/devtoolsSession").readGameSnapshot,
  solveBoard = backgroundSolve, now = Date.now,
  launch = () => spawn("python3", ["-B", "-u", path.join(__dirname, "planned_screen.py")], {
  stdio:["pipe","pipe","pipe"],
})} = {}) {
  const runs = new Map();
  let current;
  const active = () => current && ["running", "paused"].includes(current.phase);
  function unavailableReason(plan) {
    if (!plan.actions.length) return "当前棋盘没有待执行的步骤。";
    if (process.platform !== "darwin") return "窗口操作需要 macOS，也可以连接游戏端执行。";
    if (plan.game === "ten" && (plan.grid.length !== 16 || plan.grid[0].length !== 10))
      return "微信擂台使用 16 行 × 10 列的数字盘。此尺寸的棋盘可在网页预览。";
  }
  function prepare(plan, boardSource, endpoint, interrupted) {
    for (const [id, run] of runs)
      if (run !== current && run.plan.game === plan.game) runs.delete(id);
    const run = {id:interrupted?.id || randomUUID(), plan, boardSource, endpoint, phase:"ready", cursor:0, pending:false,
      version:0, confirmedBefore:0, pauseVersion:0};
    if (interrupted) {
      if (active() || !Number.isInteger(interrupted.cursor) || interrupted.cursor < 0 || interrupted.cursor > plan.actions.length)
        throw new Error("无法恢复该执行进度");
      const phase = ["paused","stopped","finished"].includes(interrupted.phase) ? interrupted.phase : "error";
      Object.assign(run, {cursor:interrupted.cursor, phase, reason:interrupted.reason,
        confirmedBefore:interrupted.confirmedBefore || 0});
      current = run;
    }
    runs.set(run.id, run);
    return run.id;
  }
  function view(id, known) {
    const run = runs.get(id) || (!id ? current : undefined);
    if (!run) return;
    const planKey = run.version ? run.id + "/" + run.version : run.id;
    return {id:run.id, game:run.plan.game, source:"window", boardSource:run.boardSource, phase:run.phase, cursor:run.cursor,
      total:run.plan.actions.length, pending:run.pending, reason:run.reason,
      lastBoardReadFailed:Boolean(run.classicRetryAt),
      recoverable:run.phase === "error" && (run.plan.game === "ten" || run.boardSource === "live"), confirmedBefore:run.confirmedBefore, planKey,
      plan:known === planKey ? undefined : run.plan};
  }
  function disconnect(run) {
    const child = run.child;
    run.child = undefined;
    run.waiting = run.pending = false;
    run.controller?.abort();
    child?.kill();
  }
  function fail(run, message) {
    if (!["running","paused"].includes(run.phase)) return;
    run.phase = "error";
    run.reason = message;
    disconnect(run);
  }
  function dispatch(run) {
    if (run.phase !== "running" || !run.waiting || run.pending) return;
    run.waiting = false;
    run.pending = true;
    run.permissionVersion = run.pauseVersion;
    const classic = run.plan.game !== "ten" && run.boardSource === "live";
    run.screenCheck = classic && run.focus ? run.cursor + 1 : undefined;
    run.child.stdin.write(JSON.stringify({seq:run.cursor + 1, focus:run.focus, classic:classic || undefined}) + "\n");
    run.focus = false;
  }
  function transportUnavailable(e) {
    return e.name === "TimeoutError" || /调试通道|调试页面列表|上下文|GameIndex/.test(e.message);
  }
  async function readClassic(run, signal) {
    if (run.classicRetryAt > now()) throw new Error("上次未连通微信调试通道，正在等待下次读盘");
    for (let attempt = 0; ; attempt++) {
      try {
        const snapshot = await readSnapshot("classic", run.endpoint, {
          verifyExecution:true, signal:AbortSignal.any([signal,AbortSignal.timeout(2000)])
        });
        signal.throwIfAborted();
        run.classicRetryAt = run.classicRetryDelay = 0;
        return snapshot;
      } catch (e) {
        signal.throwIfAborted();
        if (transportUnavailable(e)) {
          run.classicRetryDelay = Math.min(30000,(run.classicRetryDelay || 2500) * 2);
          run.classicRetryAt = now() + run.classicRetryDelay;
          throw e;
        }
        // A live reply such as "牌正在移动" means transport has recovered.
        run.classicRetryAt = run.classicRetryDelay = 0;
        if (!e.transient || attempt === 1) throw e;
        await delay(300, undefined, {signal});
      }
    }
  }
  async function replyClassic(run, child, msg, signal) {
    const reply = fields => child.stdin.write(JSON.stringify({op:"classic", seq:msg.seq, ...fields}) + "\n");
    const deferred = () => !msg.after && (run.phase === "paused" || run.pauseVersion !== run.permissionVersion);
    try {
      if (deferred()) return reply({deferred:true});
      if (msg.permit) return reply({matched:"before"});
      const snapshot = await readClassic(run, signal);
      signal.throwIfAborted();
      if (deferred()) return reply({deferred:true});
      if (run.plan.level != null && run.plan.level !== snapshot.level) throw new Error("微信已切换关卡，请读取当前棋盘");
      run.stamps ??= checkpoints(run.plan);
      const hashes = new Map();
      const found = run.stamps.findIndex((point, i) => {
        if (i < run.cursor) return false;
        if (snapshot.gameIsWin && i !== run.plan.actions.length) return false;
        const key = [...point.parked].join("|");
        if (!hashes.has(key)) hashes.set(key, position(run.plan.game, snapshot, !!snapshot.gameIsWin, point.parked));
        return point.stamp === hashes.get(key);
      });
      if (found === run.cursor) {
        run.allowReplan = false;
        return reply({matched:"before"});
      }
      if (msg.after && found === run.cursor+1) return reply({matched:"after"});
      if (found < 0) {
        if (!sameClassicRound(run, snapshot)) throw new Error("微信当前牌面无法核对为原局，请结束执行并重新读取棋盘");
        if (!run.allowReplan) throw new Error("微信牌面已偏离这份走法，点继续可重新求解剩余牌面");
        run.reason = "正在按微信当前剩余牌面求解";
        const used = new Set(run.plan.actions.slice(0,run.cursor).filter(a=>a.parked).map(a=>a.kind));
        const assists = Object.fromEntries(["moveThree","revive"].map(kind => [kind,
          !used.has(kind) && Boolean(run.plan.assists?.[kind] ?? true) && Boolean(snapshot.assists?.[kind] ?? true)]));
        const plan = await solveBoard({...snapshot, assists}, run.plan.game, 8000, signal);
        signal.throwIfAborted();
        if (plan.status !== "solved" || !plan.actions.length)
          throw new Error(plan.reason === "timeout" ? "剩余牌面搜索超时，可结束执行后按剩余道具重新搜索" : plan.reason || "剩余牌面没有可执行的走法");
        run.confirmedBefore += run.cursor;
        run.plan = plan;
        run.stamps = undefined;
        run.version++;
        run.cursor = 0;
      } else run.cursor = found;
      // The old worker has a different board model. Its pending click has
      // already been reconciled. A new worker starts at the verified cursor.
      disconnect(run);
      run.allowReplan = false;
      run.reason = undefined;
      run.focus = true;
      if (run.cursor === run.plan.actions.length) run.phase = "finished";
      else if (run.phase === "running") {
        try { start(run); } catch (e) { fail(run, e.message); }
      }
    } catch (e) {
      const unavailable = transportUnavailable(e);
      if (!signal.aborted && unavailable && !msg.after) run.screenCheck = msg.seq;
      if (!signal.aborted) reply(deferred() ? {deferred:true} : {
        error:e.name === "TimeoutError" ? "微信读盘连接超时" : e.message, unavailable
      });
    }
  }
  async function readTen(run, signal) {
    for (let attempt = 1; ; attempt++) {
      try {
        const readSignal = AbortSignal.any([signal, AbortSignal.timeout(1600)]);
        const {board} = await readSnapshot("ten", run.endpoint, {signal:readSignal});
        signal.throwIfAborted();
        return board;
      } catch (err) {
        signal.throwIfAborted();
        const interrupted = err.name === "TimeoutError" || err.transient ||
          /上下文|调试通道|调试页面列表|GameIndex|当前正在框选/.test(err.message);
        if (!interrupted || attempt >= 3)
          throw new Error(err.name === "TimeoutError" ? "读取微信数字盘超时" : err.message);
        run.reason = "正在重新读取微信数字盘（" + attempt + "/2）";
        await delay(100 * attempt, undefined, {signal});
      }
    }
  }
  async function replyGrid(run, child, msg, signal) {
    const send = fields => child.stdin.write(JSON.stringify({seq:msg.seq, ...fields}) + "\n");
    const defer = () => msg.beforeDrag && (run.phase === "paused" || run.permissionVersion !== run.pauseVersion);
    try {
      if (defer()) return send({op:"grid", deferred:true});
      const board = await readTen(run, signal);
      signal.throwIfAborted();
      if (defer()) return send({op:"grid", deferred:true});
      const skipped = movesSince(gridAt(run.plan, run.cursor), board);
      if (skipped === null)
        throw new Error("当前数字与这盘不符。如果已换局，请结束本次执行并读取新棋盘");
      const cursor = run.cursor + skipped;
      const onRoute = skipped === 0 || (cursor <= run.plan.actions.length && isDeepStrictEqual(gridAt(run.plan, cursor), board));
      run.reason = undefined;
      if (onRoute && (skipped === 0 || (skipped === 1 && !msg.beforeDrag)))
        return send({op:"grid", board});

      if (onRoute) {
        run.cursor = cursor;
      } else {
        run.reason = "数字盘已变化，正在求解剩余数字";
        const plan = await solveBoard({board}, "ten", 650, signal);
        signal.throwIfAborted();
        run.confirmedBefore += cursor;
        run.plan = plan;
        run.version++;
        run.cursor = 0;
      }
      run.reason = undefined;
      run.pending = false;
      run.focus = true;
      send({op:"sync", board, actions:run.plan.actions, cursor:run.cursor});
      if (run.cursor === run.plan.actions.length) {
        run.phase = "finished";
        if (!run.plan.actions.length) run.reason = "剩余数字没有可框选的组合";
        child.stdin.end();
      }
    } catch (err) {
      if (!signal.aborted) send({op:"grid", ...(defer() ? {deferred:true} : {error:err.message})});
    }
  }
  function start(run) {
    const child = run.child = launch();
    const {signal} = run.controller = new AbortController();
    const childFailed = message => { if (run.child === child) fail(run, message); };
    child.once("error", e => childFailed(e.message));
    child.stdin.on("error", e => childFailed(e.message));
    let detail = "";
    child.stderr.setEncoding("utf8").on("data", s => { detail = (detail + s).slice(-1200); });
    child.once("close", () => childFailed(detail.trim() || "窗口执行器已退出"));
    readline.createInterface({input:child.stdout}).on("line", async line => {
      if (run.child !== child || !["running","paused"].includes(run.phase)) return;
      try {
        const msg = JSON.parse(line);
        if (msg.seq !== run.cursor + 1) throw new Error("窗口确认的步号不一致");
        if (msg.op === "read-grid" && run.plan.game === "ten" && run.pending) {
          await replyGrid(run, child, msg, signal);
        } else if (msg.op === "check-classic" && run.plan.game !== "ten" && run.boardSource === "live" && run.pending) {
          await replyClassic(run, child, msg, signal);
        } else if (msg.op === "screen-sync" && run.pending && msg.seq === run.screenCheck &&
                   Number.isInteger(msg.cursor) && msg.cursor > run.cursor && msg.cursor < run.plan.actions.length) {
          disconnect(run);
          run.cursor = msg.cursor;
          run.screenCheck = undefined;
          run.reason = undefined;
          run.focus = true;
          if (run.phase === "running") {
            try { start(run); } catch (e) { fail(run,e.message); }
          }
        } else if (msg.op === "defer" && run.pending) {
          run.pending = false;
        } else if (msg.op === "calibrated" && run.plan.game === "ten" && run.pending) {
          run.calibration = msg.calibration;
        } else if (msg.op === "request" && !run.pending && !run.waiting) {
          run.waiting = true;
          dispatch(run);
        } else if (msg.op === "notice" && run.pending) {
          run.reason = msg.reason;
        } else if (msg.op === "paused" && run.pending) {
          run.phase = "paused";
          run.pending = false;
          run.reason = msg.reason;
        } else if (msg.op === "ack" && run.pending) {
          run.cursor++;
          run.allowReplan = false;
          run.reason = undefined;
          run.pending = false;
          if (run.cursor === run.plan.actions.length) {
            run.phase = "finished";
            child.stdin.end();
          }
        } else throw new Error("窗口返回的步骤状态不一致");
      } catch (e) { childFailed(e.message); }
    });
    child.stdin.write(JSON.stringify({...run.plan, resumeCursor:run.cursor || undefined, calibration:run.calibration}) + "\n");
  }
  function control(action, id) {
    const run = runs.get(id);
    if (!run) throw new Error("走法已更新，请重新载入当前棋盘");
    const recoverable = run.phase === "error" && (run.plan.game === "ten" || run.boardSource === "live");
    if (action === "start" && (["ready","paused"].includes(run.phase) || recoverable)) {
      if (active() && current !== run) throw new Error("已有棋盘正在执行");
      current = run;
      run.allowReplan = run.phase !== "ready";
      run.phase = "running";
      run.reason = undefined;
      run.focus = true;
      if (!run.child) {
        try { start(run); } catch (e) { fail(run, e.message); }
      } else dispatch(run);
    } else if (action === "pause" && run.phase === "running") {
      run.phase = "paused";
      run.pauseVersion++;
    } else if (action === "stop" && (["ready","running","paused"].includes(run.phase) || recoverable)) {
      run.phase = "stopped";
      run.reason = undefined;
      disconnect(run);
    }
    return view(id, id);
  }
  return {prepare, unavailableReason, has:id => runs.has(id), view, control, active,
    close() { if (active()) control("stop", current.id); }};
}
module.exports = {createWindowRun};
