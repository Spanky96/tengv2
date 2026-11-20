"use strict";

// Serialized into the already open Cocos scene by the DevTools reader.
function capturePlayer(engine) {
  const scene = engine?.director?.getScene?.();
  if (!scene) return null;
  const result = {uid: null, nickname: null, daily: null, topic: null, world: null, ten: null};
  const gameUid = value => {
    if (typeof value === "number" && (!Number.isSafeInteger(value) || value <= 0)) return null;
    if (typeof value !== "number" && typeof value !== "string") return null;
    const id = String(value);
    return /^(?:[1-9]\d*|[0-9a-fA-F]{24})$/.test(id) ? id : null;
  };
  function profile(id, name) {
    const uid = gameUid(id);
    if (!uid || (result.uid && uid !== result.uid)) return;
    result.uid = uid;
    if (!result.nickname && typeof name === "string" && name.trim()) result.nickname = name;
  }
  const nameOf = component => engine.js?.getClassName?.(component) || "";
  let mainUI, worldScene, room, importsManager = false;
  const pending = [scene];
  while (pending.length) {
    const node = pending.pop();
    for (const child of node.children || []) pending.push(child);
    for (const comp of node.getComponents?.(engine.Component) || []) {
      const name = nameOf(comp);
      if (name === "mainUiLayer" || name === "gameLayer" || name === "dialog-personal-info")
        importsManager = true;
      if (name === "mainUiLayer") mainUI = comp;
      if (typeof comp.setGameLayerUiData === "function" && comp.levelNode && comp.userData)
        profile(comp.userData.userID, comp.userData.nickName);
      if (node.activeInHierarchy === false || comp.enabled === false) continue;
      if (name === "dialog-personal-info" && comp._isSelfCard && comp._personalInfo)
        profile(comp._personalInfo.uid, comp._personalInfo.name);
      if (name === "sheep-move-scene-mgr" && comp._initEnd) worldScene = comp;
      if (name === "eat-grass" && comp.runtimeSessionActive && comp._roomInfo?.isSettle === false)
        room = comp._roomInfo;
    }
  }

  // These registered UI classes import data-manager at module load. Only
  // after observing an importer do we look up its already-loaded dependency.
  // Both reads below select public display data from memory.
  const loader = typeof window !== "undefined" && window.__require;
  let manager, serverNow;
  if (typeof loader === "function" && (importsManager || engine.js?.getClassByName?.("mainUiLayer"))) {
    try { manager = loader("data-manager").default; } catch {}
    if (manager) {
      // data-manager already imported dataTs. gameUiLayerBase displays these
      // two hydrated fields from getUserData(), a plain property accessor.
      try {
        const player = loader("dataTs").default?.gameUserLocalData?.userData;
        if (player) profile(player.userID, player.nickName);
      } catch {}
    }
    if (manager?.todayDailyData?.winTime) {
      // DateManager is a direct dependency of data-manager. Access the existing
      // clock instance without calling the singleton's lazy constructor.
      try { serverNow = loader("DateManager").default?._instance?.serverTime; } catch {}
    }
  }
  if (manager?.user) profile(manager.user.uid, manager.user.nickName);

  const now = new Date();
  const cached = manager?.todayDailyData;
  const cachedDate = cached && new Date(cached.winTime);
  if (cached?.winTime > 0 && Number.isFinite(serverNow) &&
      cachedDate.toDateString() === new Date(serverNow).toDateString() &&
      (typeof cached.win === "boolean" || cached.win === 0 || cached.win === 1)) {
    result.daily = {completed: Boolean(cached.win), source: "todayDailyData"};
  } else if (mainUI?._updateDate === now.getDate() && mainUI.rankUserData &&
      mainUI._lastUserState === mainUI.rankUserData.state && [0, 1, 2].includes(mainUI._lastUserState)) {
    result.daily = {completed: mainUI._lastUserState === 1, source: "mainUiLayer"};
  }
  const topic = manager?.topicModel;
  if (Number.isSafeInteger(topic?.topic_id) && topic.topic_id > 0 && [0, 1].includes(topic.index)) {
    result.topic = {completed: topic.index === 1, source: "topicModel"};
  }

  const self = worldScene?._selfData;
  if (self && gameUid(self.uid) && gameUid(self.uid) === gameUid(worldScene._selfUid) &&
      (!result.uid || result.uid === gameUid(self.uid))) {
    profile(self.uid, self.nikeName);
    if ([0, 1, 2].includes(self.curState)) {
      result.world = {completed: self.curState === 2, source: "sheep-move-scene-mgr"};
    }
  }

  if (room && typeof room.roomId === "string" && room.roomId && Array.isArray(room.players)) {
    const mine = result.uid && room.players.find(p => gameUid(p.userId) === result.uid);
    const score = mine?.maxScore;
    const bestScore = Number.isSafeInteger(score) && score >= 0 ? score : null;
    let rank = null;
    if (mine) profile(mine.userId, mine.name);
    // Same ordering as the game's leaderboard. Never reorder the live array.
    function reachTime(p) {
      const time = p.reachTime;
      if (Number.isSafeInteger(time) && time >= 0) return time;
      if (!time || !Number.isInteger(time.low) || !Number.isInteger(time.high) || time.high < 0) return NaN;
      const n = time.high * 4294967296 + (time.low >>> 0);
      return Number.isSafeInteger(n) ? n : NaN;
    }
    const tied = mine && room.players.filter(p => p.maxScore === score);
    if (bestScore !== null && room.players.every(p => Number.isSafeInteger(p.maxScore) && p.maxScore >= 0) &&
        (tied.length === 1 || tied.every(p => Number.isFinite(reachTime(p))))) {
      const sorted = [...room.players].sort((a, b) => b.maxScore - a.maxScore || reachTime(a) - reachTime(b));
      rank = sorted.indexOf(mine) + 1;
    }
    result.ten = {roomId: room.roomId, plays: null, bestScore, rank, source: "eat-grass"};
  }
  return result;
}

// Refresh the two status views through their existing client read methods.
// Both operate on the signed-in player's own account. Room entry is separate.
async function queryClassicProgress(engine) {
  if (!engine.director?.getScene?.() || !engine.js?.getClassByName?.("mainUiLayer") ||
      typeof window === "undefined" || typeof window.__require !== "function") return null;
  const manager = window.__require("data-manager").default;
  const uid = manager.user?.uid;
  if (!uid) return null;
  const api = window.__require("api-sheep").default;
  const [rank, topic] = await Promise.allSettled([
    api.requestRankUserInfo(), api.getTopicData()
  ]);
  if (manager.user?.uid !== uid) return null;
  const state = rank.value?.err_code === 0 ? rank.value.data?.user?.state : null;
  const t = topic.status === "fulfilled" ? manager.topicModel : null;
  return {
    uid: String(uid),
    daily: [0, 1, 2].includes(state) ? {completed: state === 1} : null,
    topic: t?.topic_id > 0 && [0, 1].includes(t.index) ? {completed: t.index === 1} : null
  };
}

module.exports = {capturePlayer, queryClassicProgress};
