"""Play the visible classic board through the ordinary macOS game window."""
import argparse
from collections import Counter
from functools import lru_cache
import json
from pathlib import Path
import subprocess
import sys
import tempfile

try:
    import cv2
    import numpy as np
except ImportError:
    sys.exit("当前 python3 环境缺少 OpenCV 或 NumPy。请先安装 opencv-python 和 numpy。")


ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "web" / "tiles"
FACE_FILES = {p.stem: p for p in ART.glob("*.png")}
NAMES = json.loads((ART / "names.json").read_text())
NAMES["theme45-14"] = "蓝鸟"


def components(mask):
    return cv2.connectedComponentsWithStats(mask)[2][1:]


def tray_rect(image):
    height, width = image.shape[:2]
    rim = cv2.inRange(image, (71, 77, 81), (84, 90, 95))
    bands = [(x, y, w, h) for x, y, w, h, _ in components(rim)
             if 4.2 < w / h < 6.8 and w > width * .22 and y > height * .57]
    if len(bands) != 1:
        raise ValueError("画面中没有可确认的三消暂存槽。请在微信打开每日一关或话题关，等发牌结束。")
    return bands[0]


class Faces:
    def __init__(self):
        self.originals = {name: cv2.imread(str(path), cv2.IMREAD_UNCHANGED) for name, path in FACE_FILES.items()}
        self.scaled = {}

    def templates(self, width):
        if width not in self.scaled:
            result = []
            for name, tile in self.originals.items():
                height, size = tile.shape[:2]
                for scale in (.69, .75, .81, .87, .93):
                    k = width * scale / max(size, height)
                    face = cv2.resize(tile, (max(4, round(size*k)), max(4, round(height*k))), interpolation=cv2.INTER_AREA)
                    mask = (face[:, :, 3] > 200).astype(np.uint8)
                    result.append((name, face[:, :, :3].copy(), mask, int(mask.sum()) * 3))
            self.scaled[width] = result
        return self.scaled[width]

    def classify(self, crop, width):
        return self._classify(crop.shape, crop.tobytes(), width)

    @lru_cache(maxsize=512)
    def _classify(self, shape, pixels, width):
        crop = np.frombuffer(pixels, dtype=np.uint8).reshape(shape)
        scores = {}
        for name, face, mask, count in self.templates(width):
            if face.shape[0] > crop.shape[0] or face.shape[1] > crop.shape[1] or not count:
                continue
            errors = cv2.matchTemplate(crop, face, cv2.TM_SQDIFF, mask=mask)
            score = (max(0., float(errors.min())) / count) ** .5
            scores[name] = min(scores.get(name, float("inf")), score)
        ranked = sorted(scores, key=scores.get)
        if len(ranked) >= 2 and scores[ranked[0]] < 44 and scores[ranked[1]] - scores[ranked[0]] > 10:
            return ranked[0]
        return None


def dynamic_background(image):
    # The changing tile has a pale blue upper half and a darker lower half.
    # Its animated border is outside both regions.
    upper = cv2.inRange(image, (245, 234, 204), (255, 252, 226))
    lower = cv2.inRange(image, (202, 188, 122), (227, 213, 148))
    return upper, lower


