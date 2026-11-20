"use strict";

// This function is also evaluated in the selected Cocos game context.
function captureTen(engine) {
    const scene = engine.director.getScene();
    const todo = scene ? [scene] : [];
    const playing = [];
    while (todo.length) {
        const node = todo.pop();
        if (!node.activeInHierarchy) continue;
        for (const comp of node.getComponents(engine.Component)) {
            // The tutorial has its own component and board. Only the match
            // component starts a countdown and keeps an EatGrassData instance.
            if (typeof comp.showCountDown === "function" && typeof comp.initBoard === "function" &&
                comp.runtimeSessionActive && comp._playing && comp.boardBox?.activeInHierarchy) {
                playing.push(comp);
            }
        }
        for (const child of node.children) todo.push(child);
    }
    if (playing.length !== 1) return { error: playing.length ?
        "检测到多个进行中的合了个十棋盘" : "当前没有进行中的合了个十棋盘" };
    const game = playing[0];
    if (game._touchId >= 0) return { error: "当前正在框选，请松开后重新读取" };
    // initBoard draws these row-major digits. clearGrids turns eaten cells
    // into zero, even when the corresponding sprites are still animating.
    const data = game._runtimeData?.boardData;
    if (!Array.isArray(data) || data.length !== 16) return { error: "未能读取完整的 16×10 数字棋盘" };
    const board = [];
    for (const row of data) {
        if (!(Array.isArray(row) || ArrayBuffer.isView(row)) || row.length !== 10)
            return { error: "未能读取完整的 16×10 数字棋盘" };
        const digits = Array.from(row);
        if (digits.some(n => !Number.isInteger(n) || n < 0 || n > 9))
            return { error: "合了个十棋盘包含无法识别的数字" };
        board.push(digits);
    }
    return { board };
}

module.exports = { captureTen };
