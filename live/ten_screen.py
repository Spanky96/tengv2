"""Locate the visible number grid and play confirmed rectangle gestures."""
import json
import subprocess
import sys
import time

import numpy as np
import cv2

from play_screen import run_tool


def axis_models(coords, extent, cells, text_height):
    """Candidate evenly spaced cell centres, ranked by repeated OCR alignment."""
    tolerance = max(1.5, text_height * .30)
    lines = []
    for value in sorted(coords):
        if lines and value - lines[-1][0] / lines[-1][1] <= tolerance:
            lines[-1][0] += value
            lines[-1][1] += 1
        else:
            lines.append([value, 1])
    lines = sorted(sorted(lines, key=lambda line: -line[1])[:48], key=lambda line: line[0]/line[1])
    centres = np.array([total/n for total, n in lines])
    weights = np.array([n for _, n in lines])
    models = {}
    for i, left in enumerate(centres):
        for right in centres[i+1:]:
            for span in range(1, cells):
                pitch = (right-left) / span
                if not max(6, .8*text_height) <= pitch <= extent/cells*1.03:
                    continue
                for col in range(cells-span):
                    start = left - col*pitch
                    if start < .30*pitch or start+(cells-1+.30)*pitch >= extent:
                        continue
                    models[round(start), round(pitch*4)] = (start, pitch)
    if not models:
        return []
    candidates = np.array(list(models.values()))
    # Bound temporary memory even when the window includes a text console.
    scores = []
    for batch in np.array_split(candidates, max(1, (len(candidates)+2047)//2048)):
        indices = (centres - batch[:, 0:1]) / batch[:, 1:2]
        error = np.abs(indices - np.rint(indices))
        aligned = (indices > -.20) & (indices < cells-1+.20) & (error < .20)
        scores.extend(((1-error)*aligned*weights).sum(axis=1))
    top = []
    for i in np.argsort(scores)[::-1]:
        start, pitch = candidates[i]
        if any(abs(start-a) < .2*pitch and abs(start+(cells-1)*pitch-a-(cells-1)*b) < .2*pitch for a,b in top):
            continue
        top.append((start, pitch))
        if len(top) == 12:
            break
    return top


def calibration(grid, observations, width, height, previous=None):
    """Match digits against their model positions, including inverted row order."""
    board = np.asarray(grid)
    rows, cols = board.shape
    boxes = np.asarray(observations, dtype=float)
    if not len(boxes):
        raise ValueError("未识别到窗口中的棋盘数字")
    digits = boxes[:,0].astype(int)
    xs, ys = boxes[:,1]*width, boxes[:,2]*height
    glyph_height = np.median(boxes[:,4])*height
    occupied = np.count_nonzero(board)

    def evidence(fit):
        x,y,dx,dy = fit
        cf, rf = (xs-x)/dx, (ys-y)/dy
        c,r = np.rint(cf).astype(int), np.rint(rf).astype(int)
        inside = ((c >= 0) & (c < cols) & (r >= 0) & (r < rows) &
                  (np.abs(c-cf) < .23) & (np.abs(r-rf) < .23))
        indices = r[inside]*cols+c[inside]
        agree = board.flat[indices] == digits[inside]
        return len(np.unique(indices[agree])), len(np.unique(indices[~agree]))

    if previous:
        hits, wrong = evidence(previous)
        if hits >= min(occupied, 10) and wrong == 0:
            return previous
    xs_fit = axis_models(xs, width, cols, glyph_height)
    ys_fit = axis_models(ys, height, rows, glyph_height)
    matches = []
    for x,dx in xs_fit:
        for y,dy in ys_fit:
            for top,step in [(y,dy), (y+(rows-1)*dy,-dy)]:
                fit = (x,top,dx,step)
                hits, wrong = evidence(fit)
                if hits >= max(3,min(10,occupied)) and wrong <= max(1,hits//6):
                    matches.append((hits-2*wrong,fit))
    if matches:
        matches.sort(reverse=True)
        score,best = matches[0]
        for other,fit in matches[1:]:
            if other < score-max(1,score*.08):
                break
            if any(abs(a-b) > min(best[2],abs(best[3]))*.26 for a,b in zip(corners(best), corners(fit))):
                raise ValueError("识别到多个可能的数字棋盘位置")
        return best
    raise ValueError("屏幕数字的位置和图案与这盘走法未对上")


def corners(fit):
    x,y,dx,dy = fit
    return (x,y,x+9*dx,y+15*dy)


def drag_points(fit, move):
    x,y,dx,dy = fit
    # Include both end cell centres, also for a single row or column.
    return [round(x+(move["startCol"]-.27)*dx), round(y+(move["startRow"]-.27)*dy),
            round(x+(move["endCol"]+.27)*dx), round(y+(move["endRow"]+.27)*dy)]

def visual_fit(image, grid):
    """Find the grid by learning what each digit looks like in this screenshot.

    Repeated outlines propose cell centres. Score each proposed layout using two
    disjoint sets of tiles: exemplars from either half must identify the other.
    """
    height, width = image.shape[:2]
    board = np.asarray(grid)
    rows, cols = board.shape
    rr, cc = np.nonzero(board)
    labels = board[rr, cc]
    groups = [np.flatnonzero(labels == n) for n in range(1,10) if np.count_nonzero(labels == n) >= 2]
    if len(groups) < 2 or sum(map(len, groups)) < 10:
        return None
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    contours, _ = cv2.findContours(cv2.Canny(gray, 30, 85), cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    rects = sorted(set(cv2.boundingRect(c) for c in contours))
    upper = min(width/cols, height/rows)*1.12
    boxes = np.array([(x+w/2,y+h/2,h) for x,y,w,h in rects if 5 <= h <= upper and 2 <= w <= upper and .13 < w/h < 2.1])
    if not len(boxes):
        return None
    heights, counts = np.unique(np.rint(boxes[:,2]/3).astype(int), return_counts=True)
    pitches = []
    for i in np.argsort(counts)[::-1]:
        h = heights[i]*3
        if h < 6 or any(abs(h-used) < max(3, .22*h) for used in pitches):
            continue
        pitches.append(h)
        if len(pitches) == 4:
            break

    offsets = np.linspace(-.31, .31, 11, dtype=np.float32)
    train = [indices[::2] for indices in groups]
    test = [indices[1::2] for indices in groups]
    def identify(patches, training, testing):
        templates = np.array([patches[indices].mean(axis=0) for indices in training])
        templates /= np.maximum(.001, np.linalg.norm(templates, axis=1, keepdims=True))
        ids = np.concatenate(testing)
        expected = np.repeat(np.arange(len(groups)), [len(indices) for indices in testing])
        similarity = np.einsum("ik,jk->ij", patches[ids], templates)
        correct = similarity[np.arange(len(ids)),expected].copy()
        similarity[np.arange(len(ids)),expected] = -2
        margin = correct-similarity.max(axis=1)
        return float((margin > .06).mean()), float(np.median(correct)), float(np.median(margin))

    fits = {}
    for h in pitches:
        marks = boxes[np.abs(boxes[:,2]-h) <= max(2,.12*h)]
        xs = axis_models(marks[:,0],width,cols,h)
        ys = axis_models(marks[:,1],height,rows,h)
        for x,dx in xs:
            for y,dy in ys:
                if not .55 <= dx/dy <= 1.85:
                    continue
                for top,step in [(y,dy), (y+(rows-1)*dy,-dy)]:
                    fit = (x,top,dx,step)
                    key = tuple(round(a) for a in corners(fit))
                    if key in fits:
                        continue
                    fits[key] = (0,fit)
                    # Sample identical upright patches even when row zero is at the bottom.
                    mx = np.broadcast_to((x+cc[:,None,None]*dx+dx*offsets), (len(rr),11,11))
                    my = np.broadcast_to((top+rr[:,None,None]*step+dy*offsets[:,None]), mx.shape)
                    sample = cv2.remap(image, mx.reshape(-1,11).astype('float32'), my.reshape(-1,11).astype('float32'),
                                       cv2.INTER_LINEAR).reshape(len(rr),-1).astype('float32')
                    sample -= sample.mean(axis=0)
                    norm = np.linalg.norm(sample, axis=1, keepdims=True)
                    if np.median(norm) < 30:
                        continue
                    sample /= np.maximum(1,norm)
                    accuracy, agreement, margin = np.minimum(identify(sample, train, test), identify(sample, test, train))
                    if accuracy >= .88 and agreement > .55 and margin > .13:
                        fits[key] = (accuracy+.15*agreement+.08*margin,fit)
    ranked = sorted(fits.values(),reverse=True)
    if not ranked or not ranked[0][0]:
        return None
    score,best = ranked[0]
    for other,fit in ranked[1:]:
        if other < score-.035:
            break
        if any(abs(a-b) > min(best[2],abs(best[3]))*.25 for a,b in zip(corners(best),corners(fit))):
            return None
    return best


def faces_match(previous, pixels, cells):
    fit, reference = previous
    x,y,dx,dy = fit
    for r,c in cells:
        cx, cy = round(x+c*dx), round(y+r*dy)
        w,h = max(2,round(abs(dx)*.28)), max(2,round(abs(dy)*.28))
        before = reference[cy-h:cy+h+1, cx-w:cx+w+1]
        now = pixels[cy-h:cy+h+1, cx-w:cx+w+1]
        if not before.size or min(before.std(axis=(0,1)).max(), now.std(axis=(0,1)).max()) < 10:
            return False
        if cv2.absdiff(before,now).mean() > 12:
            similarity = cv2.matchTemplate(now,before,cv2.TM_CCOEFF_NORMED)
            if similarity[0,0] < .85:
                return False
    return True


def window_pixels(folder, info):
    image = str(folder / "ten.png")
    run_tool(["screencapture", "-x", "-o", "-l"+str(info["id"]), image])
    pixels = cv2.imread(image)
    if pixels is None or abs(pixels.shape[1]/pixels.shape[0]-info["width"]/info["height"]) > .01:
        raise ValueError("未能读取完整游戏窗口")
    return cv2.resize(pixels, (info["width"], info["height"]), interpolation=cv2.INTER_AREA)


def locate(helper, folder, grid, info, previous, hint=None):
    pixels = window_pixels(folder, info)
    if previous and faces_match(previous, pixels, zip(*np.nonzero(grid))):
        return previous
    fit = visual_fit(pixels, grid)
    if fit:
        return fit, pixels
    reason = "未能定位数字棋盘"
    for method in ("digits", "digits-accurate"):
        try:
            output = subprocess.run([helper,method,str(folder / "ten.png")], capture_output=True, text=True, timeout=2.5, check=True)
            observations = json.loads(output.stdout)
            fit = calibration(grid, observations, info["width"], info["height"], previous[0] if previous else hint)
            return fit, pixels
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
            continue
        except ValueError as exc:
            reason = str(exc)
    raise ValueError(reason+"。请完整显示数字棋盘，再点「从当前棋盘继续」。")


def emit(op, seq, **fields):
    print(json.dumps(dict(op=op, seq=seq, **fields)), flush=True)


def reply(seq):
    line = sys.stdin.readline()
    if not line:
        raise EOFError
    msg = json.loads(line)
    if msg.get("seq") != seq:
        raise ValueError("网页回复的框选步号不一致")
    return msg


class GridUnavailable(ValueError):
    pass


class PlanUpdated(Exception):
    def __init__(self, message):
        self.message = message


def read_grid(seq, before_drag=False):
    emit("read-grid", seq, beforeDrag=before_drag)
    msg = reply(seq)
    if before_drag and msg.get("deferred"):
        return None
    if msg.get("op") == "sync":
        raise PlanUpdated(msg)
    if msg.get("op") != "grid" or not msg.get("board"):
        raise GridUnavailable(msg.get("error") or "无法读取微信当前数字盘")
    return msg["board"]


def after_move(grid, move):
    top, bottom = move["startRow"], move["endRow"]
    left, right = move["startCol"], move["endCol"]
    if not (0 <= top <= bottom < len(grid) and 0 <= left <= right < len(grid[0])):
        raise ValueError("框选坐标超出数字盘")
    if sum(sum(row[left:right+1]) for row in grid[top:bottom+1]) != 10:
        raise ValueError("当前矩形内的数字之和不等于 10")
    after = [row.copy() for row in grid]
    for row in after[top:bottom+1]:
        row[left:right+1] = [0]*(right-left+1)
    return after


def execute_ten(plan, helper, folder):
    grid = plan["grid"]
    actions = plan["actions"]
    cursor = plan.get("resumeCursor", 0)
    for move in actions[:cursor]:
        grid = after_move(grid, move)
    location = info = None
    saved = plan.get("calibration")
    dragged = False
    while cursor < len(actions):
        seq, move = cursor + 1, actions[cursor]
        after = after_move(grid, move)
        emit("request", seq)
        permission = reply(seq)
        try:
            # A delayed settlement may already have finished while paused.
            recalibrate = permission.get("focus") or location is None
            if dragged or recalibrate:
                actual = read_grid(seq, before_drag=True)
                if actual is None:
                    emit("defer", seq)
                    continue
                if dragged and actual == after:
                    grid, cursor, dragged = after, seq, False
                    emit("ack", seq)
                    continue
                if actual != grid:
                    raise ValueError("微信数字盘与当前步骤不一致，请重新读取这盘棋盘")
            if recalibrate:
                try:
                    window = json.loads(run_tool([helper, "window"]))
                    if not info or any(info[key] != window[key] for key in ("id", "width", "height")):
                        location = None
                    info = window
                    run_tool([helper,"focus",str(info["id"])])
                    size = [info[key] for key in ("id", "width", "height")]
                    hint = saved["fit"] if saved and saved["window"] == size else None
                    location = locate(helper, folder, grid, info, location, hint)
                    saved = dict(window=size, fit=list(map(float,location[0])))
                    emit("calibrated", seq, calibration=saved)
                except ValueError as exc:
                    emit("paused", seq, reason=str(exc))
                    continue
            else:
                cells = [(r,c) for r in range(move["startRow"],move["endRow"]+1)
                         for c in range(move["startCol"],move["endCol"]+1) if grid[r][c]]
                try:
                    if not faces_match(location, window_pixels(folder,info), cells):
                        # Manual play can clear our next rectangle between gestures.
                        # Give the server the live board before pausing for an obstruction.
                        if read_grid(seq, before_drag=True) is None:
                            emit("defer", seq)
                            continue
                        raise ValueError("这一步的数字在窗口中被遮挡或位置已变，请显示棋盘后继续。")
                except GridUnavailable:
                    raise
                except ValueError as exc:
                    emit("paused",seq,reason=str(exc))
                    continue
            # Recheck the countdown/board and any pause issued while locating the window.
            actual = read_grid(seq, before_drag=True)
            if actual is None:
                emit("defer", seq)
                continue
            if actual != grid:
                raise ValueError("定位期间数字盘已变化，请重新读取棋盘")
            try:
                run_tool([helper,"drag",str(info["id"]),str(info["width"]),str(info["height"]),
                          *map(str,drag_points(location[0],move))])
            except ValueError as exc:
                emit("paused", seq, reason=str(exc))
                continue
            dragged = True
            until = time.monotonic()+1.8
            while True:
                try:
                    actual = read_grid(seq)
                except ValueError as exc:
                    if "当前正在框选" not in str(exc) or time.monotonic() >= until:
                        raise
                    time.sleep(.035)
                    continue
                if actual == after:
                    break
                if actual != grid:
                    raise ValueError("游戏消除的数字与这一步不同，请重新读取实盘")
                if time.monotonic() >= until:
                    emit("paused", seq, reason="微信尚未确认这次框选。请显示数字盘，再点「从当前棋盘继续」。")
                    break
                time.sleep(.035)
            if actual == after:
                grid, cursor, dragged = after, seq, False
                emit("ack", seq)
        except GridUnavailable as exc:
            # Keep both the calibrated window and the unconfirmed drag. On resume
            # read the board before issuing another gesture.
            emit("paused", seq, reason=str(exc))
        except PlanUpdated as update:
            state = update.message
            grid, actions, cursor = state["board"], state["actions"], state["cursor"]
            dragged = False
