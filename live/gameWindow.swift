import AppKit
import CoreGraphics
import Vision

func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(1)
}

// Positions use window-local points in the screenshot, measured from the top.
let args = Array(CommandLine.arguments.dropFirst())
if args.count == 2 && ["digits", "digits-accurate"].contains(args[0]) {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = args[0] == "digits" ? .fast : .accurate
    request.recognitionLanguages = ["en-US"]
    request.usesLanguageCorrection = false
    request.minimumTextHeight = 0.003
    try VNImageRequestHandler(url: URL(fileURLWithPath: args[1])).perform([request])
    var digits = [[Double]]()
    for item in request.results ?? [] {
        guard let candidate = item.topCandidates(1).first else { continue }
        let text = candidate.string
        for i in text.indices {
            guard let n = text[i].wholeNumberValue, (1...9).contains(n),
                  let box = try? candidate.boundingBox(for: i..<text.index(after: i)) else { continue }
            let b = box.boundingBox
            digits.append([Double(n), b.midX, 1-b.midY, b.width, b.height])
        }
    }
    let data = try JSONSerialization.data(withJSONObject: digits)
    print(String(decoding: data, as: UTF8.self))
    exit(0)
}
if args.count == 2 && ["revive-label", "win-label"].contains(args[0]) {
    let request = VNRecognizeTextRequest()
    request.recognitionLanguages = ["zh-Hans"]
    request.recognitionLevel = .accurate
    request.customWords = ["免费复活", "立即复活", "放弃复活", "恭喜通关", "通关成功", "挑战成功", "成功加入羊群"]
    try VNImageRequestHandler(url: URL(fileURLWithPath: args[1])).perform([request])
    let labels = (request.results ?? []).compactMap { item -> (String, CGRect)? in
        guard let candidate = item.topCandidates(1).first, candidate.confidence >= 0.5 else { return nil }
        let label = candidate.string.replacingOccurrences(of: " ", with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: "!！。"))
        return (label, item.boundingBox)
    }
    let paid = labels.contains { text, _ in ["金币", "购买", "支付", "充值"].contains(where: text.contains) }
    let words = args[0] == "win-label" ? ["恭喜通关", "通关成功", "挑战成功", "成功加入羊群"] :
        (paid ? [] : ["复活", "免费复活", "立即复活"])
    let boxes = labels.filter { words.contains($0.0) }.map { _, b in [b.minX, 1-b.maxY, b.width, b.height] }
    let data = try JSONSerialization.data(withJSONObject: boxes)
    print(String(decoding: data, as: UTF8.self))
    exit(0)
}
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
let games = windows.filter { w in
    guard w[kCGWindowLayer as String] as? Int == 0,
          let name = w[kCGWindowName as String] as? String,
          ["羊了个羊：星球", "羊了个羊:星球", "羊了个羊"].contains(name),
          let pid = w[kCGWindowOwnerPID as String] as? Int32,
          let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier else { return false }
    return ["com.tencent.xinWeChat", "com.tencent.flue.WeApp"].contains(bundle)
}
guard games.count == 1, let game = games.first,
      let id = game[kCGWindowNumber as String] as? Int,
      let pid = game[kCGWindowOwnerPID as String] as? Int32,
      let raw = game[kCGWindowBounds as String] as? NSDictionary,
      let frame = CGRect(dictionaryRepresentation: raw as CFDictionary)
else { fail("请打开一个可见的「羊了个羊」游戏窗口。") }

let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
if args == ["focus", String(id)] {
    guard let app = NSRunningApplication(processIdentifier: pid),
          foreground || app.activate(options: []) else { fail("无法切到小游戏，请把游戏窗口切到前台再继续。") }
    exit(0)
}
if args == ["window"] {
    let info: [String: Any] = ["id": id, "width": Int(frame.width), "height": Int(frame.height), "foreground": foreground]
    let json = try JSONSerialization.data(withJSONObject: info)
    print(String(decoding: json, as: UTF8.self))
    exit(0)
}

let drag = args.first == "drag"
guard (drag && args.count == 8) || (args.count == 6 && ["hit", "click"].contains(args[0])), Int(args[1]) == id,
      Int(args[2]) == Int(frame.width), Int(args[3]) == Int(frame.height),
      let x = Double(args[4]), let y = Double(args[5]),
      x >= 0, y >= 0, x < frame.width, y < frame.height else { fail("游戏窗口已变化，已停止点击。") }
let point = CGPoint(x: frame.minX + x, y: frame.minY + y)

// A command-line process needs AppKit initialized for windowNumber(at:) to
// work. AppKit takes bottom-left screen coordinates; Quartz takes top-left.
_ = NSApplication.shared
func obstruction(at p: CGPoint) -> String? {
    let appKitPoint = NSPoint(x: p.x, y: CGDisplayBounds(CGMainDisplayID()).maxY - p.y)
    let receiver = NSWindow.windowNumber(at: appKitPoint, belowWindowWithWindowNumber: 0)
    let location = "目标点 (\(Int(p.x-frame.minX)), \(Int(p.y-frame.minY)))"
    if receiver == id { return nil }
    if receiver <= 0 { return "\(location) 未命中可接收鼠标的窗口，请确认游戏窗口可见。" }
    let other = windows.first { ($0[kCGWindowNumber as String] as? Int) == receiver }
    let owner = other?[kCGWindowOwnerName as String] as? String ?? "未知应用"
    return "\(location) 命中「\(owner)」的窗口 \(receiver)，请移开遮挡或切回小游戏。"
}
if args[0] == "hit" {
    print(obstruction(at: point) ?? "目标点 (\(Int(x)), \(Int(y))) 命中小游戏窗口 \(id)。")
    exit(0)
}
guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { fail("游戏不在前台，已停止点击。") }
if let reason = obstruction(at: point) { fail(reason) }
guard CGPreflightPostEventAccess() else { fail("macOS 未授权发送鼠标事件，请检查当前终端的辅助功能权限。") }
var end = point
var moves = [CGEvent]()
if drag {
    guard let x2 = Double(args[6]), let y2 = Double(args[7]),
          x2 >= 0, y2 >= 0, x2 < frame.width, y2 < frame.height else { fail("框选终点超出游戏窗口。") }
    end = CGPoint(x: frame.minX + x2, y: frame.minY + y2)
    let segments = max(4, Int(ceil(hypot(x2-x, y2-y)/12)))
    for i in 1...segments {
        let t = Double(i)/Double(segments)
        let p = CGPoint(x: point.x+(end.x-point.x)*t, y: point.y+(end.y-point.y)*t)
        if let reason = obstruction(at: p) { fail(reason) }
        guard let move = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: p, mouseButton: .left)
        else { fail("无法创建拖选事件。") }
        moves.append(move)
    }
}
guard let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left),
      let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left)
else { fail("无法创建鼠标事件。") }
let previous = CGEvent(source: nil)?.location
CGWarpMouseCursorPosition(point)
down.post(tap: .cghidEventTap)
Thread.sleep(forTimeInterval: drag ? 0.025 : 0.06)
for move in moves {
    move.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.08/Double(moves.count))
}
up.post(tap: .cghidEventTap)
if let previous = previous, let current = CGEvent(source: nil)?.location,
   hypot(current.x - end.x, current.y - end.y) < 2 {
    CGWarpMouseCursorPosition(previous)
}
