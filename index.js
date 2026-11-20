"use strict";

const readline = require("node:readline");
const {Writable} = require("node:stream");
const {parseEndpoint, readGameSnapshot} = require("./utils/devtoolsSession");
const {readTokenPlayer, playerId} = require("./services/player");
const {analyzeClassic} = require("./utils/analyzeCli");
const {getTen} = require("./getTen");

function loginMethod(text) {
  if (!text || /^[a-z][a-z\d+.-]*:/i.test(text)) {
    parseEndpoint(text);
    return {endpoint: text || undefined};
  }
  if (!/^[\x21-\x7e]+$/.test(text) || /[/]{2}/.test(text)) throw new Error("请输入个人 token 或完整的本机调试入口");
  return {token: text};
}

async function readPlayer(session, {signal, profile = token => readTokenPlayer(token, fetch, signal), snapshot = readGameSnapshot, refresh = false} = {}) {
  if (!session.token) {
    const player = await snapshot("player", session.endpoint, {signal});
    if (player.uid && (refresh || !player.topic || !player.daily)) {
      const extra = await snapshot("progress", session.endpoint, {signal}).catch(() => null);
      signal?.throwIfAborted();
      if (extra && extra.uid === player.uid) {
        return {...player, topic: extra.topic ?? player.topic, daily: extra.daily ?? player.daily};
      }
    }
    return player;
  }
  const api = await profile(session.token);
  // A player may paste a token for an account different from the one currently
  // visible in WeChat. Only merge session-only fields after an ID match.
  if (api.uid) {
    let local;
    try { local = await snapshot("player", undefined, {signal}); } catch { signal?.throwIfAborted(); }
    if (local && playerId(local.uid) === api.uid) {
      return {...api, daily: api.daily ?? local.daily, topic: api.topic ?? local.topic, ten: local.ten,
        world: local.world, nickname: api.nickname ?? local.nickname};
    }
  }
  return api;
}

function clean(value) {
  return String(value).replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}

function displayPlayer(player, print) {
  const identity = [player.nickname && clean(player.nickname), player.uid && "ID " + clean(player.uid)].filter(Boolean);
  print("\n玩家　" + (identity.join("　") || "当前会话未提供昵称或游戏 ID"));
  const status = info => typeof info?.completed === "boolean" ? (info.completed ? "已通关" : "尚未通关") : "暂无可核实记录";
  print("每日一关　" + status(player.daily));
  print("话题关　　经典话题" + status(player.topic) + "，大世界本人地图" + status(player.world));
  const ten = player.ten, parts = [];
  if (ten?.roomId != null) parts.push("擂台 " + clean(ten.roomId));
  if (ten?.plays != null) parts.push("已参与 " + ten.plays + " 次");
  if (ten?.bestScore != null) parts.push("最高 " + ten.bestScore + " 分");
  if (ten?.rank != null) parts.push(ten.rank > 0 ? "第 " + ten.rank + " 名" : "暂无排名");
  print("合了个十　" + (parts.join("，") || "本期榜单未载入，可在微信打开擂台榜后按 4 刷新"));
}

function showSolution(game, result, print) {
  if (game === "3") {
    print("当前剩余数字盘的走法可再得 " + result.score + " 分，上界 " + result.upperBound + " 分。");
    if (result.steps.length) {
      print("依次框选以下矩形，行列从 1 开始。");
      for (const [i, s] of result.steps.entries()) {
        print((i+1) + ". (" + (s.startRow+1) + "," + (s.startCol+1) + ") → (" + (s.endRow+1) + "," + (s.endCol+1) + ")");
      }
    }
  } else {
    if (result.assumption) print(result.assumption);
    if (result.status === "solved") print("已验证 " + result.steps.length + " 步　" + result.steps.map(step =>
      step?.kind === "moveThree" ? "移出三张" : step?.kind === "revive" ? "满槽复活" :
      step?.kind === "side" ? "取移出区第 " + step.slot + " 列" : step).join(" → "));
    else if (result.status === "unsolvable") print("当前设置下无法清盘。" + result.reason);
    else print("暂时无法判定。" + (result.reason === "timeout" ? "本轮搜索已超时。" : result.reason));
  }
}

