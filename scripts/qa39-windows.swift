import Foundation
import CoreGraphics

let pid = Int(CommandLine.arguments[1])!
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
for window in windows {
    guard window[kCGWindowOwnerPID as String] as? Int == pid,
          let frame = window[kCGWindowBounds as String] as? [String: Any],
          let w = frame["Width"] as? Int, let h = frame["Height"] as? Int else { continue }
    print("\(w)x\(h)")
}
