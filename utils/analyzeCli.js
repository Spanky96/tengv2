"use strict";

const fs = require("node:fs");
const {prepareReplayBoard} = require("../sheep-solver/deal");
const { analyzeWithAssists } = require("../sheep-solver/analyze");

function usage(entry) {
  return [
    "node " + entry + " [--devtools] [--save-board 棋盘.json] [--ms 毫秒]",
    "node " + entry + " --board 棋盘.json [--ms 毫秒]",
    "使用 --board - 从标准输入读棋盘。默认搜索预算 2000 毫秒。"
  ].join("\n");
}

async function analyzeClassic({file, endpoint, save, budgetMs = 2000, expectedMode} = {}) {
  let input = file ? JSON.parse(fs.readFileSync(file === "-" ? 0 : file, "utf8")) :
    await require("./devtoolsBoard").readDevtoolsBoard(endpoint, {secondLevel:true});
  if (!input || typeof input !== "object") throw new Error("缺少棋盘数据");
  checkMode(input, expectedMode);
  if (input.pendingDeal && !input.level1) return {status:"unknown", reason:"第二关正在发牌，请等棋盘稳定后读取"};
  if (input.level === 0 && !input.level1) return {status:"unknown", reason:"当前是第一关，请在第二关发牌后读取"};
  const prepared = prepareReplayBoard(input);
  input = prepared.board;
  const verdict = prepared.reason ? {status:"unknown", reason:prepared.reason} : analyzeSnapshot(input, budgetMs, expectedMode);
  if (save) fs.writeFileSync(save, JSON.stringify(input, null, 2) + "\n", {flag: "wx"});
  return verdict;
}

function checkMode(input, expectedMode) {
  const mode = input.mode ?? ({3: "daily", 4: "topic", 6: "world"})[input.gameType] ?? null;
  if (expectedMode && mode && mode !== expectedMode && !(expectedMode === "topic" && mode === "world")) {
    throw new Error("当前棋盘与所选玩法不匹配，请在微信中打开所选关卡再试");
  }
  return mode;
}

function analyzeSnapshot(input, budgetMs, expectedMode, onPick) {
  const mode = checkMode(input, expectedMode);
  const otherMode = (input.gameType != null && ![3, 4, 6].includes(input.gameType)) ||
    (mode != null && !["daily", "topic", "world"].includes(mode));
  const verdict = otherMode ? {status: "unknown", reason: "此玩法的棋盘规则尚未核对"} : analyzeWithAssists(input, budgetMs, onPick);
  return {...verdict, mode};
}

async function runAnalysis(mode, args = process.argv.slice(2)) {
  const entry = mode === "daily" ? "challenge.js" : "topic.js";
  try {
    if (args.includes("--help")) return console.log(usage(entry));
    let file, save, devtools = false, budget = 2000;
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (flag === "--devtools") { devtools = true; continue; }
      if (!["--board", "--save-board", "--ms"].includes(flag)) throw new Error(usage(entry));
      const arg = args[++i];
      if (!arg || arg.startsWith("--")) throw new Error(flag + " 缺少参数");
      if (flag === "--board") file = arg;
      if (flag === "--save-board") save = arg;
      if (flag === "--ms") budget = Number(arg);
    }
    if (!Number.isFinite(budget) || budget < 0) throw new Error("--ms 必须为非负数");
    if (file && (devtools || save)) throw new Error("--board 与 --devtools、--save-board 互斥");
    console.log(JSON.stringify(await analyzeClassic({file, save, budgetMs: budget, expectedMode:file ? undefined : mode})));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {analyzeSnapshot, analyzeClassic, runAnalysis, checkMode};
