"use strict";

const $ = (id) => document.getElementById(id);
const modes = { daily: "每日一关", topic: "话题关", ten: "合了个十" };
const broadcastRole = { "/director": "director", "/watch": "watch" }[location.pathname];
if (broadcastRole) document.body.dataset.broadcast = broadcastRole;
const icons = {
  settings: "M4 7h6m4 0h6M4 17h9m4 0h3 M10 4v6m4 4v6",
  upload: "M12 15V3m-4 4 4-4 4 4M4 14v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5",
  scan: "M3 9V4h5m8 0h5v5m0 6v5h-5M8 20H3v-5m4-3h10",
  layers: "m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5",
  flag: "M5 21V4m1 1c4-4 8 3 13-1v10c-5 4-9-4-13 0",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  board: "M3 4h18v16H3zM3 9h18M9 9v11",
  expand: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
  route: "M5 5h3v3H5zM5 11h3v3H5zM5 17h3v3H5zM12 6.5h7m-7 6h7m-7 6h7",
  previous: "M16 5l-8 7 8 7",
  next: "m8 5 8 7-8 7",
  rewind: "m8 4-5 5 5 4M4 9h9a6 6 0 1 1-5 9",
  play: "M7 4l12 8-12 8z",
  pause: "M7 5h3v14H7zM15 5h3v14h-3z",
  speed: "M3 18a9 9 0 1 1 18 0M12 15l4-6",
  cursor: "m4 3 15 9-7 1-3 7z",
  close: "m6 6 12 12M18 6 6 18",
  refresh: "M4 10a8 8 0 0 1 14-5l2 2m0-5v5h-5m5 7a8 8 0 0 1-14 5l-2-2m0 5v-5h5",
};
function icon(host, name) {
  host.dataset.icon = name;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 48;
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);
  ctx.lineWidth = 1.75;
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.fillStyle = ctx.strokeStyle = getComputedStyle(host).color;
  const p = new Path2D(icons[name]);
  if (name === "play" || name === "pause") ctx.fill(p);
  else ctx.stroke(p);
  canvas.setAttribute("aria-hidden", "true");
  host.replaceChildren(canvas);
}
function element(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
let names = {},
  game = "daily",
  login = "",
  record = null,
  cursor = 0,
  timer = null;
let accountRevision = 0,
  revision = 0,
  busy = false,
  rowNodes = [];
const cache = new Map();
let execution = {phase:"offline"}, executionBusy = false, executionVersion = 0, pollTimer;
let discovery;
let search;
function boundExecution() {
  return record?.data.executionId && record.data.executionId === execution.id;
}
function followingGame() {
  return !!boundExecution() && ["running","paused"].includes(execution.phase);
}

function executionControls() {
  if (broadcastRole) return;
  const bound = boundExecution();
  const phase = bound ? execution.phase : null;
  const available = !login && discovery?.id && discovery.id !== record?.data.executionId;
  const active = followingGame();
  const resumeWindow = bound && execution.source === "window" && (game === "ten" || execution.boardSource === "live") &&
    (phase === "paused" || execution.recoverable);
  $("stop-search").hidden = !search;
  $("read").hidden = Boolean(search);
  $("assists").hidden = game === "ten";
  $("retry-search").hidden = !record?.data.retryId;
  $("retry-search").disabled = busy || active || executionBusy;
  $("assists").disabled = busy || active || executionBusy || record?.data.executionSource === "game";
  const source = execution.source === "window" ? "微信游戏窗口" : "游戏端";
  const labels = {ready:"后台解法已就绪", running:"正在游戏中执行", paused:"游戏执行已暂停",
    finished:"游戏已确认全部步骤", stopped:"本次执行已结束", error:"游戏执行中断"};
  $("execution-title").textContent = labels[phase] || "游戏内自动操作";
  $("execution-info").textContent = bound
    ? source + (execution.confirmedBefore ? " · 此前已完成 " + execution.confirmedBefore + " 步 · 剩余走法" : "") +
      " · 已确认 " + execution.cursor + " / " + execution.total + " 步" +
      (execution.lastBoardReadFailed && (active || resumeWindow) ? " · 上次调试读盘未连通，优先核对微信窗口" : "") +
      (execution.reason ? " · " + execution.reason : execution.pending ? " · 正在确认当前一步" : "") +
      (resumeWindow ? " · 显示微信中的原局后点继续，已完成的步骤会自动同步。" : "")
    : available ? "已连接" + modes[discovery.game] + "，可以载入这盘的完整走法。"
    : busy ? (record?.data.status === "waiting-level" ? reason(record.data) : "正在载入棋盘并求解…")
    : record?.data.status !== "solved" && record ? reason(record.data)
    : record?.source === "example" ? (game === "ten"
      ? "当前为示例。在微信打开已开始的合了个十数字盘，点「读取微信棋盘」即可准备自动框选。"
      : "当前为示例。打开微信里的目标棋盘后，点「读取微信棋盘」。")
    : record?.data.executionId ? "正在核对这盘的执行状态…"
    : record?.data.executionUnavailable || "点「读取微信棋盘」载入当前对局。";
  $("execute").textContent = phase === "running" ? "暂停执行" : resumeWindow ? "从当前棋盘继续" : phase === "paused" ? "继续执行"
    : available ? "载入游戏对局" : "在游戏中执行";
  $("execute").disabled = busy || executionBusy || !(available || resumeWindow || ["ready","paused","running"].includes(phase));
  $("end-execution").hidden = !(active || resumeWindow || (phase === "ready" && execution.source === "game"));
  $("end-execution").disabled = executionBusy;
  for (const el of document.querySelectorAll(".mode, #import, #examples, #settings")) el.disabled = active || executionBusy;
  $("read").disabled = busy || active || executionBusy;
  $("speed").disabled = active;
  $("steps").inert = active;
  $("list-action").textContent = active ? "跟随游戏" : "点击跳转";
  if (active) $("guide-hint").textContent = "高亮显示游戏下一步，进度随游戏结算更新。";
}

function syncExecution(state) {
  const changed = execution.id !== state.id || execution.cursor !== state.cursor || execution.phase !== state.phase;
  execution = state;
  const shouldFollow = boundExecution() && (followingGame() ||
    (changed && ["finished","stopped","error"].includes(state.phase)));
  if (shouldFollow && !busy) {
    if (timer !== null) stop();
    if (cursor !== state.cursor) seek(state.cursor, false);
  }
  controls();
}

function displayExecution(state) {
  const source = state.boardSource || "live";
  selectGame(state.game, false);
  const data = {...state.plan, executionId:state.id, executionSource:state.source, planKey:state.planKey};
  const r = makeRecord(data, source, source === "file" ? "导入的棋盘" : "微信当前对局");
  r.at = state.cursor;
  cache.set(state.game, r);
  show(r);
  message("");
  syncExecution(state);
}

async function fetchExecution(id = "", known = "") {
  const res = await fetch("/api/execution?" + new URLSearchParams({id, known}), {cache:"no-store"});
  if (!res.ok) throw new Error("无法读取游戏进度");
  return res.json();
}

async function pollExecution() {
  clearTimeout(pollTimer);
  const version = ++executionVersion;
  const id = record?.data.executionId || "";
  try {
    const state = await fetchExecution(id, record?.data.planKey || id || discovery?.id);
    if (version !== executionVersion || id !== (record?.data.executionId || "") || executionBusy) return;
    if (state.id === id && id) {
      discovery = undefined;
      if (state.plan && state.planKey !== record.data.planKey) displayExecution(state);
      else syncExecution(state);
    } else {
      discovery = ["ready","running","paused"].includes(state.phase) || state.recoverable ? state : undefined;
      syncExecution(id ? {id, source:record.data.executionSource, phase:"error", cursor:execution.id === id ? execution.cursor : 0,
        total:record.data.actions.length, reason:"原对局已切换，请重新载入当前棋盘"} : {phase:"offline"});
    }
  } catch {
    if (version === executionVersion) {
      $("execution-info").textContent = "本机服务连接中断，正在重新读取游戏进度…";
      $("execute").disabled = true;
    }
  } finally {
    if (version === executionVersion) pollTimer = setTimeout(pollExecution, followingGame() ? 180 : 650);
  }
}

async function commandExecution(action) {
  if (executionBusy) return;
  const loadDiscovered = !login && discovery?.id && discovery.id !== record?.data.executionId;
  if (!loadDiscovered && !boundExecution()) return;
  executionBusy = true;
  executionVersion++;
  clearTimeout(pollTimer);
  stop();
  try {
    if (loadDiscovered) {
      const state = await fetchExecution(discovery.id);
      if (!state.plan || state.id !== discovery.id) throw new Error("对局已切换，请重新载入");
      discovery = undefined;
      displayExecution(state);
    } else {
      const id = record?.data.executionId;
      if (!id || !boundExecution()) return;
      const state = await api("execution", {id, action});
      if (record?.data.executionId === state.id) {
        if (state.plan && state.planKey !== record.data.planKey) displayExecution(state);
        else syncExecution(state);
      }
    }
  } catch (e) { message(e.message); }
  finally {
    executionBusy = false;
    controls();
    pollExecution();
  }
}

async function api(route, body, signal) {
  const res = await fetch("/api/" + route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "请求失败");
  return data;
}
function message(text) {
  $("message").textContent = text;
  $("message").hidden = !text;
}
function face(type) {
  const path = record?.data.art?.[type];
  if (path === "block/theme45/block_14") return { name: "主题牌", image: "theme45-14" };
  let id = type;
  if (path) {
    const daily = /^block\/daily\/block_(\d+)$/.exec(path);
    if (!daily) return { name: "主题牌 " + type };
    id = Number(daily[1]);
  }
  return {
    name: names[id] || (type === 16 ? "主题牌" : "图案 " + type),
    image: id >= 1 && id <= 16 ? String(id) : null,
  };
}
function paintFace(host, type) {
  if (type === 0) {
    host.textContent = "?";
    host.title = "当前数据尚未提供这张牌的图案";
    return;
  }
  const f = face(type);
  if (f.image) {
    const img = new Image();
    img.src = "/tiles/" + f.image + ".png";
    img.alt = f.name;
    img.draggable = false;
    img.onerror = () => img.replaceWith(document.createTextNode(String(type)));
    host.replaceChildren(img);
  } else host.textContent = String(type);
}
function makeRecord(data, source, label) {
  const result = { data, source, label, frames: [], at: 0 };
  const props = data.actions.filter(a => a.parked).map(a => a.kind === "revive" ? "复活" : "移出三张");
  if (props.length) result.label += " · 本盘用到" + props.join("、");
  if (data.grid) {
    let grid = data.grid.map((r) => r.slice()),
      score = 0;
    result.frames.push({ grid, score });
    for (const a of data.actions) {
      grid = grid.map((row) => row.slice());
      for (let r = a.startRow; r <= a.endRow; r++) grid[r].fill(0, a.startCol, a.endCol + 1);
      score += a.digits.length;
      result.frames.push({ grid, score });
    }
  } else if (data.tiles) {
    const tiles = data.tiles;
    let alive = tiles.map(t => !t.parked),
      types = tiles.map((t) => t.type),
      pieces = tiles.map((t) => t.pieces);
    result.frames.push({ alive, types, pieces, tray: data.tray });
    for (const a of data.actions) {
      alive = alive.slice();
      if (a.parked) {
        types = types.slice();
        for (const [i, type] of a.parked) { alive[i] = true; types[i] = type; }
      } else alive[a.tile] = false;
      for (const i of a.removed) alive[i] = false;
      if (a.changes.length) {
        types = types.slice();
        for (const [i, t] of a.changes) types[i] = t;
      }
      if (a.gold.length) {
        pieces = pieces.slice();
        for (const [i, count] of a.gold) pieces[i] = count;
      }
      result.frames.push({ alive, types, pieces, tray: a.tray });
    }
    const main = tiles.filter((t) => !t.slot);
    if (main.length) {
      const xs = main.map((t) => t.x),
        ys = main.map((t) => t.y),
        s = data.spacing;
      const x = Math.min(...xs),
        y = Math.min(...ys);
      result.bounds = { x, y, w: Math.max(...xs) - x + s, h: Math.max(...ys) - y + s };
    }
    result.blockers = tiles.map((tile) =>
      tiles.flatMap((other, i) => {
        const over = tile.slot
          ? other.slot === tile.slot && other.depth > tile.depth
          : !other.slot &&
            other.layer > tile.layer &&
            Math.abs(other.x - tile.x) < data.spacing &&
            Math.abs(other.y - tile.y) < data.spacing;
        return over ? [i] : [];
      }),
    );
  }
  return result;
}

function place(tile) {
  if (tile.slot) return "移出区第 " + tile.slot + " 列";
  const { x, y, w, h } = record.bounds,
    s = record.data.spacing;
  const col = Math.min(2, Math.floor((3 * (tile.x - x + s / 2)) / w));
  const row = Math.min(2, Math.floor((3 * (tile.y - y + s / 2)) / h));
  const areas = [
    ["左上方", "正上方", "右上方"],
    ["左侧", "中央", "右侧"],
    ["左下方", "正下方", "右下方"],
  ];
  return "棋盘" + areas[row][col] + " · 第 " + tile.layer + " 层";
}
function rectLabel(a) {
  return (
    "第 " +
    (a.startRow + 1) +
    (a.startRow === a.endRow ? "" : "–" + (a.endRow + 1)) +
    " 行，第 " +
    (a.startCol + 1) +
    (a.startCol === a.endCol ? "" : "–" + (a.endCol + 1)) +
    " 列"
  );
}
function describe(a) {
  if (game === "ten") return { text: "框选 " + a.digits.length + " 个数字", sub: rectLabel(a) };
  if (a.parked) return {text:a.kind === "revive" ? "满槽复活" : "使用移出三张",
    sub:"将槽内前 " + a.parked.length + " 张移入暂存堆"};
  return { text: "点选" + face(a.type).name, sub: place(record.data.tiles[a.tile]) };
}
function sizePlane(w, h, limit = Infinity) {
  const area = $("stage-area");
  const k = Math.min((area.clientWidth - 10) / w, (area.clientHeight - 9) / h, limit);
  $("plane").style.width = Math.max(1, w * k) + "px";
  $("plane").style.height = Math.max(1, h * k) + "px";
  return k;
}
function drawClassic(frame, a) {
  const { data, bounds, blockers } = record;
  const plane = $("plane"),
    piles = $("side-piles");
  plane.className = "";
  plane.replaceChildren();
  if (bounds) {
    const scale = sizePlane(bounds.w, bounds.h, 76 / data.spacing);
    const size = data.spacing * scale;
    const order = data.tiles
      .map((_, i) => i)
      .filter((i) => frame.alive[i] && !data.tiles[i].slot)
      .sort((i, j) => data.tiles[i].layer - data.tiles[j].layer);
    for (const i of order) {
      const t = data.tiles[i],
        target = a?.tile === i;
      const covered = blockers[i].some((j) => frame.alive[j]);
      const el = element(
        target && !broadcastRole ? "button" : "span",
        "tile" + (covered ? " covered" : "") + (target ? " target" : ""),
      );
      el.style.cssText =
        "left:" +
        (t.x - bounds.x) * scale +
        "px;top:" +
        (t.y - bounds.y) * scale +
        "px;width:" +
        size +
        "px;height:" +
        size +
        "px";
      paintFace(el, frame.types[i]);
      if (t.special === 2 || (t.special === 3 && frame.pieces[i] > 0))
        el.append(element("span", "special-dot" + (t.special === 3 ? " gold" : "")));
      if (target) {
        el.style.zIndex = 1;
        el.setAttribute("aria-label", "演示当前动作，" + describe(a).text);
        el.onclick = () => seek(cursor + 1);
      }
      plane.append(el);
    }
  }
  if (!data.tiles.some((t, i) => !t.slot && frame.alive[i])) {
    plane.style.width = "auto";
    plane.style.height = "auto";
    plane.append(element("div", "board-empty", a ? "主盘已清空" : "棋盘已清空"));
  }
  piles.replaceChildren();
  piles.hidden = !a?.parked && !data.tiles.some((t,i) => t.slot && frame.alive[i]);
  if (!piles.hidden) {
    piles.append(element("b", "", "移出区"));
    for (let s = 1; s <= 3; s++) {
      const stack = data.tiles.map((t, i) => ({ t, i })).filter(({ t, i }) => t.slot === s && frame.alive[i]);
      const top = stack.at(-1);
      const btn = element(top && a?.tile === top.i ? "button" : "span", "pile");
      if (top) paintFace(btn, frame.types[top.i]);
      btn.append(element("span", "", "第" + s + "列 · " + stack.length + "张"));
      if (top && a?.tile === top.i) {
        btn.classList.add("pile-target");
        btn.onclick = () => seek(cursor + 1);
      }
      piles.append(btn);
    }
  }
  $("counter").textContent = "剩余 " + frame.alive.filter(Boolean).length + " 张";
  $("tray-count").textContent = frame.tray.length + " / 7";
  const tray = $("tray");
  tray.replaceChildren();
  for (let i = 0; i < 7; i++) {
    const slot = element("span", "tray-slot" + (i < frame.tray.length ? " filled" : ""));
    if (i < frame.tray.length) paintFace(slot, frame.tray[i]);
    tray.append(slot);
  }
}
function drawTen(frame, a) {
  const grid = frame.grid,
    rows = grid.length,
    cols = grid[0].length,
    plane = $("plane");
  const size = sizePlane(cols, rows, 56);
  plane.replaceChildren();
  plane.className = "ten-plane";
  plane.style.gridTemplateColumns = "repeat(" + cols + ",1fr)";
  plane.style.gridTemplateRows = "repeat(" + rows + ",1fr)";
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const hot = a && r >= a.startRow && r <= a.endRow && c >= a.startCol && c <= a.endCol;
      const n = grid[r][c],
        cell = element("span", "num-cell" + (n ? "" : " blank") + (hot ? " chosen" : ""), n || "");
      cell.style.gridArea = r + 1 + "/" + (c + 1);
      cell.style.fontSize = Math.max(9, Math.min(22, size * 0.57)) + "px";
      plane.append(cell);
    }
  for (let r = 0; r < rows; r++) {
    const label = element("span", "axis row-axis", r + 1);
    label.style.top = ((r + 0.5) / rows) * 100 + "%";
    plane.append(label);
  }
  for (let c = 0; c < cols; c++) {
    const label = element("span", "axis col-axis", c + 1);
    label.style.left = ((c + 0.5) / cols) * 100 + "%";
    plane.append(label);
  }
  if (a) {
    const box = element("button", "rect-outline");
    box.style.gridArea =
      a.startRow + 1 + "/" + (a.startCol + 1) + "/" + (a.endRow + 2) + "/" + (a.endCol + 2);
    box.setAttribute("aria-label", "演示框选，" + rectLabel(a));
    box.onclick = () => seek(cursor + 1);
    plane.append(box);
  }
  $("counter").textContent = "已演示得分 " + frame.score + " / " + record.data.score;
}
function drawBoard() {
  if (!record) return;
  const frame = record.frames[cursor],
    a = record.data.actions[cursor];
  $("field").classList.toggle("ten-field", game === "ten");
  $("tray-band").hidden = game === "ten" || !frame;
  if (game === "ten" || !frame) $("side-piles").hidden = true;
  if (!frame) {
    $("plane").className = "board-empty";
    $("plane").style.cssText = "";
    $("plane").textContent = "暂无可回放棋盘";
    $("counter").textContent = "未载入";
  } else if (game === "ten") drawTen(frame, a);
  else drawClassic(frame, a);
}
function reason(data) {
  if (data.status === "waiting-level") {
    const stage = data.activeLevel === 1 ? "微信已进入第二关。" : "微信当前在第一关。";
    if (!data.tiles?.length) return stage + "正在等第二关棋盘数据，读到后会自动求解。";
    const known = data.tiles.filter(tile => tile.type > 0).length;
    return stage + "第二关已读到 " + known + " / " + data.tiles.length + " 张牌的图案。" +
      (data.reason ? data.reason + "。" : "") + "读到新图案会自动更新。";
  }
  if (data.reason === "timeout") {
    const items = [data.assists?.moveThree && "移出三张", data.assists?.revive && "满槽复活"].filter(Boolean);
    const setting = items.length ? "允许使用" + items.join("、") : "未启用道具";
    return "本次搜索超时，能否清盘仍未确定。" + setting + "。" +
      (data.retryId ? "可点「用这盘再搜 60 秒」继续尝试。" : "");
  }
  return data.reason || "当前牌面没有可演示的走法。";
}
function buildRows() {
  const list = $("steps");
  list.replaceChildren();
  rowNodes = [];
  const actions = record?.data.actions || [];
  actions.forEach((a, i) => {
    const btn = element(broadcastRole ? "div" : "button", "step-row"),
      info = describe(a);
    btn.append(element("span", "step-no", String(i + 1).padStart(2, "0")));
    const art = element("span", "mini-face");
    if (a.parked) art.textContent = a.kind === "revive" ? "复" : "移";
    else if (game === "ten") art.textContent = "10";
    else paintFace(art, a.type);
    const text = element("span", "step-text");
    text.append(element("b", "", info.text), element("small", "", info.sub));
    btn.append(art, text, element("span", "current-label"));
    btn.onclick = () => seek(i);
    list.append(btn);
    rowNodes.push(btn);
  });
  if (!actions.length) list.append(element("p", "no-steps", "暂无操作步骤"));
}
function updateCue() {
  const data = record.data,
    n = data.actions.length,
    a = data.actions[cursor];
  const art = $("cue-face");
  art.replaceChildren();
  $("target-key").hidden = !a;
  if (a) {
    const info = describe(a);
    $("target-label").textContent = "第 " + (cursor + 1) + " 步 · " + info.text;
    $("cue-title").textContent = info.text;
    $("cue-detail").textContent = info.sub;
    $("step-kicker").textContent = "当前操作 · 第 " + (cursor + 1) + " 步";
    if (a.parked) {
      art.textContent = a.kind === "revive" ? "复" : "移";
      $("cue-note").textContent = a.parked.map(([,type]) => face(type).name).join("、") + "，从左到右各放一列。";
    } else if (game === "ten") {
      art.textContent = "10";
      $("cue-note").textContent = a.digits.join(" + ") + " = 10";
    } else {
      paintFace(art, a.type);
      const last = data.actions[cursor - 1];
      $("cue-note").textContent = last?.removed.length
        ? "上一步飞碟带走了 " + last.removed.length + " 张牌。"
        : last?.changes.length
          ? "上一步三消后有 " + last.changes.length + " 张动态牌更换图案。"
          : "";
    }
  } else {
    art.textContent = data.status === "solved" ? "✓" : "—";
    $("step-kicker").textContent = data.status === "solved" ? "回放结束" : "求解结果";
    $("cue-title").textContent =
      data.status === "solved"
        ? game === "ten"
          ? "框选已演示完毕"
          : "本盘已清空"
        : data.status === "unsolvable"
          ? "当前设置下无解"
          : data.status === "waiting-level" ? "等待第二关发牌" : "暂时无法判定";
    $("cue-detail").textContent =
      data.status === "solved"
        ? game === "ten"
          ? "本次走法可再得 " + data.score + " 分。"
          : "已完成全部 " + n + " 步。"
        : reason(data);
    $("cue-note").textContent = "";
  }
  $("total").textContent = n + " 步";
  $("scrub").max = n;
  $("scrub").value = cursor;
  $("progress").textContent = cursor + " / " + n;
  $("scrub").setAttribute("aria-valuetext", "已演示 " + cursor + " 步，共 " + n + " 步");
  $("guide-hint").textContent =
    game === "ten" ? "按金色框的两个角，在微信中拖选数字。" : "点击棋盘上的高亮牌也可前进一步。";
  for (const [i, btn] of rowNodes.entries()) {
    const current = i === cursor;
    btn.classList.toggle("current", current);
    btn.setAttribute("aria-current", current ? "step" : "false");
    btn.lastElementChild.textContent = current ? "当前" : i < cursor ? "✓" : "";
  }
  const el = rowNodes[cursor],
    list = $("steps");
  if (el) {
    const y = el.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (y < 0) list.scrollTop += y;
    else if (y + el.offsetHeight > list.clientHeight)
      list.scrollTop += y + el.offsetHeight - list.clientHeight;
  }
}
function controls() {
  const n = record?.data.actions.length || 0,
    playing = timer !== null, locked = busy || followingGame();
  $("play-label").textContent = playing ? "暂停预览" : n && cursor === n ? "重新预览" : "自动预览";
  if ($("play-icon").dataset.icon !== (playing ? "pause" : "play"))
    icon($("play-icon"), playing ? "pause" : "play");
  $("play").disabled = locked || !n;
  $("prev").disabled = locked || !cursor;
  $("restart").disabled = locked || !cursor;
  $("next").disabled = locked || cursor >= n;
  $("scrub").disabled = locked || !n;
  $("read").disabled = busy;
  executionControls();
}
function stop() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  controls();
}
function seek(index, manual = true) {
  if (!record || busy || ((broadcastRole || followingGame()) && manual)) return;
  if (manual) stop();
  cursor = Math.max(0, Math.min(record.data.actions.length, index));
  record.at = cursor;
  drawBoard();
  updateCue();
  controls();
}
function schedule() {
  timer = setTimeout(
    () => {
      if (!record || busy) {
        stop();
        return;
      }
      seek(cursor + 1, false);
      if (cursor >= record.data.actions.length) stop();
      else schedule();
    },
    1400 / Number($("speed").value),
  );
  controls();
}
function togglePlay() {
  if (broadcastRole || followingGame() || busy || !record?.data.actions.length) return;
  if (timer !== null) {
    stop();
    return;
  }
  if (cursor === record.data.actions.length) seek(0);
  schedule();
}
function show(r) {
  record = r;
  if (r.data.assists) {
    $("move-three").checked = r.data.assists.moveThree;
    $("revive").checked = r.data.assists.revive;
  }
  if (!broadcastRole) {
    if (r.data.executionId) sessionStorage.setItem("executionId", r.data.executionId);
    else sessionStorage.removeItem("executionId");
  }
  cursor = r.at || 0;
  $("board-title").textContent = modes[game] + (r.data.level === 1 ? " · 第二关" : "棋盘");
  $("source").textContent = r.source === "live" ? (r.data.executionSource === "game" ? "游戏端棋盘" : "微信棋盘") :
    r.source === "file" ? "导入文件" : "示例棋盘";
  $("source").classList.toggle("live", r.source === "live");
  $("source-info").textContent =
    r.label + (r.data.ms != null ? " · 求解用时 " + (r.data.ms / 1000).toFixed(2) + " 秒" : "");
  $("source-info").title = r.data.assumption || "";
  buildRows();
  drawBoard();
  updateCue();
  controls();
}
function clearView() {
  record = null;
  if (!broadcastRole) sessionStorage.removeItem("executionId");
  cursor = 0;
  rowNodes = [];
  $("steps").replaceChildren();
  $("plane").className = "board-empty";
  $("plane").style.cssText = "";
  $("plane").textContent = "正在载入棋盘…";
  $("counter").textContent = "";
  $("target-key").hidden = true;
  $("side-piles").hidden = true;
  $("tray-band").hidden = true;
  $("cue-face").textContent = "…";
  $("cue-title").textContent = "正在准备棋盘";
  $("cue-detail").textContent = "";
  $("cue-note").textContent = "";
  $("step-kicker").textContent = "当前操作";
  $("source").textContent = "载入中";
  $("total").textContent = "";
  $("board-title").textContent = modes[game] + "棋盘";
  $("source-info").textContent = "";
  $("progress").textContent = "0 / 0";
  $("scrub").value = 0;
  controls();
}
function cancelSearch(announce = false) {
  if (!search) return;
  const {controller, previous} = search;
  search = null;
  revision++;
  controller.abort();
  busy = false;
  if (record?.data.status === "waiting-level") {
    if (previous) show(previous);
    else clearView();
  }
  if (announce) {
    if (!record) {
      $("plane").textContent = "搜索已停止";
      $("cue-title").textContent = "可重新读取棋盘";
      $("source").textContent = "未载入";
    }
    message("搜索已停止。");
  }
  controls();
}
async function load(source, { board, label, size, autoFallback = false, budget, retryId } = {}) {
  cancelSearch();
  stop();
  const generation = ++revision,
    selected = game;
  const controller = new AbortController();
  search = {controller, previous:record};
  busy = true;
  controls();
  message(retryId ? "正在用这盘继续搜索，最多 " + (budget ?? 8000)/1000 + " 秒…" :
    "正在" + (source === "live" ? "读取微信棋盘并求解…" : "生成回放…"));
  try {
    const request = {
      game: selected,
      source,
      board:retryId ? undefined : board,
      size,
      budget,
      retryId,
      assists:game === "ten" ? undefined : {moveThree:$("move-three").checked,revive:$("revive").checked},
      login: source === "live" ? login : "",
    };
    let data;
    for (;;) {
      data = await api("solve", request, controller.signal);
      if (revision !== generation) return;
      if (data.preview && !request.activeOnly) {
        const preview = makeRecord(data, source, data.seededDeal ? "第二关 · 按发牌种子推演" : "第二关预载牌面");
        preview.input = {board, label, size, budget};
        cache.set(selected, preview);
        autoFallback = false;
        busy = false;
        show(preview);
        message((data.status === "solved" ? "第二关走法已算好，可先预览。" : reason(data)) + "微信进入第二关后会自动核对实盘。");
        Object.assign(request, {waitForSecond:true, activeOnly:true, previewId:data.previewId, retryId:undefined, budget:undefined});
        continue;
      }
      if (data.status !== "waiting-level") break;
      autoFallback = false;
      show(makeRecord(data, source, data.tiles?.length ? "第二关预载布局" : data.activeLevel === 1 ? "第二关正在发牌" : "微信当前处于第一关"));
      if (!data.tiles?.length) $("plane").textContent = "等待第二关发牌";
      message(reason(data));
      request.waitForSecond = true;
      request.haveLayout = Boolean(data.tiles?.length);
      request.layoutVersion = data.layoutVersion;
    }
    if (revision !== generation) return;
    stop();
    const r = makeRecord(data, source, label || (data.preview ? "第二关预载牌面" : source === "live" ? "微信当前牌面快照" : "本地示例牌面"));
    r.input = {board, label, size, budget};
    cache.set(selected, r);
    search = null;
    busy = false;
    show(r);
    if (data.executionId) pollExecution();
    message(data.status === "solved" ? (data.preview ? data.executionUnavailable : "") : reason(data));
  } catch (error) {
    if (revision !== generation) return;
    const previous = search.previous;
    search = null;
    busy = false;
    if (record?.data.status === "waiting-level") {
      if (previous) show(previous);
      else clearView();
    }
    controls();
    if (!record && autoFallback) {
      const fallback = load("example");
      const id = revision;
      await fallback;
      if (id === revision && record) message(error.message + "。当前显示示例；打开目标棋盘后可重新读取。");
    } else {
      if (!record) {
        $("plane").textContent = "暂无线上的棋盘";
        $("cue-title").textContent = "暂未载入棋盘";
        $("source").textContent = "未载入";
      }
      message(error.message + (record ? "。仍显示上一次载入的牌面。" : ""));
    }
  }
}
function selectGame(next, loadDefault = true) {
  cancelSearch();
  stop();
  revision++;
  busy = false;
  game = next;
  message("");
  for (const btn of document.querySelectorAll(".mode")) {
    const active = btn.dataset.game === game;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
    icon(btn.querySelector("i"), btn.querySelector("i").dataset.icon);
  }
  if (cache.has(game)) show(cache.get(game));
  else {
    clearView();
    if (loadDefault) load("live", { autoFallback: true });
  }
}
const doneLabel = (info) =>
  typeof info?.completed === "boolean" ? (info.completed ? "已通关" : "尚未通关") : "状态未载入";
