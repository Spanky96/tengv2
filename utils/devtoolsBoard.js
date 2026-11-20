// A single read of the foreground Cocos board. This function also runs in the
// game context, so keep all dependencies inside it and return only board data.
function captureBoard(engine, secondLevel = false, verifyExecution = false) {
    const scene = engine.director.getScene();
    const pending = scene ? [scene] : [];
    const boards = [];
    while (pending.length) {
        const node = pending.pop();
        if (!node.activeInHierarchy) continue;
        if (node.name === "gameLayer") {
            for (const layer of node.getComponents(engine.Component)) {
                if (typeof layer.crushBlockNode !== "function" || !layer.chessboard) continue;
                const board = layer.chessboard.getComponents(engine.Component)
                    .find(comp => comp.parentComp === layer && comp.nowLevelBlockObj);
                if (board) boards.push({ layer, board });
            }
        }
        for (const child of node.children) pending.push(child);
    }
    if (boards.length !== 1) {
        return { error: boards.length ? "检测到多个活动棋盘，无法确定当前牌局" : "当前场景没有活动的经典三消棋盘", transient: !boards.length };
    }
    const { layer, board } = boards[0];
    const gameType = layer._recoveryController?.cachedIdentity?.startGameParam?.gameType;
    const modes = { 3: "daily", 4: "topic", 6: "world" };
    const identity = {gameType: Number.isInteger(gameType) ? gameType : null, mode: modes[gameType] || null};
    function unsettled(error) {
        return secondLevel && layer.playLevelNum === 1 ? {level:1, pendingDeal:true, ...identity} : {error, transient:true};
    }
    if (secondLevel && (layer.playLevelNum === 0 || (layer.playLevelNum === 1 && !board.boardInit))) {
        const result = {level:layer.playLevelNum, ...identity};
        if (result.level === 1) result.pendingDeal = true;
        const next = layer.levelDataArray?.[1];
        if (next?.replayBoard?.blocks?.length || next?.replayBoard?.levelData) {
            result.level1 = next.replayBoard;
            return result;
        }
        if (!next?.levelData) return result;
        const blocks = [];
        for (const [key, group] of Object.entries(next.levelData)) {
            const tiles = group?.node ?? group;
            if (!Array.isArray(tiles)) return result;
            for (const t of tiles) {
                if (!t || ![t.layerNum ?? Number(key), t.rowNum, t.rolNum].every(Number.isSafeInteger)) return result;
                blocks.push({id:t.id == null ? undefined : String(t.id), type:t.type ?? 0,
                    layer:t.layerNum ?? Number(key), row:t.rowNum, rol:t.rolNum,
                    metaType:t.metaType, metaData:t.metaData, moldType:t.moldType});
            }
        }
        if (blocks.length) result.level1 = {blocks, minBlockNum:next.minBlockNum,
            goldBlockData:next.goldBlockData ? {collectCount:next.goldBlockData.collectCount} : null};
        return result;
    }
    const trayArea = board.crushAreaNode?.getComponents(engine.Component)
        .find(comp => Array.isArray(comp.crushArray));
    const moveArea = board.moveOutArea?.getComponents(engine.Component)
        .find(comp => comp.moveOutObj);
    if (!board.blockArea || !trayArea || !moveArea) return { error: "当前棋盘缺少牌区、卡槽或移出区" };

    function card(comp) {
        const d = comp?.cardDataObj;
        if (!d || d.id == null || !Number.isSafeInteger(d.type) || d.type <= 0)
            throw new Error("棋盘中有未发牌或缺少编号的卡片");
        return {
            id: String(d.id), type: d.type, cardId: d.cardId,
            layer: d.layerNum, row: d.rowNum, rol: d.rolNum,
            metaType: d.metaType, metaData: d.metaData, moldType: d.moldType,
            artPath: typeof comp._blockSFPath === "string" && /^block\/(daily|theme\d+)\/block_\d+$/.test(comp._blockSFPath)
                ? comp._blockSFPath : undefined
        };
    }

    const blocks = [];
    // Match chessboard.foreachBlockComponent, including object key order.
    for (const rows of Object.values(board.nowLevelBlockObj)) {
        for (const cols of Object.values(rows)) {
            for (const node of Object.values(cols)) {
                if (!engine.isValid(node) || node.parent !== board.blockArea)
                    return unsettled("棋盘有正在移出牌区的卡片，请等动画结束");
                const comp = node.getComponents(engine.Component).find(c => c.cardDataObj);
                if (comp?.isChoosed) return unsettled("棋盘有正在移动的卡片，请等动画结束");
                blocks.push(card(comp));
            }
        }
    }
    const tray = trayArea.crushArray.map(card);
    const info = `棋盘 ${blocks.length} 张，槽内 ${tray.length}/${trayArea.failNumber} 张`;
    const full = verifyExecution && !layer.gameIsWin && tray.length === 7 && trayArea.failNumber === 7;
    const win = verifyExecution && layer.gameIsWin && !blocks.length && !tray.length;
    if (!full && !win && (layer.gameIsWin || layer.isGameOver || layer.gameIsStop || trayArea.gameOverStatus ||
        tray.length >= trayArea.failNumber)) return { error: `当前牌局已暂停或结束（${info}）` };
    const pendingTriple = tray.some((c, i) =>
        c.type === tray[i + 1]?.type && c.type === tray[i + 2]?.type);
    if (!board.boardInit || trayArea._playingAlien ||
        pendingTriple || trayArea.crushArray.some(c => !c.isReady))
        return unsettled(`棋盘正在初始化或结算（${info}）`);

    const moveOutSlots = {};
    for (const [slot, cards] of Object.entries(moveArea.moveOutObj)) {
        if (!Array.isArray(cards)) return { error: "无法辨认移出区的卡堆" };
        moveOutSlots[slot] = cards.map(card);
    }
    const parked = Object.values(moveOutSlots).flat();
    if (!win && !blocks.length && !parked.length) return unsettled("当前棋盘正在等待发牌或结算");
    const all = [...blocks, ...tray, ...parked];
    if (new Set(all.map(c => c.id)).size !== all.length) return unsettled("牌区之间出现重复编号，请等棋盘稳定");

    const rng = board.mapXorShift;
    const words = rng && [rng._state0U, rng._state0L, rng._state1U, rng._state1L];
    const gold = board.nowLevelData?.goldBlockData;
    const used = layer._goldLayer?._used;
    return {
        blocks, tray, moveOut: parked.length, moveOutSlots,
        minBlockNum: board.minBlockNum, trayLimit: trayArea.failNumber,
        boardOrder: blocks.map(b => b.id),
        dynamicOrder: blocks.filter(b => b.metaType === 2).map(b => b.id),
        rngState: words?.every(Number.isInteger) ? words : null,
        goldCollectCount: board.goldCollectCount,
        goldBlockData: gold ? { collectCount: gold.collectCount } : null,
        goldUsed: typeof used === "boolean" ? used : null,
        level: layer.playLevelNum, gameIsStop: layer.gameIsStop, gameIsWin: layer.gameIsWin,
        ...(full ? {revivePending:true} : {}),
        ...identity
    };
}

function readDevtoolsBoard(endpoint, options) {
    return require("./devtoolsSession").readGameSnapshot("classic", endpoint, options);
}

module.exports = { readDevtoolsBoard, captureBoard };
