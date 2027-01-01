import Foundation
import CoreImage

// macOS CoreImage CIRAWFilter fallback decoder for Lossless Compressed .RAF
// and other RAW formats when direct uncompressed 14-bit CFA decoding is unavailable.
// Usage: raf-decode <input.RAF> <output.bin> [maxDim=1280]
// Output binary format: int32 width, int32 height, float32[width*height*3] in V3 sensor linear space.

let args = CommandLine.arguments
guard args.count >= 3 else {
    fputs("Usage: raf-decode <input.RAF> <output.bin> [maxDim]\n", stderr)
    exit(1)
}

let inPath = args[1]
let outPath = args[2]
let maxDim = args.count >= 4 ? (Double(args[3]) ?? 1280.0) : 1280.0

let url = URL(fileURLWithPath: inPath)
guard let raw = CIRAWFilter(imageURL: url) else {
    fputs("CIRAWFilter failed to open \(inPath)\n", stderr)
    exit(2)
}

raw.boostAmount = 0.0
raw.boostShadowAmount = 0.0
raw.isGamutMappingEnabled = false
raw.localToneMapAmount = 0.0
raw.colorNoiseReductionAmount = 0.0
raw.luminanceNoiseReductionAmount = 0.0
raw.sharpnessAmount = 0.0
raw.exposure = 0.0
raw.isLensCorrectionEnabled = true

let nat = raw.nativeSize
if maxDim > 0 && max(nat.width, nat.height) > maxDim {
    raw.scaleFactor = Float(maxDim / max(nat.width, nat.height))
} else {
    raw.scaleFactor = 1.0
}

guard let ciImg = raw.outputImage else {
    fputs("CIRAWFilter produced no outputImage\n", stderr)
    exit(3)
}

let extent = ciImg.extent
let w = Int(extent.width.rounded())
let h = Int(extent.height.rounded())
let cs = CGColorSpace(name: CGColorSpace.linearSRGB)!
let ctx = CIContext(options: [.workingColorSpace: cs, .outputColorSpace: cs])
var pixels = [Float](repeating: 0, count: w * h * 4)
ctx.render(
    ciImg,
    toBitmap: &pixels,
    rowBytes: w * 4 * MemoryLayout<Float>.size,
    bounds: extent,
    format: .RGBAf,
    colorSpace: cs
)

// Convert linear sRGB -> V3 sensor linear space using empirically verified 3-scene X-T5 CIRAWFilter matrix
// (measured on DSCF0287/0292/0298 against X-T5 V3 pure-firmware sensor space)
let m00: Float = 0.71816, m01: Float = 0.40051, m02: Float = 0.16792
let m10: Float = 0.09251, m11: Float = 0.90040, m12: Float = 0.31074
let m20: Float = 0.01199, m21: Float = 0.36250, m22: Float = 0.91677

var rgb = [Float](repeating: 0, count: w * h * 3)
for i in 0..<(w * h) {
    let r = pixels[i * 4]
    let g = pixels[i * 4 + 1]
    let b = pixels[i * 4 + 2]
    rgb[i * 3]     = max(0.0, m00 * r + m01 * g + m02 * b)
    rgb[i * 3 + 1] = max(0.0, m10 * r + m11 * g + m12 * b)
    rgb[i * 3 + 2] = max(0.0, m20 * r + m21 * g + m22 * b)
}

var out = Data(capacity: 8 + rgb.count * 4)
var wi = Int32(w)
var hi = Int32(h)
out.append(Data(bytes: &wi, count: 4))
out.append(Data(bytes: &hi, count: 4))
rgb.withUnsafeBytes { ptr in
    out.append(contentsOf: ptr)
}

try out.write(to: URL(fileURLWithPath: outPath))
let metaJson = "{\"width\":\(w),\"height\":\(h),\"nativeWidth\":\(Int(nat.width)),\"nativeHeight\":\(Int(nat.height)),\"neutralTemperature\":\(raw.neutralTemperature),\"neutralTint\":\(raw.neutralTint)}"
print(metaJson)