async function connect(text, explicit = false) {
  const generation = ++accountRevision;
  if (explicit) {
    $("connect").disabled = true;
    $("login-msg").textContent = "正在连接…";
  }
  try {
    const p = await api("player", { login: text, refresh: explicit });
    if (generation !== accountRevision) return;
    if (explicit && text !== login) {
      cancelSearch();
      stop();
      revision++;
      busy = false;
      cache.clear();
      clearView();
    }
    login = text;
    $("account-name").textContent = p.nickname || "微信已连接";
    $("conn-dot").classList.add("on");
    $("daily-state").textContent = doneLabel(p.daily);
    $("topic-state").textContent = doneLabel(p.topic);
    $("ten-state").textContent =
      p.ten?.bestScore != null ? "擂台最高 " + p.ten.bestScore + " 分" : "擂台榜未载入";
    $("player-info").textContent = [p.nickname || "已连接微信", p.uid ? "ID " + p.uid : ""]
      .filter(Boolean)
      .join(" · ");
    $("player-status").textContent =
      "每日" +
      doneLabel(p.daily) +
      "，经典话题" +
      doneLabel(p.topic) +
      "，大世界本人地图" +
      doneLabel(p.world) +
      "。" +
      (p.ten?.bestScore != null
        ? "擂台最高 " + p.ten.bestScore + " 分" + (p.ten.rank > 0 ? "，第 " + p.ten.rank + " 名" : "") + "。"
        : "本期擂台榜单未载入。");
    if (explicit) {
      $("login-msg").textContent = "已更新玩家进度。";
      $("login").value = "";
      $("connection").close();
      load("live", { autoFallback: !record });
    }
  } catch (error) {
    if (generation !== accountRevision) return;
    $("login-msg").textContent =
      error.message + (error.message.includes("624") ? "。可留空或粘贴本机 DevTools 链接重试。" : "");
    if (!explicit) {
      $("account-name").textContent = "连接微信";
      $("conn-dot").classList.remove("on");
    }
  } finally {
    if (generation === accountRevision) $("connect").disabled = false;
  }
}

