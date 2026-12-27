#!/usr/bin/env swift
import AppKit
import Foundation

// Renders PWA / docs favicon icons from the supplied logo artwork in icons/
// (see tools/generate_icons.py): full logo at 512 px, the extracted "M" mark
// at smaller sizes, inset on opaque white so maskable/iOS cropping is safe.
// Do not redraw the logo here — regenerate the canonical PNGs instead.

let rootDir = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().deletingLastPathComponent()
let iconsDir = rootDir.appendingPathComponent("icons", isDirectory: true)
let mobilePubDir = rootDir.appendingPathComponent("src/mobile/public", isDirectory: true)
let docsDir = rootDir.appendingPathComponent("docs", isDirectory: true)
let docsMobileDir = docsDir.appendingPathComponent("mobile", isDirectory: true)
for dir in [mobilePubDir, docsMobileDir] {
  try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
}

func loadImage(_ name: String) -> NSImage {
  guard let img = NSImage(contentsOf: iconsDir.appendingPathComponent(name)) else {
    fatalError("Missing canonical logo asset icons/\(name) — run tools/generate_icons.py")
  }
  return img
}

let fullLogo = loadImage("muse-manager-logo.png")
let markLogo = loadImage("muse-manager-mark.png")

func render(pixelSize: Int, source: NSImage, scale: CGFloat, opaqueWhite: Bool) -> Data {
  let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: pixelSize, pixelsHigh: pixelSize,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  rep.size = NSSize(width: pixelSize, height: pixelSize)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSGraphicsContext.current?.imageInterpolation = .high
  let s = CGFloat(pixelSize)
  if opaqueWhite {
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: s, height: s).fill()
  }
  let inner = s * scale
  let inset = (s - inner) / 2
  source.draw(
    in: NSRect(x: inset, y: inset, width: inner, height: inner),
    from: .zero, operation: .sourceOver, fraction: 1)
  NSGraphicsContext.restoreGraphicsState()
  return rep.representation(using: .png, properties: [:])!
}

// (file, pixels, source, artwork scale, opaque white background)
let outputs: [(URL, Int, NSImage, CGFloat, Bool)] = [
  (mobilePubDir.appendingPathComponent("apple-touch-icon.png"), 180, markLogo, 0.92, true),
  (mobilePubDir.appendingPathComponent("icon-192.png"), 192, markLogo, 0.92, true),
  (mobilePubDir.appendingPathComponent("icon-512.png"), 512, fullLogo, 0.90, true),
  (docsMobileDir.appendingPathComponent("apple-touch-icon.png"), 180, markLogo, 0.92, true),
  (docsMobileDir.appendingPathComponent("icon-192.png"), 192, markLogo, 0.92, true),
  (docsMobileDir.appendingPathComponent("icon-512.png"), 512, fullLogo, 0.90, true),
  (docsDir.appendingPathComponent("apple-touch-icon.png"), 180, markLogo, 0.92, true),
  (docsDir.appendingPathComponent("favicon.png"), 64, markLogo, 1.0, false),
]

for (url, px, source, scale, opaque) in outputs {
  let data = render(pixelSize: px, source: source, scale: scale, opaqueWhite: opaque)
  try data.write(to: url, options: .atomic)
  print("Rendered \(url.path) (\(px)x\(px))")
}
