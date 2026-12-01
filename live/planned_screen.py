"""Execute a solved board through the visible game window, one confirmed input at a time."""
from collections import Counter
from copy import deepcopy
import cv2
import json
from math import hypot
from pathlib import Path
import re
import sys
import tempfile
import time

from play_screen import FACE_FILES, Faces, ROOT, at_point, capture, dynamic_face_at, read_screen, run_tool


class Board:
    def __init__(self, plan):
        self.tiles = plan["tiles"]
        self.alive = {i for i,t in enumerate(self.tiles) if not t.get("parked")}
        self.types = [t["type"] for t in self.tiles]
        self.tray = plan["tray"]
        self.spacing = plan["spacing"]
        self.art = plan["art"]
        self.single_position = len({(t["x"],t["y"]) for t in self.tiles if not t.get("slot")}) == 1
        self.blockers = [{j for j, u in enumerate(self.tiles)
                          if not t.get("slot") and not u.get("slot") and u["layer"] > t["layer"] and abs(u["x"]-t["x"]) < self.spacing
                          and abs(u["y"]-t["y"]) < self.spacing} for t in self.tiles]

    def face(self, kind):
        art = self.art.get(str(kind), f"block/daily/block_{kind}")
        if art == "block/theme45/block_14":
            return "theme45-14"
        match = re.fullmatch(r"block/daily/block_(\d+)", art)
        if match and match[1] in FACE_FILES:
            return match[1]
        raise ValueError(f"游戏窗口尚不能识别图案 {art}，请使用游戏端连接")

    def visible(self):
        return {i: (self.face(self.types[i]), self.tiles[i]["x"], self.tiles[i]["y"]) for i in self.alive
                if not self.tiles[i].get("slot") and not self.blockers[i].intersection(self.alive)}

    def side_tops(self):
        tops = {}
        for i in self.alive:
            slot = self.tiles[i].get("slot")
            if slot and (slot not in tops or self.tiles[i]["depth"] > self.tiles[tops[slot]]["depth"]):
                tops[slot] = i
        return [(tops[slot], self.face(self.types[tops[slot]])) for slot in sorted(tops)]

    def advance(self, step):
        if "parked" in step:
            for i, kind in step["parked"]:
                self.alive.add(i)
                self.types[i] = kind
        else:
            self.alive.difference_update([step["tile"], *step["removed"]])
        for i, kind in step["changes"]:
            self.types[i] = kind
        self.tray = step["tray"]


def locate(visible, observed, transform, tolerance, sides=()):
    if len(visible) + len(sides) != len(observed):
        return None
    ox, oy, sx, sy = transform
    identified = {}
    taken = set()
    for i, (kind, x, y) in visible.items():
        targets = [j for j, (face, px, py) in enumerate(observed)
                   if face == kind and hypot(px-ox-sx*x, py-oy-sy*y) <= tolerance]
        if len(targets) != 1 or targets[0] in taken:
            return None
        j = targets[0]
        taken.add(j)
        identified[i] = observed[j][1:]
    extra = sorted((tile for j,tile in enumerate(observed) if j not in taken), key=lambda t:t[1])
    if extra and (max(t[2] for t in extra) - min(t[2] for t in extra) > tolerance*8 or
                  any(b[1]-a[1] < tolerance*3 for a,b in zip(extra, extra[1:]))):
        return None
    for (i, expected), (face,x,y) in zip(sides, extra):
        if expected != face:
            return None
        identified[i] = (x,y)
    return identified