function importedGame(board, fallback) {
  if (board?.level1) board = {...board, ...board.level1};
  if (Array.isArray(board?.[0]) || Array.isArray(board?.board?.[0])) return "ten";
  const mode = board?.mode ?? {3:"daily",4:"topic",6:"world"}[board?.gameType];
  if (mode === "world" || mode === "topic") return "topic";
  return mode === "daily" || fallback === "ten" ? "daily" : fallback;
}

for (const host of document.querySelectorAll("i[data-icon]")) icon(host, host.dataset.icon);
for (const btn of document.querySelectorAll(".mode")) btn.onclick = () => selectGame(btn.dataset.game);
$("read").onclick = () => load("live", { autoFallback: !record });
$("stop-search").onclick = () => cancelSearch(true);
window.addEventListener("pagehide", () => cancelSearch(true));
$("retry-search").onclick = () => {
  if (record?.data.retryId) load(record.source, {...record.input, budget:60000, retryId:record.data.retryId});
};
for (const id of ["move-three", "revive"]) $(id).onchange = () => {
  if (record?.source === "file" && !record.input?.board) {
    message("这盘已从执行记录恢复。请读取微信当前棋盘，按新的道具设置重算。");
    return;
  }
  if (record) load(record.source, {...record.input, budget:undefined, retryId:record.data.retryId});
};
$("import").onclick = () => $("file").click();
$("file").onchange = async () => {
  const file = $("file").files[0];
  $("file").value = "";
  if (!file) return;
  cancelSearch();
  const current = ++revision;
  stop();
  busy = false;
  controls();
  try {
    if (file.size > 2000000) throw new Error("棋盘文件超过 2 MB");
    const board = JSON.parse(await file.text());
    if (current !== revision) return;
    const next = importedGame(board, game);
    if (next !== game) selectGame(next, false);
    await load("file", { board, label: file.name });
  } catch (error) {
    if (current === revision) message("导入失败。" + error.message);
  }
};
$("examples").onchange = () => {
  const value = $("examples").value;
  $("examples").value = "";
  if (!value) return;
  if (value === "ten") selectGame("ten", false);
  else if (game === "ten") selectGame("daily", false);
  load("example", { size: Number(value) });
};
$("settings").onclick = () => {
  stop();
  $("connection").showModal();
};
$("connect").onclick = () => connect($("login").value.trim(), true);
$("login").onkeydown = (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    $("connect").click();
  }
};
$("play").onclick = togglePlay;
$("execute").onclick = () => commandExecution(execution.phase === "running" && boundExecution() ? "pause" : "start");
$("end-execution").onclick = () => commandExecution("stop");
$("prev").onclick = () => seek(cursor - 1);
$("next").onclick = () => seek(cursor + 1);
$("restart").onclick = () => seek(0);
$("scrub").oninput = () => seek(Number($("scrub").value));
$("speed").onchange = () => {
  if (timer !== null) {
    stop();
    schedule();
  }
};
function expand() {
  const on = $("board-panel").classList.toggle("expanded");
  $("expand").setAttribute("aria-label", on ? "还原棋盘" : "放大棋盘");
  $("expand").title = on ? "还原棋盘" : "放大棋盘";
}
$("expand").onclick = expand;
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("board-panel").classList.contains("expanded")) {
    expand();
    return;
  }
  if ($("connection").open || e.target.closest("input,select,textarea") || e.altKey || e.metaKey || e.ctrlKey)
    return;
  if (e.key === " " && e.target.closest("button")) return;
  if (["ArrowLeft", "ArrowRight", " "].includes(e.key)) {
    e.preventDefault();
    if (e.key === " ") togglePlay();
    else seek(cursor + (e.key === "ArrowRight" ? 1 : -1));
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stop();
});
new ResizeObserver(() => {
  if (record) drawBoard();
}).observe($("stage-area"));

