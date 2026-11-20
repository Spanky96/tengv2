"use strict";

const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { readGameSnapshot } = require("./utils/devtoolsSession");
const { readBoard, boardTiles } = require("./sheep-solver/board");
const { prepareReplayBoard } = require("./sheep-solver/deal");
const { checkMode } = require("./utils/analyzeCli");
const { playerId } = require("./services/player");
const { backgroundSolve } = require("./utils/backgroundSolve");
const { createMatch, roundBoard } = require("./live/match");
const { createWindowRun } = require("./live/windowRun");
const { assistMask, MOVE_THREE, REVIVE } = require("./sheep-solver/assists");
const { connectRound } = require("./live/gameClient");
const { localBoard } = require("./live/localBoard");

const root = path.join(__dirname, "web");
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json",
};

async function payload(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new Error("请求格式应为 JSON");
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 2 * 1024 * 1024) throw new Error("棋盘文件超过 2 MB");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks));
  } catch {
    throw new Error("无法解析 JSON 数据");
  }
}

function waitingLayout(board) {
  if (!Array.isArray(board?.blocks) || !board.blocks.length) return {};
  const tiles = board.blocks.map(b => ({x:b.rol, y:b.row, layer:b.layer, type:b.type || 0}));
  if (!tiles.every(t => [t.x, t.y, t.layer].every(Number.isSafeInteger))) return {};
  return {tiles, spacing:board.minBlockNum || 8, tray:[]};
}