async function runMenu({ask, print, loadPlayer = readPlayer, classic = analyzeClassic, ten = getTen}) {
  print("羊了个羊游戏菜单");
  for (;;) {
    const value = await ask("粘贴个人 token 或本机 DevTools 入口（回车连接本机 9333，0 退出）\n> ", true);
    if (value === null || value.trim() === "0") return;
    let session, player;
    try {
      session = loginMethod(value.trim());
      player = await loadPlayer(session);
    } catch (error) { print("登录未成功。" + error.message); continue; }

    displayPlayer(player, print);
    for (;;) {
      print("\n1 每日一关　2 话题关　3 合了个十　4 刷新进度　5 切换账号　0 退出");
      const choice = await ask("选择玩法，可在序号后附上棋盘 JSON 路径\n> ");
      if (choice === null || choice.trim() === "0") return;
      if (choice.trim() === "5") break;
      try {
        if (choice.trim() === "4") {
          player = await loadPlayer(session, {refresh: true});
          displayPlayer(player, print);
          continue;
        }
        const match = /^([123])(?:\s+(.+))?$/.exec(choice.trim());
        if (!match) { print("请输入菜单上的序号。"); continue; }
        const game = match[1];
        let file = match[2];
        if (!file && session.token) {
          const current = await readGameSnapshot("player").catch(() => null);
          const expectedId = playerId(player.uid);
          if (!expectedId || playerId(current?.uid) !== expectedId) {
            const path = await ask("本机没有匹配该账号的棋盘，请输入棋盘 JSON 路径（回车返回菜单）\n> ");
            if (path === null) return;
            if (!path.trim()) continue;
            file = path.trim();
          }
        }
        if (file === "-") throw new Error("交互菜单使用标准输入，请提供棋盘文件路径");
        const options = {endpoint: session.endpoint, file};
        const result = game === "3" ? await ten(options) :
          await classic({...options, expectedMode: game === "1" ? "daily" : "topic"});
        showSolution(game, result, print);
      } catch (error) { print("操作未完成。" + error.message); }
    }
  }
}

async function main() {
  const input = process.stdin, output = process.stdout;
  const terminal = Boolean(input.isTTY && output.isTTY);
  let muted = false;
  const echo = new Writable({write(chunk, encoding, done) {
    if (muted) done();
    else output.write(chunk, encoding, done);
  }});
  const rl = readline.createInterface({input, output: echo, terminal, historySize: 0});
  rl.on("SIGINT", () => rl.close());
  const lines = rl[Symbol.asyncIterator]();
  async function ask(prompt, hidden = false) {
    muted = hidden;
    output.write(prompt);
    try {
      const item = await lines.next();
      return item.done ? null : item.value;
    } finally {
      muted = false;
      if (hidden && terminal) output.write("\n");
    }
  }
  try { await runMenu({ask, print: message => console.log(message)}); }
  finally { rl.close(); }
}

async function launch(args) {
  if (args.includes("--help")) {
    console.log("node index.js             打开棋盘网页，在后台求解并控制游戏执行\n" +
      "node index.js --inspect   识别亮牌、卡槽并检查目标点的接收窗口\n" +
      "node index.js --web       打开同一棋盘网页\nnode index.js --cli       打开终端分析菜单");
    return;
  }
  if (args.length === 1 && args[0] === "--cli") return main();
  if (args.every(arg => ["--web", "--no-open"].includes(arg)))
    return require("./webServer").startWeb({loginMethod, readPlayer}, {open: !args.includes("--no-open")});
  if (args.length !== 1 || args[0] !== "--inspect") throw new Error("参数无效，请运行 node index.js --help");
  if (process.platform !== "darwin") throw new Error("游戏窗口操作目前支持 macOS。使用 --web 可以打开棋盘回放。");
  const script = require("node:path").join(__dirname, "live", "play_screen.py");
  const child = require("node:child_process").spawn("python3", [script, ...args], {stdio:"inherit"});
  const interrupt = () => child.kill("SIGINT");
  const terminate = () => child.kill("SIGTERM");
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    const {once} = require("node:events");
    const [code, signal] = await once(child, "exit");
    process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1);
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
  }
}

if (require.main === module) launch(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = {loginMethod, runMenu, readPlayer, displayPlayer};