function openBroadcast() {
  const director = broadcastRole === "director";
  const title = director ? "直播导播台" : "算法比赛直播";
  document.title = title;
  document.querySelector("h1").textContent = title;
  document.querySelector(".intro p").textContent = director
    ? "游戏端接入后，点「开始自动比赛」。观战地址可用作直播软件的浏览器来源。"
    : "当前操作和进度跟随游戏端的结算结果。";
  $("broadcast").hidden = false;
  $("broadcast-controls").hidden = !director;
  $("plane").textContent = "等待对局接入";
  $("cue-title").textContent = "等待对局接入";
  $("cue-detail").textContent = "";
  $("tray-band").hidden = true;
  const labels = {
    offline: "等待游戏端",
    ready: "准备就绪",
    running: "比赛中",
    paused: "已暂停",
    stopped: "本场已结束",
    finished: "走法已执行完毕",
    error: "比赛已中断",
  };
  let state = { phase: "offline" },
    known = "",
    pendingRequest = false,
    refresh = 0,
    pollTimer;
  function renderButtons() {
    const active = ["running", "ready", "paused"].includes(state.phase);
    $("broadcast-start").disabled = pendingRequest || !active;
    $("broadcast-start").textContent =
      state.phase === "running" ? "暂停比赛" : state.phase === "paused" ? "继续比赛" : "开始自动比赛";
    $("broadcast-end").disabled = pendingRequest || !active;
    $("broadcast-example").disabled = pendingRequest || active;
    $("broadcast-import").disabled = pendingRequest || active;
    $("broadcast-game").disabled = pendingRequest || active;
  }
  async function poll() {
    clearTimeout(pollTimer);
    const request = ++refresh;
    try {
      const res = await fetch("/api/broadcast?known=" + encodeURIComponent(known), {
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) throw new Error("无法读取直播状态");
      const next = await res.json();
      if (request !== refresh) return;
      if (next.plan) {
        game = next.game;
        show(makeRecord(next.plan, "broadcast", ""));
        $("source").textContent = next.source === "game" ? "游戏客户端" : "本机表演赛";
        known = next.id;
      } else if (!next.id && known) {
        known = "";
        clearView();
        $("plane").textContent = $("cue-title").textContent = "等待对局接入";
      }
      if (record && next.cursor !== cursor) seek(next.cursor, false);
      state = next;
      $("broadcast-state").textContent =
        next.phase === "paused" && next.pending ? "正在完成当前步" : labels[next.phase];
      document.body.classList.toggle("broadcast-offline", !next.id);
      $("broadcast-progress").textContent = next.id
        ? "游戏端已确认 " + next.cursor + " / " + next.total + " 步"
        : director
          ? "游戏直播构建可使用终端的配对地址接入，也可载入本机示例。"
          : "导播接入棋盘后，这里会自动显示比赛画面。";
      message(next.reason || "");
      renderButtons();
    } catch (e) {
      if (request !== refresh) return;
      $("broadcast-state").textContent = "导播连接中断，正在重连";
      $("broadcast-start").disabled = $("broadcast-end").disabled = true;
    } finally {
      if (request === refresh) pollTimer = setTimeout(poll, 350);
    }
  }
  async function command(action, board) {
    if (!director || pendingRequest) return;
    $("broadcast-error").textContent = "";
    pendingRequest = true;
    renderButtons();
    try {
      await api("broadcast", { action, id: state.id, game: $("broadcast-game").value, board });
    } catch (e) {
      $("broadcast-error").textContent = e.message;
    } finally {
      pendingRequest = false;
      poll();
    }
  }
  $("broadcast-start").onclick = () => command(state.phase === "running" ? "pause" : "start");
  $("broadcast-end").onclick = () => command("stop");
  $("broadcast-example").onclick = () => command("example");
  $("broadcast-import").onclick = () => $("broadcast-file").click();
  $("broadcast-file").onchange = async () => {
    const file = $("broadcast-file").files[0];
    $("broadcast-file").value = "";
    if (!file) return;
    try {
      if (file.size > 2000000) throw new Error("棋盘文件超过 2 MB");
      const board = JSON.parse(await file.text());
      $("broadcast-game").value = importedGame(board, $("broadcast-game").value);
      await command("file", board);
    } catch (e) {
      $("broadcast-error").textContent = "导入失败。" + e.message;
    }
  };
  poll();
}
(async () => {
  try {
    const res = await fetch("/tiles/names.json");
    if (res.ok) names = await res.json();
  } catch {}
  if (broadcastRole) return openBroadcast();
  connect("");
  try {
    const id = sessionStorage.getItem("executionId") || "";
    let state = await fetchExecution(id);
    if (id && state.phase === "offline") state = await fetchExecution();
    if (state.plan && (["ready","running","paused"].includes(state.phase) || state.recoverable ||
        (id === state.id && state.phase === "finished"))) displayExecution(state);
    else selectGame("daily");
  } catch { selectGame("daily"); }
  pollExecution();
})();