def dynamic_face_at(image, cx, cy, pitch, faces):
    size = round(pitch)
    x,y = round(cx-size/2),round(cy-size/2)
    if size < 8 or x < 0 or y < 0 or x+size > image.shape[1] or y+size > image.shape[0]:
        return None
    crop = image[y:y+size,x:x+size]
    upper,lower = dynamic_background(crop)
    if cv2.countNonZero(upper[:size//2]) < .025*size*size or cv2.countNonZero(lower[size//2:]) < .025*size*size:
        return None
    return faces.classify(crop,size)


def read_screen(image, faces):
    x0, y0, width, height = tray_rect(image)
    cream = cv2.inRange(image, (174, 243, 231), (207, 255, 255))
    # At small window sizes the wheat stalks touch both edges. Include
    # antialiased rim pixels to connect its two cream halves, but still
    # require the original bright surface before accepting a card.
    rim = cv2.inRange(image, (149, 218, 206), (232, 255, 255))
    left, right = x0 - width * .055, x0 + width * 1.055
    tiles, tray = [], []
    for x, y, w, h, area in components(rim):
        cx, cy = int(x + w//2), int(y + h//2)
        if not (left < cx < right and y0 - 1.38*width < cy < y0 + height):
            continue
        if not (.069*width <= w <= .18*width and .8 < w/h < 1.25 and area > w*h*.20):
            continue
        if cv2.countNonZero(cream[y:y+h, x:x+w]) <= w*h*.20:
            continue
        crop = image[max(0,y-1):y+h+1, max(0,x-1):x+w+1]
        face = faces.classify(crop, int(w))
        item = (face, cx, cy)
        if cy >= y0:
            if not face:
                raise ValueError("暂存槽出现未识别图案，已停在当前牌面。")
            tray.append(item)
        elif face:
            tiles.append(item)
    # Join the colored corners separated by the artwork, then read the
    # artwork itself. A border color alone never identifies a tile.
    upper,lower = dynamic_background(image)
    gap = max(3, 2*round(width*.006)+1)
    blue = cv2.morphologyEx(upper | lower, cv2.MORPH_CLOSE, np.ones((gap,gap),np.uint8))
    for x,y,w,h,area in components(blue):
        cx,cy = int(x+w//2),int(y+h//2)
        if not (left < cx < right and y0-1.38*width < cy < y0 and .069*width <= w <= .18*width and
                .8 < w/h < 1.25 and area > w*h*.2):
            continue
        if any(abs(tx-cx) < w*.25 and abs(ty-cy) < h*.25 for _,tx,ty in tiles):
            continue
        face = dynamic_face_at(image,cx,cy,w*1.15,faces)
        if face:
            tiles.append((face,cx,cy))
    return tiles, [t[0] for t in sorted(tray, key=lambda t:t[1])], (x0,y0,width,height)


def next_tile(tiles, tray):
    held = Counter(tray)
    if len(tray) >= 7 or any(n > 2 for n in held.values()):
        raise ValueError("暂存槽已满或尚未结算，已停止。")
    for name in held:
        first = tray.index(name)
        if tray[first:first + held[name]] != [name] * held[name]:
            raise ValueError("暂存槽内有拆开的同类牌，请先处理当前局面。")
    seen = Counter(t[0] for t in tiles)
    # Prefer clearing a type already in the tray, then a visible triple.
    available = [name for name in seen if seen[name] + held[name] >= 3 and len(tray) + 3 - held[name] <= 7]
    if not available:
        return None
    chosen = max(available, key=lambda name:(held[name], seen[name]))
    return next(tile for tile in tiles if tile[0] == chosen)


def run_tool(command):
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode:
        raise ValueError(result.stderr.strip() or f"{Path(command[0]).name} 执行失败（退出码 {result.returncode}）。")
    return result.stdout.strip()


def at_point(helper, action, info, x, y):
    return run_tool([helper, action, str(info["id"]), str(info["width"]), str(info["height"]), str(x), str(y)])


def capture(info, folder):
    path = str(folder / "current.png")
    run_tool(["screencapture", "-x", "-o", "-l" + str(info["id"]), path])
    image = cv2.imread(path)
    if image is None or abs(image.shape[1]/image.shape[0] - info["width"]/info["height"]) > .01:
        raise ValueError("未能读取完整游戏窗口。")
    return cv2.resize(image, (info["width"], info["height"]), interpolation=cv2.INTER_AREA)

def inspect(helper, folder):
    info = json.loads(run_tool([helper, "window"]))
    tiles, tray, _ = read_screen(capture(info, folder), Faces())
    print("可识别的亮牌", dict(Counter(NAMES.get(t[0], t[0]) for t in tiles)), "槽内", len(tray))
    tile = next_tile(tiles, tray)
    if tile:
        print(at_point(helper, "hit", info, tile[1], tile[2]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inspect", action="store_true", help="仅识别当前游戏窗口")
    args = parser.parse_args()
    try:
        with tempfile.TemporaryDirectory(prefix="sheep-play-") as directory:
            folder = Path(directory)
            helper = str(folder / "game-window")
            run_tool(["swiftc", str(ROOT / "live" / "gameWindow.swift"), "-o", helper])
            inspect(helper, folder)
    except (ValueError, OSError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("已停止。")
