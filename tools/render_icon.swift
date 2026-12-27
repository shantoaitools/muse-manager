#!/usr/bin/env swift
import AppKit
import Foundation

// Renders the Muse Manager app icon set from the supplied logo artwork in
// icons/ (see tools/generate_icons.py): the full logo (with wordmark) at
// >= 256 px, the extracted "M" mark below that where text is illegible.
// Do not redraw the logo here — regenerate the canonical PNGs instead.

let rootDir = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().deletingLastPathComponent()
let iconsDir = rootDir.appendingPathComponent("icons", isDirectory: true)
let iconsetDir = iconsDir.appendingPathComponent("AppIcon.iconset", isDirectory: true)
try? FileManager.default.createDirectory(at: iconsetDir, withIntermediateDirectories: true)

func loadImage(_ name: String) -> NSImage {
  guard let img = NSImage(contentsOf: iconsDir.appendingPathComponent(name)) else {
    fatalError("Missing canonical logo asset icons/\(name) — run tools/generate_icons.py")
  }
  return img
}

let fullLogo = loadImage("muse-manager-logo.png")
let markLogo = loadImage("muse-manager-mark.png")
let glyph = loadImage("muse-manager-glyph.png")

func pngData(pixelSize: Int, draw: (NSRect) -> Void) -> Data {
  let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: pixelSize, pixelsHigh: pixelSize,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  rep.size = NSSize(width: pixelSize, height: pixelSize)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSGraphicsContext.current?.imageInterpolation = .high
  draw(NSRect(x: 0, y: 0, width: pixelSize, height: pixelSize))
  NSGraphicsContext.restoreGraphicsState()
  return rep.representation(using: .png, properties: [:])!
}

func appIcon(pixelSize: Int) -> Data {
  let source = pixelSize >= 256 ? fullLogo : markLogo
  return pngData(pixelSize: pixelSize) { rect in
    source.draw(in: rect, from: .zero, operation: .copy, fraction: 1)
  }
}

func trayIcon(pixelSize: Int) -> Data {
  // Monochrome template silhouette of the M glyph (macOS tints it).
  pngData(pixelSize: pixelSize) { rect in
    let w = rect.width * 0.86
    let h = w * glyph.size.height / glyph.size.width
    let glyphRect = NSRect(x: (rect.width - w) / 2, y: (rect.height - h) / 2, width: w, height: h)
    glyph.draw(in: glyphRect, from: .zero, operation: .copy, fraction: 1)
    NSColor.black.setFill()
    rect.fill(using: .sourceAtop)
  }
}

let iconsetSpecs: [(String, Int)] = [
  ("icon_16x16.png", 16),
  ("icon_16x16@2x.png", 32),
  ("icon_32x32.png", 32),
  ("icon_32x32@2x.png", 64),
  ("icon_128x128.png", 128),
  ("icon_128x128@2x.png", 256),
  ("icon_256x256.png", 256),
  ("icon_256x256@2x.png", 512),
  ("icon_512x512.png", 512),
  ("icon_512x512@2x.png", 1024),
]

var cache: [Int: Data] = [:]
for (name, px) in iconsetSpecs {
  let data = cache[px] ?? appIcon(pixelSize: px)
  cache[px] = data
  try data.write(to: iconsetDir.appendingPathComponent(name))
}
for px in [16, 32, 48, 128, 256, 512] {
  let data = cache[px] ?? appIcon(pixelSize: px)
  cache[px] = data
  try data.write(to: iconsDir.appendingPathComponent("icon\(px).png"))
}
try trayIcon(pixelSize: 18).write(to: iconsDir.appendingPathComponent("trayTemplate.png"))
try trayIcon(pixelSize: 36).write(to: iconsDir.appendingPathComponent("trayTemplate@2x.png"))
print("Rendered Muse Manager icons from supplied logo into \(iconsDir.path)")
