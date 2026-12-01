# 羊了个羊棋盘求解器

每日一关和话题关可以从本机微信 DevTools 读取当前牌面，或从 JSON 重算。合了个十从正在玩的数字盘或 JSON 文件搜索高分框选顺序。使用 Node.js 22 及以上版本，调试入口无需设置代理或提供 token。

## 网页求解与游戏内执行

在项目目录运行 `node index.js`，浏览器会打开棋盘网页。保留终端运行，后台负责求解和派发步骤。首页可以查看玩家、三种玩法、棋盘、暂存槽与每一步的目标。

1. 在微信打开每日一关或话题关，在网页选择对应玩法，点「读取微信棋盘」。第一关期间即可预览游戏已提供的第二关。普通牌局的回放数据若含地图、图案组数和本局发牌种子，后台会还原图案并求解。资料不足时先显示布局和缺少的条件。微信进入第二关后会自动核对实盘。读盘、等待和求解都可以点「停止搜索」。导入含两关的 JSON 时网页会选取 `level1`。
2. 按本局剩余次数勾选「移出三张」和「复活」，默认各可用一次。后台先尝试普通解法，困难盘会继续尝试已勾选的道具。网页三消默认共搜索八秒，超时后可点「用这盘再搜 60 秒」复用同一份快照。
   得到完整走法后点「在游戏中执行」。Mac 会核对亮牌、暂存槽和移出区的堆顶，按步骤点牌或使用道具。若微信要求领取或确认道具，或按钮无法识别，请按网页提示在微信完成这一步，牌面核对成功后会自动继续。
3. 「已确认」显示游戏实际结算的步数。暂停或意外中断后，保持微信里的原局打开，点「从当前棋盘继续」。程序会核对剩余牌、卡槽和移出区，跳过已完成的步骤。如果手动改了走法，会从同一局的剩余牌面重算。变动砖块按当前图案定位。刷新网页也能回到中断的对局。
4. 「自动预览」、前后步、进度条和步骤列表用于查看解法。预览进度独立于游戏确认的步数。重新发牌或手动改变局面后，请重新载入这盘。

每日一关和话题关取得走法后，执行和续跑优先核对微信窗口。即使本机调试面板掉线，只要两帧画面能确认唯一进度，就可以在原局继续。画面有歧义时才请求 DevTools 读盘。连接连续失败时，两次读盘至少间隔 5、10、20 秒，之后保持 30 秒。这期间仍可用窗口画面继续。如果手动偏离原走法，需要等读盘恢复后再计算余牌。

在连接设置中可输入个人 token 或本机调试入口查玩家进度。「读取微信棋盘」读取当前玩法的牌面。Mac 窗口操作依赖系统的 `screencapture`、`swiftc` 和 Python 3 的 OpenCV、NumPy，以及当前终端的屏幕录制和辅助功能权限。`node index.js --inspect` 可以只检查微信窗口的亮牌、槽位和目标位置。

`node index.js --no-open` 仅启动本机服务并打印地址。`node index.js --cli` 打开原终端菜单。

## 在自有游戏构建中自动执行整盘

同机运行 `node index.js`，在游戏构建里引入 `live/gameClient.js`。每局发牌完成后调用一次 `connectRound`，传入终端打印的「游戏端配对地址」，等待玩家在网页上点「在游戏中执行」。录制或直播时可直接采集小游戏窗口。配对地址每次启动时生成，默认的回环地址适用于同机开发环境。

使用本项目普通发牌规则的自有构建，可以在收到本局地图时调用 `publishSecondLevelPreview(secondLevelMap, round.map_seed)`（从 `live/gameClient.js` 导出）。传入本局实际使用的第二关模板。函数将预览牌面附在该模板上，网页点「读取微信棋盘」即可读取。使用其他发牌规则的构建可将自身生成的初始棋盘快照放在 `secondLevelMap.replayBoard`，包含动态牌的牌序与随机状态。每次换局都要更新预览。

下列回调由游戏场景提供。`readBoard` 返回当前已结算的棋盘，三消使用前述快照格式，数字盘使用 `{board: 数字二维数组}`。操作回调走游戏原本的点牌、框选或道具逻辑，并在动作和动画结算完毕后完成 Promise。框选行列从 0 起算，包含两个端点。

```js
const { connectRound } = require("./live/gameClient");

async function joinBroadcast(url, game, { readBoard, selectTile, selectRectangle, selectSide, moveThree, revive }) {
  return connectRound({
    url,
    game, // daily、topic、ten
    startImmediately: false,
    supportsAssists: Boolean(selectSide && moveThree && revive),
    readBoard,
    applyMove(move) {
      if (move.kind === "tile") return selectTile(move.id, move.type);
      if (move.kind === "side") return selectSide(move.slot, move.type);
      if (move.kind === "moveThree") return moveThree();
      if (move.kind === "revive") return revive();
      return selectRectangle(move.startRow, move.startCol, move.endRow, move.endCol);
    }
  });
}
```

