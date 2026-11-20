"use strict";
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
const { createReplay } = require("./visualReplay");

if (!isMainThread && workerData?.task === "solveBoard") {
  const { board, game, budget, previousSteps } = workerData;
  parentPort.postMessage(createReplay(board, game, budget, previousSteps));
}

function backgroundSolve(board, game, budget, signal, previousSteps) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(__filename, {workerData:{task:"solveBoard", board, game, budget, previousSteps}});
    const abort = () => {
      worker.terminate().catch(() => {});
      reject(signal.reason);
    };
    signal?.addEventListener("abort", abort, {once:true});
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => {
      signal?.removeEventListener("abort", abort);
      reject(new Error("求解进程在返回走法前退出"));
    });
  });
}

module.exports = {backgroundSolve};
