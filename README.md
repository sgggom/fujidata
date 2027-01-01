# FUJIFILM X-T5 · V3 固件胶片模拟调色台

基于 **FUJIFILM X-T5 (FW 4.32)** 纯固件 V3 色彩管线打造的浏览器端胶片模拟与机内全参数调色工作台（22 组实拍对照平均 RGB MAE 0.296–0.363 / 255，零经验残差拟合）。

- **在线使用（GitHub Pages）**：https://sgggom.github.io/fujidata/
- 纯前端本地计算，照片不会上传到任何服务器。

## 支持 4 种照片导入模式

1. **RAF 原始文件（`.RAF`）**
   - **未压缩 14-bit RAF**：纯浏览器原生解析 X-Trans 6×6 / Bayer 2×2 CFA、黑电平、机内白平衡（`0xf00e`）、镜头畸变（`0xf00b`）与暗角（`0xf010`），以 Float32 线性传感器空间直入 V3 ISP，保留真实 14-bit 高光余量。
   - **无损压缩 RAF**：纯网页模式下自动提取内嵌高分辨率富士原片与 EXIF MakerNotes 进行 V3 精确反推；在 macOS 本地运行 `node server.cjs` 时可自动调用 CoreImage `CIRAWFilter` 解码线性 RAW。
2. **富士 JPG（自带 EXIF / MakerNotes）**
   - 自动识别全部 20 种胶片模拟、高光/阴影半档、色彩、DR100/200/400、D 范围优先级、Color Chrome、FX Blue、白平衡与偏移、黑白 WC/MG 及 sRGB/Adobe RGB，并支持 11 种彩色模拟通用反推。
3. **富士 JPG（无 EXIF 信息）**
   - 手动指定原片拍摄时的机内设置，V3 引擎精确反推回传感器线性空间后再套用目标配方。
4. **其他品牌 JPG / PNG / WebP**
   - 提供标准中性 sRGB（归零忠实原图）、自适应灰片反推（适合高反差手机直出）与线性直入三种策略。

## 支持的机内参数

- **20/20 完整胶片模拟**：PROVIA、Velvia、ASTIA、CLASSIC CHROME、REALA ACE、PRO Neg. Hi/Std、CLASSIC Neg.、NOSTALGIC Neg.、ETERNA、ETERNA BLEACH BYPASS、ACROS (+Ye/+R/+G)、MONOCHROME (+Ye/+R/+G)、SEPIA，以及黑白调色 `WC / MG (-18..+18)` 二维板。
- **动态范围 & 影调**：`DR100 / DR200 / DR400`、`D 范围优先级 (DRP100 / 弱 / 强，自动锁定高光/阴影)`、`高光 (-2..+4)`、`阴影 (-2..+4)`、`推拉曝光 (-1.0..+3.0 EV)`、实时固件色调曲线（`gains40 × curves31`）。
- **白平衡 & 色彩**：色温 `2500K–10000K`、19×19 WB 二维偏移板、`色彩 (-4..+4)`、`Color Chrome`、`Color Chrome FX Blue`（`0x57ac68`）、`0x575070` 选择性色调、`sRGB / Adobe RGB`（`0x56e8e0`）。
- **质感 & 画幅**：`清晰度 (-5..+5)`、`锐度 (-4..+4)`、`高 ISO 降噪 (-4..+4)`、`银盐颗粒 (强弱 × 大小)`、`平滑皮肤`、`LMO`、`原图 / 3:2 / 4:3 / 16:9 / 1:1 / 65:24 (XPan)`、`数字增距 1.0× / 1.4× / 2.0×`。
- **导出 & 配方**：支持原始全分辨率 / 2048px / 预览分辨率 JPEG/PNG 导出、配方文本复制与 JSON 导入导出。

## 本地运行（可选）

直接用任意静态 HTTP 服务打开仓库根目录即可，或使用自带零依赖 Node 服务（在 macOS 上会自动编译 `native/raf-decode.swift` 以支持压缩 RAF 线性解码）：

```bash
node server.cjs --open
```