游戏场景持有返回的连接。末步结算后要保留最终快照直至 `connection.done` 完成，提前退出场景时调用 `connection.close()`。每次结算后核对剩余牌、动态牌面、暂存槽或数字矩阵，局面不一致时停止。新一局使用新的连接。

三消场景可在棋盘中提供 `assists: {moveThree: 1, revive: 0}`，逐项填写剩余的 0 或 1 次。游戏端连接在满槽等待复活时应返回七张牌的快照，并标记 `revivePending: true`。道具回调使用游戏原有交互，结算后按移出区 1 至 3 列返回完整堆序，每列从底到顶。

## 每日一关与话题关

打开微信里的目标棋盘，等发牌或三消动画结束，再运行对应命令。读盘器会在本机 `127.0.0.1:9333` 查找羊了个羊的 GameIndex，页面 ID 变化后也能重新定位。一次命令只分析当前这一盘。话题助力使用话题关入口。命令读取前台实际棋盘，结果中的 `mode` 保留客户端标记的 `daily`、`topic` 或 `world`。客户端缺少标记时显示 `null`。

```bash
node challenge.js
node topic.js
```

以下两条命令先保存当前话题棋盘，再对同一份数据延长搜索。保存路径需要使用新文件名。文件输入也支持 `--board -` 从标准输入读取。

```bash
node topic.js --save-board topic-board.json --ms 2000
node topic.js --board topic-board.json --ms 10000
```

| status | 含义 |
| --- | --- |
| `solved` | 普通步骤是卡片 ID。道具步骤带 `kind: "moveThree"` 或 `"revive"`，取回暂存牌使用 `{kind:"side",slot,type}`。已从起点复核至清盘。 |
| `unsolvable` | 在输出的规则模型和当前状态下，已证明允许的道具次数下无解。 |
| `unknown` | 命令行默认的两秒搜索预算用尽，或快照缺少复算所需的状态，详见 `reason`。 |

三消模型保留槽内顺序。第七张牌若能组成连续三张可立即消除。动态砖块用 `metaType=2` 识别，每次正常三消后按当时的随机数状态重新分配剩余动态牌的图案。飞碟局跟踪金砖剩余碎片、收集进度及触发时的补牌顺序。暂不支持的特殊效果或无法确定的状态会返回 `unknown`。

历史快照可以使用 `{blocks, tray, minBlockNum}`。每张主盘牌包含 `id, type, layer, row, rol`，槽按实际顺序保存。旧文件若缺少特殊牌标记，输出的 `assumption` 会注明普通牌假设。含已发牌面的 `levelData` 数组和 `{node:[…]}` 两种结构也可读取。普通局可导入含 `level1.levelData`、`level1.blockTypeData` 和 `map_seed` 的本局回放包，`type=0` 的空位按种子配牌。单份模板也可自带 `map_seed`。动态局使用 DevTools 导出的 `dynamicOrder` 和 `rngState`，金砖局还需保留主盘枚举顺序和采集状态。

## 合了个十

```bash
node getTen.js
node getTen.js --board numbers.json --ms 2000
```

单独运行 `node getTen.js` 会读取已开始的合了个十棋盘；也可用 `--endpoint` 传入其他本机调试链接。已有框选记录的盘面只计算剩余可再得的分数。

在 macOS 微信打开已开始的数字盘，网页选择「合了个十」并读取棋盘，算出走法后点「在游戏中执行」。程序会切回微信，根据窗口中可见的数字定位 16 × 10 棋盘，按走法拖选矩形。每一步都核对实际消除后的数字，再继续下一步。

如果读盘短暂中断，程序会自动重试。网页显示暂停或中断时，保持原局数字盘打开，点「从当前棋盘继续」。如果你手动消了几组，程序会核对已消除的数字，跳过已完成的步骤，必要时重新求解剩余数字。刷新网页后也可以继续同一局。暂停期间，微信里的比赛倒计时仍会继续。

文件可以是最多 16 行 × 10 列的数字数组，或带 `board` 字段的对象。数字 0 表示空格。输出的 `score` 是逐步复算得到的分数，`upperBound` 是数学上界，两者相等时 `provenOptimal` 为真。`steps` 中的行列从 0 开始，每个矩形包含两个端点。离线计算不会消耗星球币。

## 验证

```bash
npm test
```