function createWebServer({ loginMethod, readPlayer, readSnapshot = readGameSnapshot, solveBoard = backgroundSolve, windowRun = createWindowRun({readSnapshot, solveBoard}) }) {
  const match = createMatch();
  const clientPath = "/broadcast/client/" + randomBytes(24).toString("hex");
  let localRound;
  let joining = false;
  const savedBoards = new Map();
  function saveBoard(id, entry) {
    savedBoards.set(id, entry);
    if (savedBoards.size > 12) savedBoards.delete(savedBoards.keys().next().value);
    return id;
  }
  async function readLiveBoard(body, session, signal) {
    const {game} = body;
    const classic = game !== "ten";
    const waiting = classic && body.waitForSecond === true;
    let account;
    async function verifyAccount() {
      const local = await readSnapshot("player", session.endpoint, {signal});
      if (!account || playerId(local.uid) !== account) throw new Error("微信当前账号与输入的 token 不匹配，可导入棋盘文件");
    }
    if (session.token) {
      account = (await readPlayer(session, {signal})).uid;
      signal.throwIfAborted();
      await verifyAccount();
    }
    for (;;) {
      signal.throwIfAborted();
      const state = match.view();
      if (!body.login && state.source === "game" && state.game === game && ["ready","running","paused"].includes(state.phase))
        return {reply:{...state.plan, executionId:state.id, executionSource:"game"}};
      let board;
      try {
        board = await readSnapshot(classic ? "classic" : "ten", session.endpoint, {signal, secondLevel:classic});
      } catch (err) {
        if (!waiting || !err.transient) throw err;
        await delay(1000, undefined, {signal});
        continue;
      }
      signal.throwIfAborted();
      if (!classic) return {board};
      checkMode(board, game);
      if (board.level !== 0 && !board.pendingDeal) {
        if (waiting && board.level !== 1) throw new Error("当前棋盘无法确认为第二关，请重新读取微信棋盘");
        if (waiting && session.token) await verifyAccount();
        return {board};
      }
      if (!waiting || !body.activeOnly) {
        let layout = {}, reason;
        if (board.level1) {
          const prepared = prepareReplayBoard(board);
          const next = prepared.board;
          checkMode(next, game);
          const blocks = boardTiles(next);
          layout = waitingLayout({...next, blocks});
          reason = prepared.reason;
          if (!reason && blocks.length) {
            try {
              const parsed = readBoard(next);
              if (!parsed.status) return {board:next, preview:true};
              reason = parsed.reason;
            } catch { reason = "预载棋盘的编号或坐标尚不完整"; }
          }
        }
        const reply = {game, level:1, activeLevel:board.level, status:"waiting-level", reason, actions:[], ...layout};
        // A template can gain faces without gaining tiles. Let the page repaint
        // as soon as any displayed face, position or waiting reason changes.
        const layoutVersion = createHash("sha256").update(JSON.stringify(reply)).digest("base64url");
        const changed = body.layoutVersion ? layoutVersion !== body.layoutVersion : layout.tiles?.length && !body.haveLayout;
        if (!waiting || changed) return {reply:{...reply, layoutVersion}};
      }
      await delay(1000, undefined, {signal});
    }
  }

  async function receive(body, source, signal) {
    if (body.op !== "join") return match.client(body, source);
    if (joining || ["ready", "running", "paused"].includes(match.view().phase))
      throw new Error("已有对局连接，请先结束当前对局");
    if (!["daily", "topic", "ten"].includes(body.game)) throw new Error("未知玩法");
    if (source === "game" && body.game !== "ten" && body.board?.level === 0)
      return {skippedLevel:0};
    if (windowRun.active()) throw new Error("当前正在操作游戏窗口");
    joining = true;
    try {
      const plan = await solveBoard(roundBoard(body), body.game, 2000, signal);
      signal?.throwIfAborted();
      return match.client(body, source, plan);
    } finally { joining = false; }
  }
  const server = http.createServer(async (req, res) => {
    const controller = new AbortController();
    const {signal} = controller;
    res.once("close", () => { if (!res.writableEnded) controller.abort(); });
    const send = (code, body, type = "application/json") => {
      if (res.destroyed || res.writableEnded) return;
      const caching = type.startsWith("image/") ? "private, max-age=3600" : "no-store";
      res.writeHead(code, {
        "Content-Type": type,
        "Cache-Control": caching,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      });
      res.end(type === "application/json" && !Buffer.isBuffer(body) ? JSON.stringify(body) : body);
    };
    try {
      const host = "127.0.0.1:" + req.socket.localPort;
      const url = req.url.split("?")[0];
      if (
        req.headers.host !== host ||
        (url !== clientPath && req.headers.origin && req.headers.origin !== "http://" + host)
      ) {
        return send(403, { error: "仅支持本机页面访问" });
      }
      if (url === "/api/broadcast" && req.method === "GET") {
        const known = new URL(req.url, "http://" + host).searchParams.get("known");
        return send(200, match.view(known));
      }
      if (url === clientPath && req.method === "POST")
        return send(200, await receive(await payload(req), "game", signal));
      if (url === "/api/execution") {
        const query = new URL(req.url, "http://" + host).searchParams;
        const state = match.view(query.get("known"));
        if (req.method === "GET") {
          const window = windowRun.view(windowRun.active() ? null : query.get("id"), query.get("known"));
          if (window && (windowRun.active() || state.source !== "game" || query.get("id") === window.id))
            return send(200, window);
          return send(200, state.source === "game" ? state : { phase: "offline" });
        }
        if (req.method === "POST") {
          const {action, id} = await payload(req);
          if (!["start","pause","stop"].includes(action)) throw new Error("未知操作");
          if (windowRun.has(id)) {
            if (action === "start" && (joining || ["ready","running","paused"].includes(state.phase)))
              throw new Error("已有游戏端接入，请先结束当前对局");
            return send(200, windowRun.control(action, id));
          }
          if (state.source !== "game") throw new Error("当前没有已连接的游戏对局");
          return send(200, match.control(action, id));
        }
      }
      if (url === "/api/broadcast" && req.method === "POST") {
        const { action, id, game, board: uploaded } = await payload(req);
        if (action === "example" || action === "file") {
          const file = { daily: "classic-18", topic: "classic-219", ten: "ten" }[game];
          if (!["daily", "topic", "ten"].includes(game)) throw new Error("请选择表演赛玩法");
          const board = action === "file" ? uploaded :
            JSON.parse(await fs.readFile(path.join(root, "examples", file + ".json"), "utf8"));
          if (!board || typeof board !== "object") throw new Error("棋盘文件缺少数据");
          localRound = await connectRound({
            game,
            ...localBoard(game, board),
            intervalMs: 650,
            moveIntervalMs: 650,
            request: async (_, body) => receive(body, "local"),
          });
          return send(200, match.view());
        }
        if (!["start", "pause", "stop"].includes(action)) throw new Error("未知导播指令");
        return send(200, match.control(action, id));
      }
      if (req.method === "GET") {
        const file = ["/", "/director", "/watch"].includes(url) ? "index.html" : url.slice(1);
        if (
          !["index.html", "style.css", "app.js"].includes(file) &&
          !/^tiles\/[\w-]+\.(png|webp|json)$/.test(file)
        )
          return send(404, { error: "未找到资源" });
        try {
          return send(200, await fs.readFile(path.join(root, file)), types[path.extname(file)]);
        } catch {
          return send(404, { error: "未找到资源" });
        }
      }
      if (req.method !== "POST" || !["/api/player", "/api/solve"].includes(url))
        return send(404, { error: "未找到请求" });
      const body = await payload(req);
      const session = loginMethod(String(body.login || "").trim());
      if (url === "/api/player")
        return send(200, await readPlayer(session, { refresh: body.refresh === true, signal }));
      const { game, source } = body;
      if (!["daily", "topic", "ten"].includes(game)) throw new Error("未知的玩法");
      let input;
      let preview = false;
      if (body.retryId) {
        const saved = savedBoards.get(body.retryId);
        if (!saved?.board || saved.game !== game || saved.source !== source) throw new Error("之前的棋盘已过期，请重新读取");
        input = saved.board;
        preview = saved.preview;
      } else if (source === "example") {
        const file = game === "ten" ? "ten" : body.size === 18 ? "classic-18" : "classic-219";
        input = JSON.parse(await fs.readFile(path.join(root, "examples", file + ".json"), "utf8"));
      } else if (source === "file") {
        input = body.board;
        if (game !== "ten" && input) {
          if (input.level === 0 && !input.level1)
            throw new Error("这份文件只包含第一关，请读取微信棋盘或导入第二关数据");
          checkMode(input, game);
          const prepared = prepareReplayBoard(input);
          if (prepared.reason) return send(200, {game, level:prepared.board.level, status:"unknown", actions:[], reason:prepared.reason});
          input = prepared.board;
        }
      } else if (source === "live") {
        const live = await readLiveBoard(body, session, signal);
        if (live.reply) return send(200, live.reply);
        input = live.board;
        preview = live.preview === true;
      } else throw new Error("请选择棋盘来源");
      if (!input || typeof input !== "object") throw new Error("棋盘文件缺少数据");
      const original = input;
      if (game !== "ten" && body.assists) {
        const mask = assistMask(input.assists) & assistMask(body.assists);
        input = {...input, assists:{moveThree:Boolean(mask & MOVE_THREE), revive:Boolean(mask & REVIVE)}};
      }
      const budget = body.budget ?? (game === "ten" ? 2000 : 8000);
      const maximum = body.retryId ? 60000 : 15000;
      if (!Number.isInteger(budget) || budget < 1 || budget > maximum)
        throw new Error("搜索预算须在 1 至 " + maximum + " 毫秒之间");
      signal.throwIfAborted();
      const previous = source === "live" && !preview && input.level === 1 && savedBoards.get(body.previewId);
      const plan = await solveBoard(input, game, budget, signal, previous?.game === game ? previous.steps : undefined);
      signal.throwIfAborted();
      if (input.seededDeal) plan.seededDeal = true;
      if (preview) {
        plan.preview = true;
        plan.executionUnavailable = "微信进入第二关并核对实盘后，即可在游戏中执行。";
        if (plan.status === "solved") {
          const steps = plan.actions.map(a => {
            if (a.parked) return {kind:a.kind};
            const tile = plan.tiles[a.tile];
            return tile.parked ? {kind:"side", slot:tile.slot, type:a.type} : tile.id;
          });
          plan.previewId = saveBoard(randomBytes(16).toString("hex"), {game, steps});
        }
      }
      if (plan.reason === "timeout" && game !== "ten") {
        const retryId = body.retryId || randomBytes(16).toString("hex");
        saveBoard(retryId, {game, source, board:original, preview});
        return send(200, {...plan, retryId});
      }
      if (source === "file" && plan.seededDeal) plan.executionUnavailable = "按种子还原的走法可先预览，读取微信实盘后核对执行。";
      if (preview || plan.executionUnavailable || source === "example" || plan.status !== "solved") return send(200, plan);
      const executionUnavailable = windowRun.unavailableReason(plan);
      if (executionUnavailable) return send(200, {...plan, executionUnavailable});
      return send(200, {...plan, executionId:windowRun.prepare(plan, source, session.endpoint), executionSource:"window"});
    } catch (e) {
      return send(400, { error: e.message || "读取棋盘失败" });
    }
  });
  server.on("close", () => {
    windowRun.close();
    localRound?.close().catch(() => {});
  });
  server.broadcastClientPath = clientPath;
  return server;
}

async function startWeb(deps, { port = 0, open = true } = {}) {
  const server = createWebServer(deps);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const url = "http://127.0.0.1:" + server.address().port + "/";
  console.log("羊了个羊 · 棋盘回放\n" + url + "\n保持此终端运行，按 Ctrl+C 关闭网页服务。");
  console.log("游戏端配对地址 " + url.slice(0, -1) + server.broadcastClientPath);
  if (open) {
    const [cmd, args] =
      process.platform === "darwin"
        ? ["open", [url]]
        : process.platform === "win32"
          ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
          : ["xdg-open", [url]];
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => console.log("请在浏览器中打开上面的本机地址。"));
    child.unref();
  }
  return server;
}
module.exports = { createWebServer, startWeb };
