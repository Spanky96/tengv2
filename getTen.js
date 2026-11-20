"use strict";

const fs = require("node:fs");
const { parseArgs } = require("node:util");
const { solve } = require("./ten");

async function getTen({ endpoint, file, budgetMs = 2000 } = {}) {
    if (!Number.isSafeInteger(budgetMs) || budgetMs <= 0) throw new Error("--ms 必须为正整数");
    const data = file == null ?
        await require("./utils/devtoolsSession").readGameSnapshot("ten", endpoint) :
        JSON.parse(fs.readFileSync(file === "-" ? 0 : file, "utf8"));
    if (data?.error) throw new Error(data.error);
    return solve(data?.board ?? data, budgetMs);
}

if (require.main === module) {
    async function run() {
        const { values } = parseArgs({ options: {
            endpoint: { type: "string" }, board: { type: "string" },
            ms: { type: "string" }, help: { type: "boolean", short: "h" }
        } });
        if (values.help) {
            console.log("node getTen.js [--endpoint 调试地址 | --board 文件] [--ms 毫秒]\n" +
                "默认读取当前合了个十棋盘。--board - 从标准输入读取。score 为剩余棋盘可再获得的分数，" +
                "矩形坐标从 0 开始，含两端。");
            return;
        }
        if (values.endpoint !== undefined && values.board !== undefined)
            throw new Error("--endpoint 与 --board 只能选一项");
        const result = await getTen({ endpoint: values.endpoint, file: values.board,
            budgetMs: values.ms === undefined ? 2000 : Number(values.ms) });
        console.log(JSON.stringify(result));
    }
    run().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { getTen };
