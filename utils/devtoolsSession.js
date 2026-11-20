"use strict";

const appId = "wx141bfb9b73c970a9";
const defaultEndpoint = "http://127.0.0.1:9333";

function parseEndpoint(value = defaultEndpoint) {
  let url;
  try {
    url = new URL(value || defaultEndpoint);
    if (url.protocol === "devtools:") {
      const ws = url.searchParams.get("ws");
      if (!ws || url.hostname !== "devtools") throw new Error();
      url = new URL("ws://" + ws);
    }
  } catch {
    throw new Error("调试入口格式无效，请粘贴本机 DevTools 链接");
  }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.hash || !url.port) throw new Error("调试入口需要本机地址和端口");
  const origin = "http://" + url.host;
  if (url.protocol === "http:" && ["/", "/json", "/json/list"].includes(url.pathname) && !url.search) {
    return {origin, page: null};
  }
  if (url.protocol === "ws:" && /^\/devtools\/page\/[\w-]+$/.test(url.pathname) &&
      (!url.search || (url.searchParams.get("appid") === appId && [...url.searchParams.keys()].every(k => k === "appid")))) {
    return {origin, page: url.pathname};
  }
  throw new Error("请输入羊了个羊 GameIndex 的调试链接或本机调试服务地址");
}

async function gameSocket(endpoint, signal) {
  const {origin, page} = parseEndpoint(endpoint);
  let targets;
  try {
    const timeout = AbortSignal.timeout(3000);
    const response = await fetch(origin + "/json/list", {signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: "error"});
    if (!response.ok) throw new Error();
    targets = await response.json();
    if (!Array.isArray(targets)) throw new Error();
  } catch {
    signal?.throwIfAborted();
    throw new Error("无法读取本机调试页面列表，请确认微信调试入口已开启");
  }
  const matches = [];
  for (const target of targets) {
    if (target?.type !== "page" || target.title !== appId + " GameIndex" || !target.webSocketDebuggerUrl) continue;
    const advertised = new URL(target.webSocketDebuggerUrl);
    const advertisedTarget = parseEndpoint(advertised.href);
    if (!advertisedTarget.page || advertised.searchParams.get("appid") !== appId ||
        new URL(advertisedTarget.origin).port !== new URL(origin).port) continue;
    // Some loopback gateways advertise 127.0.0.1 even when reached via localhost.
    matches.push(new URL(advertised.pathname + advertised.search, origin.replace("http:", "ws:")));
  }
  const exact = matches.filter(url => url.pathname === page);
  if (exact.length === 1) return exact[0];
  if (matches.length === 1) return matches[0]; // The page ID changes on reload.
  throw new Error("调试入口中没有可唯一识别的羊了个羊 GameIndex 页面");
}

async function readGameSnapshot(kind, endpoint, {signal, secondLevel = false, verifyExecution = false} = {}) {
  let capture;
  switch (kind) {
    case "classic": capture = require("./devtoolsBoard").captureBoard; break;
    case "ten": capture = require("./tenSnapshot").captureTen; break;
    case "progress": capture = require("./playerSnapshot").queryClassicProgress; break;
    case "player": capture = require("./playerSnapshot").capturePlayer; break;
    default: throw new Error("未知的读取项目");
  }
  if (typeof WebSocket === "undefined" || typeof fetch === "undefined") throw new Error("需要 Node.js 22 或更新版本");
  const expression = "typeof cc !== 'undefined' && cc.director ? (" + capture + ")(cc" +
    (kind === "classic" ? ", " + Boolean(secondLevel) + ", " + Boolean(verifyExecution) : "") + ") : null";
  const target = await gameSocket(endpoint, signal);
  signal?.throwIfAborted();
  const socket = new WebSocket(target);
  return new Promise((resolve, reject) => {
    let nextId = 1, enabled = false, settled = false;
    let bestPlayer, bestScore = -1;
    const pending = new Set();
    let error = "未找到已加载游戏的上下文";
    let transient = false;
    const abort = () => finish(null, signal.reason);
    function finish(value = bestPlayer, failure) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      socket.close();
      if (failure) reject(failure);
      else if (value) resolve(value);
      else reject(Object.assign(new Error(error), {transient}));
    }
    const timer = setTimeout(() => finish(), 4500);
    signal?.addEventListener("abort", abort, {once:true});
    socket.onopen = () => socket.send(JSON.stringify({id: 1, method: "Runtime.enable"}));
    socket.onerror = () => { error = "无法连接本机小游戏调试通道"; finish(); };
    socket.onclose = () => finish();
    socket.onmessage = event => {
      if (settled) return;
      let msg;
      try { msg = JSON.parse(event.data); }
      catch { error = "调试通道返回了无效消息"; finish(); return; }
      if (msg.method === "Runtime.executionContextCreated") {
        const id = ++nextId;
        pending.add(id);
        socket.send(JSON.stringify({id, method: "Runtime.evaluate", params: {
          contextId: msg.params.context.id, expression, returnByValue: true, silent: true, awaitPromise: kind === "progress"
        }}));
      } else if (msg.id === 1) {
        if (msg.error) { error = "调试通道未能启动读取"; finish(); return; }
        enabled = true;
      } else if (pending.delete(msg.id)) {
        const value = msg.result?.result?.value;
        if (value?.error) { error = value.error; transient = value.transient === true; }
        else if (value && kind === "player") {
          const score = (value.uid ? 10 : 0) + (value.nickname ? 2 : 0) +
            [value.daily, value.topic, value.world, value.ten].filter(Boolean).length;
          if (score > bestScore) { bestPlayer = value; bestScore = score; }
        } else if (value) { finish(value); return; }
        else if (msg.result?.exceptionDetails) error = "当前客户端字段无法完整读取";
      }
      if (enabled && nextId > 1 && !pending.size) finish();
    };
  });
}

module.exports = {parseEndpoint, readGameSnapshot};
