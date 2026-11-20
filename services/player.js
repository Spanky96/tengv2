"use strict";

const baseUrl = "https://cat-match.easygame2021.com/sheep/v1/game";

// These are account/status GETs. A lookup never starts a match. Only the
// player's own ID, returned by personal_info, is used in the rank query.
async function getData(path, token, request, signal) {
  let response, body;
  try {
    const timeout = AbortSignal.timeout(5000);
    response = await request(baseUrl + path, {
      headers: {t: token, accept: "application/json"},
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout, redirect: "error"
    });
  } catch {
    signal?.throwIfAborted();
    throw new Error("无法连接账号查询服务");
  }
  if (!response.ok) throw new Error("账号服务返回 HTTP " + response.status);
  try { body = await response.json(); }
  catch { throw new Error("账号服务返回了无法识别的数据"); }
  if (body?.err_code !== 0 || !body.data) {
    const code = Number.isSafeInteger(body?.err_code) ? "（" + body.err_code + "）" : "";
    throw new Error("账号查询未成功" + code);
  }
  return body.data;
}

function playerId(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) && value !== "0" ? value : null;
}

async function readTokenPlayer(token, request = fetch, signal) {
  const profile = await getData("/personal_info", token, request, signal);
  const uid = playerId(profile.uid);
  const [rank, topic] = await Promise.allSettled([
    uid ? getData("/user_rank_info?uid=" + encodeURIComponent(uid), token, request, signal) : null,
    getData("/topic/info", token, request, signal)
  ]);
  signal?.throwIfAborted();
  const state = rank.value?.user?.state;
  const index = topic.value?.index;
  return {
    uid, nickname: typeof profile.nick_name === "string" ? profile.nick_name : null,
    daily: [0,1,2].includes(state) ? {completed: state === 1} : null,
    topic: [0,1].includes(index) ? {completed: index === 1} : null,
    ten: null
  };
}

module.exports = {readTokenPlayer, playerId};
