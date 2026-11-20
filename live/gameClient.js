"use strict";

// Import from the game's broadcast build. Both callbacks belong to the
// active round; applyMove resolves after its normal animation and settlement.
function wechatRequest(url, data) {
  return new Promise((resolve, reject) =>
    wx.request({
      url,
      method: "POST",
      data,
      timeout: 8000,
      header: { "content-type": "application/json" },
      success(response) {
        if (response.statusCode === 200) resolve(response.data);
        else reject(new Error(response.data?.error || "导播服务返回 " + response.statusCode));
      },
      fail(error) {
        reject(new Error(error.errMsg || "无法连接导播服务"));
      },
    }),
  );
}

async function connectRound({ url, game, readBoard, applyMove, request = wechatRequest, intervalMs = 150,
  moveIntervalMs = 0, startImmediately = false, supportsAssists = false }) {
  if (typeof readBoard !== "function" || typeof applyMove !== "function")
    throw new Error("缺少游戏端动作或读盘函数");
  if (![intervalMs, moveIntervalMs].every(ms => Number.isFinite(ms) && ms >= 0)) throw new Error("轮询间隔无效");
  const { id, skippedLevel } = await request(url, { op: "join", game, board: await readBoard(), startImmediately, supportsAssists });
  if (skippedLevel === 0) return {done:Promise.resolve({completed:false, skippedLevel, reason:"第一关已跳过，第二关发牌时接入"}), async close() {}};
  if (!id) throw new Error("导播服务未返回对局编号");
  const send = (op, fields = {}) => request(url, { op, id, ...fields });
  let open = true;

  async function play() {
    let seq = 0;
    try {
      while (open) {
        let next = await send("poll");
        if (open && next.kind === "check") {
          const board = await readBoard();
          if (!open) break;
          next = await send("poll", { board });
        }
        if (open && next.kind === "move") {
          if (next.seq !== seq + 1) throw new Error("导播动作序号不连续");
          // Includes tile picks and rectangular selections, using the same
          // game-side input entry points and checks as a human player.
          await applyMove(next.move);
          if (!open) break;
          seq++;
          do {
            const board = await readBoard();
            if (!open) break;
            next = await send("ack", { seq, board, settle: true });
            if (next.kind === "settling") await new Promise(resolve => setTimeout(resolve, 60));
          } while (open && next.kind === "settling");
          if (next.kind === "wait") {
            if (moveIntervalMs) await new Promise(resolve => setTimeout(resolve, moveIntervalMs));
            continue;
          }
        }
        if (next.kind === "end") return { completed: !next.reason, reason: next.reason };
        if (open) await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
      return { completed: false, reason: "游戏端已退出" };
    } catch (error) {
      if (open) await send("error", { reason: error.message }).catch(() => {});
      return { completed: false, reason: error.message };
    } finally {
      open = false;
    }
  }

  const done = play();
  return {
    done,
    async close() {
      if (!open) return;
      open = false;
      await send("leave");
    },
  };
}

module.exports = { connectRound, publishSecondLevelPreview:require("../sheep-solver/deal").publishSecondLevelPreview };