def calibrate(visible, observed, width, spacing, sides=()):
    faces = Counter(t[0] for t in visible.values())
    faces.update(face for _,face in sides)
    if len(visible) < 2 or faces != Counter(t[0] for t in observed):
        return None
    points = list(visible.values())
    # The widest baseline minimizes error from integer screenshot coordinates.
    a, b = max(((a,b) for n,a in enumerate(points) for b in points[n+1:]),
               key=lambda pair: hypot(pair[1][1]-pair[0][1], pair[1][2]-pair[0][2]))
    dx, dy = b[1]-a[1], b[2]-a[2]
    length = hypot(dx, dy)
    if length < spacing:
        return None
    fits = []
    for kind, x, y in observed:
        if kind != a[0]:
            continue
        for other, x2, y2 in observed:
            if other != b[0]:
                continue
            scale = hypot(x2-x, y2-y) / length
            if not .075*width <= spacing*scale <= .18*width:
                continue
            for sy in (scale, -scale):
                transform = (x-scale*a[1], y-sy*a[2], scale, sy)
                matches = locate(visible, observed, transform, width*.012, sides)
                if matches is not None:
                    fits.append((transform, matches))
    if not fits or any(match != fits[0][1] for _, match in fits):
        return None
    return fits[0][0]


def verified_target(visible, observed, target, transform, width, spacing, read_dynamic=None):
    """The live checkpoint is exact. Still require the target face at its
    calibrated location, supported by other visible faces in this frame."""
    if target not in visible:
        return None
    by_face = {}
    for face,x,y in observed:
        by_face.setdefault(face, []).append((x,y))
    def check(fit):
        ox,oy,sx,sy = fit
        found = {}
        for i,(face,x,y) in visible.items():
            hits = [p for p in by_face.get(face, ()) if hypot(p[0]-ox-sx*x,p[1]-oy-sy*y) <= width*.012]
            if len(hits) == 1:
                found[i] = hits[0]
        required = min(len(visible), max(4,(2*len(visible)+2)//3))
        if target not in found and read_dynamic and len(found) >= required-1:
            face,x,y = visible[target]
            px,py = round(ox+sx*x), round(oy+sy*y)
            if read_dynamic(px,py,abs(sx)*spacing) == face:
                found[target] = (px,py)
        if (target in found and len(found) >= required
                and len(set(found.values())) == len(found)):
            return found
    if transform:
        found = check(transform)
        if found:
            return transform, found
    anchors = [v for v in visible.values() if v[0] in by_face]
    if len(anchors) < 4:
        return None
    # Use several baselines in case a far-corner face was not recognised.
    pairs = sorted(((hypot(b[1]-a[1],b[2]-a[2]),a,b) for n,a in enumerate(anchors)
                    for b in anchors[n+1:]), reverse=True)
    result = None
    for distance,a,b in pairs[:12]:
        if distance < spacing:
            break
        for x,y in by_face[a[0]]:
            for xx,yy in by_face[b[0]]:
                scale = hypot(xx-x,yy-y)/distance
                if not .075*width <= spacing*scale <= .18*width:
                    continue
                for sy in (scale,-scale):
                    fit = (x-scale*a[1],y-sy*a[2],scale,sy)
                    found = check(fit)
                    if found:
                        if result and found[target] != result[1][target]:
                            return None
                        result = (fit,found)
    return result


def full_frame(board, visible, sides, observed, rect, transform):
    tolerance = rect[2]*.012
    if transform or not visible:
        matches = locate(visible, observed, transform or (0,0,1,1), tolerance, sides)
        if matches is not None:
            return transform, matches
    if len(visible) == 1:
        i,(kind,x,y) = next(iter(visible.items()))
        matches = [locate(visible,observed,(px-x,py-y,1,1),tolerance,sides)
                   for face,px,py in observed if face == kind]
        unique = [m for m in matches if m is not None]
        if len(unique) == 1:
            px,py = unique[0][i]
            return ((px-x,py-y,1,1) if board.single_position else None), unique[0]
    fit = calibrate(visible,observed,rect[2],board.spacing,sides)
    return (fit,locate(visible,observed,fit,tolerance,sides)) if fit else (None,None)


def settled(read, board, transform, timeout=5, consecutive=1, verified_tile=None, read_dynamic=None):
    visible = board.visible()
    sides = board.side_tops()
    expected_tray = [board.face(kind) for kind in board.tray]
    until = time.monotonic() + timeout
    seen = 0
    previous = None
    while time.monotonic() < until:
        try:
            observed, tray, rect = read()
        except ValueError:
            seen = 0
            continue
        fit = transform
        matched = None
        if tray == expected_tray:
            fit,matched = full_frame(board,visible,sides,observed,rect,transform)
            if matched is None and verified_tile is not None:
                partial = verified_target(visible, observed, verified_tile, transform, rect[2], board.spacing, read_dynamic)
                if partial:
                    fit, matched = partial
        if matched is None:
            seen = 0
            continue
        # Motion of a few pixels in decorative effects does not change card IDs.
        signature = {verified_tile:matched[verified_tile]} if verified_tile in matched else matched
        stable = previous is not None and signature.keys() == previous.keys() and all(
            hypot(x-previous[i][0],y-previous[i][1]) <= 2 for i,(x,y) in signature.items())
        seen = seen + 1 if stable else 1
        previous = signature
        if seen >= consecutive:
            return fit, matched
    raise ValueError("游戏亮牌的位置、图案或暂存槽与这一步未对上，请确认游戏已停在刚才求解的棋盘上。")


def emit(op, seq, **extra):
    print(json.dumps(dict(op=op, seq=seq, **extra)), flush=True)


class ReadUnavailable(ValueError):
    pass


def check_classic(seq, after=False, permit=False):
    emit("check-classic", seq, after=after, permit=permit)
    line = sys.stdin.readline()
    if not line:
        raise EOFError
    msg = json.loads(line)
    if msg.get("seq") != seq or msg.get("op") != "classic":
        raise ValueError("微信核对回复的步号与当前步骤不一致")
    if msg.get("error"):
        if msg.get("unavailable"):
            raise ReadUnavailable(msg["error"])
        raise ValueError(msg["error"])
    return msg


def screen_checkpoint(read, board, actions, cursor, transform):
    # Compare the same two captures against every remaining checkpoint. A
    # later duplicate layout must not be mistaken for unique progress.
    frames = [read(),read()]
    actual_tray = frames[0][1]
    if actual_tray != frames[1][1]:
        return None
    probe = deepcopy(board)
    found = None
    for i in range(cursor,len(actions)):
        if [probe.face(t) for t in probe.tray] == actual_tray:
            visible,sides = probe.visible(),probe.side_tops()
            if len(visible)+len(sides) >= 2 or (len(probe.alive) == 1 and len(actual_tray) >= 2):
                fits = []
                for observed,_,rect in frames:
                    _,matches = full_frame(probe,visible,sides,observed,rect,transform)
                    if matches is None:
                        break
                    fits.append(matches)
                if len(fits) == 2 and all(hypot(x-fits[1][j][0],y-fits[1][j][1]) <= 2 for j,(x,y) in fits[0].items()):
                    if found is not None:
                        return None
                    found = i
        probe.advance(actions[i])
    return found


def panel_labels(image, rect, helper, folder, command):
    x,y,w,_ = map(int,rect)
    left, right = max(0,x-int(.05*w)), min(image.shape[1],x+int(1.05*w))
    top = max(0,y-int(1.4*w))
    area = image[top:,left:right]
    path = str(folder / "prompt.png")
    cv2.imwrite(path, area)
    return json.loads(run_tool([helper, command, path])), area, left, top


def assist_button(kind, image, rect, helper, folder):
    if rect is None:
        return None
    x,y,w,h = map(int,rect)
    if kind == "moveThree":
        area = image[y+h:, x:x+int(w*.35)]
        icon = cv2.imread(str(ROOT / "live" / "move-three.png"))
        thumb = cv2.resize(icon, None, fx=w/347, fy=w/347)
        th,tw = thumb.shape[:2]
        if area.shape[0] < th or area.shape[1] < tw:
            return None
        scores = cv2.matchTemplate(area, thumb, cv2.TM_CCOEFF_NORMED)
        _,score,_,(cx,cy) = cv2.minMaxLoc(scores)
        if score >= .88:
            return x+cx+tw//2, y+h+cy+th//2
        return None
    boxes, area, left, top = panel_labels(image, rect, helper, folder, "revive-label")
    buttons = []
    ah,aw = area.shape[:2]
    for bx,by,bw,bh in boxes:
        cx,cy = round((bx+bw/2)*aw),round((by+bh/2)*ah)
        if not .33*ah < cy < .93*ah:
            continue
        # Require the label to sit inside a coloured button, not in a title.
        patch = area[max(0,cy-round(bh*ah)):min(ah,cy+round(bh*ah)),
                     max(0,cx-round(bw*aw)):min(aw,cx+round(bw*aw))]
        if patch.size:
            hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
            if ((hsv[:,:,1] > 95) & (hsv[:,:,2] > 100)).mean() > .50:
                buttons.append((left+cx,top+cy))
    return buttons[0] if len(buttons) == 1 else None


def execute(plan, helper, folder):
    board = Board(plan)
    faces = Faces()
    info = json.loads(run_tool([helper, "window"]))
    rect = frame = None
    def read():
        nonlocal rect,frame
        frame = capture(info, folder)
        tiles, tray, rect = read_screen(frame, faces)
        return tiles, tray, rect
    def match_progress(cursor):
        try:
            return screen_checkpoint(read,board,plan["actions"],cursor,transform)
        except ValueError:
            return None
    transform = None
    confirmed_at = 0
    targets = {}
    preconfirmed = 0
    cursor = plan.get("resumeCursor", 0)
    for earlier in plan["actions"][:cursor]:
        board.advance(earlier)
    for seq, step in enumerate(plan["actions"][cursor:], cursor+1):
        assist = "parked" in step
        while True:
            emit("request", seq)
            line = sys.stdin.readline()
            if not line:
                return
            permission = json.loads(line)
            if permission["seq"] != seq:
                raise ValueError("网页下发的步号与游戏窗口不匹配")
            if preconfirmed == seq:
                break
            live = permission.get("classic", False)
            checked = False
            if permission.get("focus"):
                run_tool([helper, "focus", str(info["id"])])
            if live and permission.get("focus"):
                found = match_progress(seq-1)
                if found is None:
                    try:
                        verified = check_classic(seq)
                        if verified.get("deferred"):
                            emit("defer",seq)
                            continue
                        if verified.get("matched") != "before":
                            raise ValueError("未核对到当前步骤")
                        checked = True
                    except ReadUnavailable as exc:
                        # A transition may have finished during the failed read.
                        found = match_progress(seq-1)
                        if found is None:
                            emit("paused",seq,reason=f"{exc}。窗口未匹配到唯一一步，请显示原局后点继续")
                            continue
                    except ValueError as exc:
                        emit("paused", seq, reason=str(exc))
                        continue
                if found is not None and found > seq-1:
                    emit("screen-sync",seq,cursor=found)
                    # The parent restarts at the verified cursor.
                    sys.stdin.readline()
                    return
            # A settled post-click frame already describes the next turn.
            # After a pause or focus change, verify it again before acting.
            if step.get("kind") != "revive" and (live or permission.get("focus") or time.monotonic() - confirmed_at > .08):
                try:
                    tile = step.get("tile")
                    dynamic = live and tile is not None and board.tiles[tile].get("special") == 2
                    if live and not checked:
                        try:
                            transform, targets = settled(read, board, transform, timeout=.65,
                                                         consecutive=2 if permission.get("focus") else 1)
                        except ValueError:
                            try:
                                result = check_classic(seq)
                            except ReadUnavailable:
                                transform, targets = settled(read,board,transform,timeout=1.6,consecutive=2)
                            else:
                                if result.get("deferred"):
                                    emit("defer",seq)
                                    continue
                                checked = result.get("matched") == "before"
                                if not checked:
                                    raise ValueError("微信当前牌面无法核对")
                    if not live or checked:
                        transform, targets = settled(read, board, transform, timeout=2 if live else 5,
                                                     consecutive=2 if transform is None or checked else 1,
                                                     verified_tile=tile if checked else None,
                                                     read_dynamic=(lambda x,y,pitch: dynamic_face_at(frame,x,y,pitch,faces)) if dynamic else None)
                except ValueError as exc:
                    if not live:
                        raise
                    emit("paused", seq, reason=f"第 {seq} 步：{exc}")
                    continue
            if assist:
                target = assist_button(step["kind"], capture(info, folder), rect, helper, folder)
                label = "复活" if step["kind"] == "revive" else "移出三张"
                emit("notice", seq, reason=f"正在等待「{label}」结算。如游戏显示领取或确认提示，请在微信中处理。")
                if target is None:
                    emit("notice", seq, reason=f"请在微信中点「{label}」，牌面确认后会自动继续。")
                    break
            else:
                target = targets.get(step["tile"])
            if target is None:
                raise ValueError("计划中的目标牌仍被遮挡")
            if live:
                try:
                    # The latest screenshot located the target. This final
                    # permission check is local to the server (pause/stop).
                    permission = check_classic(seq, permit=True)
                    if permission.get("deferred"):
                        emit("defer", seq)
                        continue
                    if permission.get("matched") != "before":
                        raise ValueError("定位期间牌面已变化")
                except ValueError as exc:
                    emit("paused", seq, reason=str(exc))
                    continue
            try:
                at_point(helper, "click", info, *target)
                break
            except ValueError as exc:
                if "前台" not in str(exc) and "命中" not in str(exc):
                    raise
                emit("paused", seq, reason=str(exc))
        if preconfirmed == seq:
            emit("ack", seq)
            continue
        board.advance(step)
        next_step = plan["actions"][seq] if seq < len(plan["actions"]) else {}
        before_revive = next_step.get("kind") == "revive"
        try:
            timeout = (8 if assist else 1.6) if live else (100 if assist else 1.5 if before_revive else 5)
            transform, targets = settled(read, board, transform, timeout=timeout,
                                         consecutive=2 if not board.alive or assist else 1)
            confirmed_at = time.monotonic()
        except ValueError as exc:
            if live:
                try:
                    result = check_classic(seq, after=True)
                    if result.get("matched") == "after":
                        emit("ack",seq)
                        continue
                    if result.get("matched") == "before" and not before_revive and board.alive:
                        raise ValueError("微信还在点击前的牌面；继续时会先核对这一步")
                except ReadUnavailable as err:
                    # An animation can settle while the debugger is offline.
                    # Only observe here: this click has already been sent.
                    try:
                        transform, targets = settled(read,board,transform,timeout=2,consecutive=2)
                        confirmed_at = time.monotonic()
                        emit("ack",seq)
                        continue
                    except ValueError:
                        if not before_revive and board.alive:
                            raise ValueError(f"第 {seq} 步点击待确认。{err}。显示原局后可从当前棋盘继续") from err
                except ValueError as err:
                    if not before_revive and board.alive:
                        raise ValueError(f"第 {seq} 步待核对。{err}") from err
            if (seq == len(plan["actions"]) and not board.alive and not board.tray and rect is not None and
                    panel_labels(capture(info, folder), rect, helper, folder, "win-label")[0]):
                emit("ack", seq)
                continue
            if not before_revive:
                raise ValueError(f"第 {seq} 步未能确认结算。{exc}") from exc
            # The defeat dialog can hide the seventh card. A recognised revive
            # button confirms the full tray; otherwise wait for the exact board
            # after the player revives before acknowledging either action.
            if assist_button("revive", capture(info, folder), rect, helper, folder) is None:
                emit("notice", seq, reason="满槽弹窗遮住了棋盘，请在微信中完成复活。")
                after = deepcopy(board)
                after.advance(next_step)
                transform, targets = settled(read, after, transform, timeout=100, consecutive=2)
                confirmed_at = time.monotonic()
                board = after
                preconfirmed = seq+1
        emit("ack", seq)


if __name__ == "__main__":
    try:
        plan = json.loads(sys.stdin.readline())
        with tempfile.TemporaryDirectory(prefix="sheep-plan-") as directory:
            folder = Path(directory)
            helper = str(folder / "game-window")
            run_tool(["swiftc", str(ROOT / "live" / "gameWindow.swift"), "-o", helper])
            if plan.get("game") == "ten":
                from ten_screen import execute_ten
                execute_ten(plan, helper, folder)
            else:
                execute(plan, helper, folder)
    except EOFError:
        pass
    except (ValueError, KeyError, OSError) as error:
        sys.exit(str(error))
