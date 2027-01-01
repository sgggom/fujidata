/* FUJIFILM X-T5 (FW 4.32) Universal V3 Pure-Firmware ISP Engine
 * Runs identically in Node.js (CommonJS) and Browser (window.XT5ISP).
 *
 * Four Input Pipelines -> Unified Linear X-T5 Sensor Space (Float32 RGB):
 *   1. 'raf'          : Direct 14-bit X-Trans/Bayer linear sensor (with real highlight headroom > 1.0)
 *   2. 'fuji_exif'    : Fujifilm JPEG with MakerNotes -> exact V3 inverse of detected source recipe
 *   3. 'fuji_manual'  : Fujifilm JPEG without EXIF -> exact V3 inverse of user-selected source recipe
 *   4. 'other_jpg'    : Non-Fujifilm JPEG/PNG -> neutral sRGB anchor / adaptive flat / direct linear
 *
 * Forward Pipeline (Hardware Order, Pure Firmware 4.32):
 *   sensorFloat32 -> Push/Pull EV & WB Kelvin/Shift
 *   -> 0x573520 scalar luminance-weighted gains40 ([6,14,12]/32) / DR-Priority 0x572e64
 *   -> 0x57b558 linear 3x3 matrix (all 20 modes incl. B&W R/Ye/G optical filters)
 *   -> 0x57c288 31-pt cubic Bezier channel curves
 *   -> YCbCr -> 0x5748e0 2x2 chroma matrix + 0x5746d0 WC/MG bias * 0x574c30 addSeg(Y)
 *   -> 0x575070 Zone 0 selective toning
 *   -> 17^3 3D LUT (0x57a20c / 0x579b70)
 *   -> 0x57ac68 6-slot Color Chrome Effect & FX Blue
 *   -> 0x56e8e0 Output Color Space (sRGB vs Adobe RGB bypass)
 *   -> Spatial/Texture/Optics (High ISO NR, Smooth Skin, Clarity, Sharpness, LMO, Grain)
 *   -> Aspect Crop & Digital Tele-Converter
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.XT5ISP = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const WEIGHTS = [1, 1, 2, 4, 8, 16, 32, 64, 128, 128, 128, 256, 256];
  const MONO_MODES = new Set([
    'acros', 'acros_r', 'acros_y', 'acros_g',
    'bw', 'bw_r', 'bw_y', 'bw_g', 'sepia',
  ]);
  const MONO_TONE_MODES = new Set([
    'acros', 'acros_r', 'acros_y', 'acros_g',
    'bw', 'bw_r', 'bw_y', 'bw_g',
  ]);
  const COLOR_MODES = [
    'provia', 'velvia', 'astia', 'classic_chrome', 'reala_ace',
    'pro_neg_hi', 'pro_neg_std', 'classic_neg', 'nostalgic_neg',
    'eterna', 'bleach_bypass',
  ];

  const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const clampBias = v => (v < -512 ? -512 : v > 511 ? 511 : v);

  function inv3x3(m) {
    const [a, b, c] = m[0], [d, e, f] = m[1], [g, h, i] = m[2];
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const D = -(b * i - c * h), E = a * i - c * g, F = -(a * h - b * g);
    const G = b * f - c * e, H = -(a * f - c * d), I = a * e - b * d;
    const det = a * A + b * B + c * C;
    return [
      [A / det, D / det, G / det],
      [B / det, E / det, H / det],
      [C / det, F / det, I / det],
    ];
  }

  function inv2x2(m) {
    const det = m[0][0] * m[1][1] - m[0][1] * m[1][0];
    return [
      [m[1][1] / det, -m[0][1] / det],
      [-m[1][0] / det, m[0][0] / det],
    ];
  }

  function makeBezier(values, intervals, scale) {
    const total = intervals.reduce((s, x) => s + x, 0);
    const widths = intervals.map(x => x / total);
    const right = [];
    let end = 0;
    for (const w of widths) right.push((end += w));
    return input => {
      let i = 0;
      const x = clamp01(input);
      while (i < widths.length - 1 && x > right[i]) i++;
      const u = clamp01(1 + (x - right[i]) / widths[i]);
      const v = 1 - u;
      const k = 3 * i;
      return (
        v * v * v * values[k] +
        3 * u * v * v * values[k + 1] +
        3 * u * u * v * values[k + 2] +
        u * u * u * values[k + 3]
      ) / scale;
    };
  }

  function makeLut1D(fn, N) {
    N = N || 4096;
    const lut = new Float32Array(N);
    const inv = 1 / (N - 1);
    for (let i = 0; i < N; i++) lut[i] = fn(i * inv);
    return lut;
  }

  function makeInvLut1D(fn, N) {
    N = N || 4096;
    const lut = new Float32Array(N);
    const maxI = N - 1;
    const y0 = fn(0), y1 = fn(1);
    lut[0] = 0;
    for (let i = 1; i < maxI; i++) {
      const tgt = i / maxI;
      if (tgt <= y0) { lut[i] = 0; continue; }
      if (tgt >= y1) { lut[i] = 1; continue; }
      let a = 0, b = 1;
      for (let k = 0; k < 22; k++) {
        const m = (a + b) * 0.5;
        if (fn(m) < tgt) a = m; else b = m;
      }
      lut[i] = (a + b) * 0.5;
    }
    lut[maxI] = 1;
    return lut;
  }

  function sampleLut(lut, x) {
    const maxI = lut.length - 1;
    const u = x <= 0 ? 0 : x >= 1 ? maxI : x * maxI;
    const i = u | 0;
    const f = u - i;
    return i >= maxI ? lut[maxI] : lut[i] + (lut[i + 1] - lut[i]) * f;
  }

  const srgbToLin = v => {
    const x = clamp01(v);
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  const linToSrgb = v => {
    const x = clamp01(v);
    return x <= 0.0031308 ? x * 12.92 : 1.055 * (x ** (1 / 2.4)) - 0.055;
  };

  // Kelvin reference (Tanner Helland)
  function kelvinRgb(K) {
    const t = clamp(K, 1000, 40000) / 100;
    let r, g, b;
    if (t <= 66) {
      r = 255;
      g = clamp(99.4708025861 * Math.log(t) - 161.1195681661, 0, 255);
      b = t <= 19 ? 0 : clamp(138.5177312231 * Math.log(t - 10) - 305.0447927307, 0, 255);
    } else {
      r = clamp(329.698727446 * ((t - 60) ** -0.1332047592), 0, 255);
      g = clamp(288.1221695283 * ((t - 60) ** -0.0755148492), 0, 255);
      b = 255;
    }
    return [Math.max(1, r), Math.max(1, g), Math.max(1, b)];
  }
  const REF_5500 = kelvinRgb(5500);

  function wbKelvinMultipliers(K, refK) {
    const base = refK ? kelvinRgb(clamp(refK, 2500, 10000)) : REF_5500;
    const k = clamp(K, 2500, 10000);
    if (Math.abs(k - (refK || 5500)) < 1) return [1, 1, 1];
    const c = kelvinRgb(k);
    const rawR = base[0] / c[0];
    const rawG = base[1] / c[1];
    const rawB = base[2] / c[2];
    return [rawR / rawG, 1.0, rawB / rawG];
  }

  function wbShiftMultipliers(shiftR, shiftB) {
    const sr = clamp(shiftR || 0, -9, 9);
    const sb = clamp(shiftB || 0, -9, 9);
    if (sr === 0 && sb === 0) return [1, 1, 1];
    const mR = 2 ** (sr * 0.032 - sb * 0.010);
    const mG = 2 ** (-sr * 0.008 - sb * 0.006);
    const mB = 2 ** (sb * 0.034 - sr * 0.012);
    const luma = 0.299 * mR + 0.587 * mG + 0.114 * mB;
    return [mR / luma, mG / luma, mB / luma];
  }

  function createEngine(db, ext, drp) {
    if (!db || !ext || !drp) throw new Error('XT5ISP.createEngine requires db, ext, and drp firmware data');

    const as3 = m => m.map(row => row.map(x => x / db.matrixScale));
    const toY = as3(db.rgbToYcc);
    const toRGB = as3(db.yccToRgb);

    // 3D LUTs: support either full db.tables (nodes) or compact base64 lutB64
    const tables = [null];
    if (db.tables && db.tables.length >= 4) {
      for (let i = 1; i < db.tables.length; i++) {
        const nodes = db.tables[i].nodes;
        const arr = new Uint16Array(nodes.length * 3);
        for (let k = 0; k < nodes.length; k++) {
          arr[k * 3] = nodes[k][0];
          arr[k * 3 + 1] = nodes[k][1];
          arr[k * 3 + 2] = nodes[k][2];
        }
        tables[i] = arr;
      }
    } else if (db.lutB64) {
      const decodeB64 = b64 => {
        if (typeof Buffer !== 'undefined') {
          const b = Buffer.from(b64, 'base64');
          return new Uint16Array(b.buffer, b.byteOffset, b.byteLength / 2);
        }
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Uint16Array(bytes.buffer);
      };
      for (const k of Object.keys(db.lutB64)) {
        tables[Number(k)] = decodeB64(db.lutB64[k]);
      }
    }

    // 0x573520 scalar luminance weights for gains40 ([6, 14, 12] / 32)
    const gwInfo = ext.gainLumaWeights573520 || { weights: [6, 14, 12], scale: 32 };
    const W_GAIN = gwInfo.weights.map(w => w / gwInfo.scale);

    // 0x56e8e0 Output Color Space Stage (Adobe RGB <-> sRGB)
    const cs56 = ext.outputColorSpace56e8e0.srgb;
    const c12Fn = makeBezier(cs56.deGammaCurve.values, cs56.deGammaCurve.exponents.map(e => 2 ** e), cs56.deGammaCurve.scale || 16383);
    const c13Fn = makeBezier(cs56.reGammaCurve.values, cs56.reGammaCurve.exponents.map(e => 2 ** e), cs56.reGammaCurve.scale || 16383);
    const lutC12 = makeLut1D(c12Fn, 4096);
    const lutC13 = makeLut1D(c13Fn, 4096);
    const invC12 = makeInvLut1D(c12Fn, 4096);
    const invC13 = makeInvLut1D(c13Fn, 4096);
    const M_A2S = cs56.matrix3x3.map(row => row.map(v => v / cs56.scale));
    const M_S2A = inv3x3(M_A2S);

    // Cache 1D curve LUTs & inverse curve LUTs per curve ID
    const curveLutCache = new Map();
    const invCurveLutCache = new Map();
    function getCurveLut(cid) {
      const k = String(cid);
      if (curveLutCache.has(k)) return curveLutCache.get(k);
      const g = db.curves31[k];
      const fn = makeBezier(g.values, g.exponents.map(n => 2 ** n), 16383);
      const lut = makeLut1D(fn, 4096);
      curveLutCache.set(k, { fn, lut });
      return { fn, lut };
    }
    function getInvCurveLut(cid) {
      const k = String(cid);
      if (invCurveLutCache.has(k)) return invCurveLutCache.get(k);
      const { fn } = getCurveLut(k);
      const inv = makeInvLut1D(fn, 4096);
      invCurveLutCache.set(k, inv);
      return inv;
    }

    function evalAddSeg(y01, seg) {
      if (!seg || !seg.enabled) return 1.0;
      const y255 = clamp01(y01) * 255.0;
      let s = 0;
      while (s < seg.breaks.length && y255 >= seg.breaks[s]) s++;
      const [slope, intercept] = seg.pairs[s];
      const val = (slope * y255 / 256.0 + intercept) / 256.0;
      return val < 0 ? 0 : val > 2 ? 2 : val;
    }

    const addSegLutCache = new Map();
    function getAddSegLut(mode) {
      if (addSegLutCache.has(mode)) return addSegLutCache.get(mode);
      const seg = ext.additionalSegment[mode];
      const lut = makeLut1D(y => evalAddSeg(y, seg), 4096);
      addSegLutCache.set(mode, lut);
      return lut;
    }

    function getGain40(mode, dr, sh, hi, drPriority) {
      if (drPriority && drPriority !== 'off' && drp.tiers[drPriority]) {
        return drp.tiers[drPriority].profiles[mode].gain40;
      }
      const drKey = `DR${dr || 100}`;
      const drInfo = ext.drBranches[drKey].profiles[mode];
      const shSnap = clamp(Math.round((sh || 0) * 2) / 2, -2, 4);
      const hiSnap = clamp(Math.round((hi || 0) * 2) / 2, -2, 4);
      const A = drInfo.blend[4 + shSnap * 2];
      const B = drInfo.blend[4 + hiSnap * 2];
      return Array.from({ length: 40 }, (_, i) => {
        const [j, k, w] = i < drInfo.gainSplit ? A : B;
        const low = ext.gains40All[String(j)][i];
        const high = ext.gains40All[String(k)][i];
        return low + Math.trunc(((high - low) * w + 64) / 128);
      });
    }

    function readCube(id, r, g, b) {
      if (!id || !tables[id]) return [r, g, b];
      const d = tables[id];
      const ru = clamp01(r) * 4095, ri = Math.min(15, ru >> 8), rx = (ru - 256 * ri) / (ri === 15 ? 255 : 256);
      const gu = clamp01(g) * 4095, gi = Math.min(15, gu >> 8), gx = (gu - 256 * gi) / (gi === 15 ? 255 : 256);
      const bu = clamp01(b) * 4095, bi = Math.min(15, bu >> 8), bx = (bu - 256 * bi) / (bi === 15 ? 255 : 256);
      const idx = 3 * (ri + 17 * gi + 289 * bi);
      const out = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        const o = idx + c;
        const v0 = (d[o] * (1 - rx) + d[o + 3] * rx) * (1 - gx) + (d[o + 51] * (1 - rx) + d[o + 54] * rx) * gx;
        const v1 = (d[o + 867] * (1 - rx) + d[o + 870] * rx) * (1 - gx) + (d[o + 918] * (1 - rx) + d[o + 921] * rx) * gx;
        out[c] = (v0 * (1 - bx) + v1 * bx) / 4095;
      }
      return out;
    }

    function invertCubeFixedPoint(id, rOut, gOut, bOut, iters) {
      if (!id || !tables[id]) return [rOut, gOut, bOut];
      let x0 = rOut, x1 = gOut, x2 = bOut;
      const n = iters || 6;
      for (let k = 0; k < n; k++) {
        const [f0, f1, f2] = readCube(id, x0, x1, x2);
        const e0 = rOut - f0, e1 = gOut - f1, e2 = bOut - f2;
        x0 = clamp01(x0 + e0);
        x1 = clamp01(x1 + e1);
        x2 = clamp01(x2 + e2);
        if (Math.abs(e0) + Math.abs(e1) + Math.abs(e2) < 1e-4) break;
      }
      return [x0, x1, x2];
    }

    function resolveCcTable(mode, colorChrome, colorChromeBlue, applyDefaultRealaCC) {
      const tblKey = (mode === 'reala_ace' && applyDefaultRealaCC !== false) ? 'reala_ace' : 'provia';
      const ccIdx = colorChrome === 'strong' ? 2 : colorChrome === 'weak' ? 1 : 0;
      const fxbIdx = colorChromeBlue === 'strong' ? 2 : colorChromeBlue === 'weak' ? 1 : 0;
      const tab = ext.colorChrome && ext.colorChrome.tables && ext.colorChrome.tables[tblKey] &&
        ext.colorChrome.tables[tblKey][`cc${ccIdx}_fxb${fxbIdx}`];
      if (!tab || !tab.slots) return null;
      const active = tab.slots.some(sl => sl.interceptsU16[0] > 0 || sl.interceptsU16[1] > 0);
      if (!active) return null;
      const a = tab.hueAngles6;
      const spans = [0, 1, 2, 3, 4, 5].map(i => {
        const sp = (a[(i + 1) % 6] - a[i] + 360) % 360;
        return sp > 0 ? sp : 60;
      });
      const isFxb = tab.slots.map(sl => sl.breaksU8[1] >= 200);
      return { hue12: tab.hue12, angles6: a, spans, slots: tab.slots, isFxb };
    }

    function evalCcSlot(mn255, slot) {
      const b = slot.breaksU8;
      const k = mn255 < b[0] ? 0 : mn255 < b[1] ? 1 : mn255 < b[2] ? 2 : 3;
      const v = slot.slopesI16[k] * mn255 / 256 + slot.interceptsU16[k];
      return v > 0 ? v / 256 : 0;
    }

    function applyColorChromePixel(r, g, b, ccTbl) {
      if (!ccTbl) return [r, g, b];
      const cy = toY[0][0] * r + toY[0][1] * g + toY[0][2] * b;
      const ccb = toY[1][0] * r + toY[1][1] * g + toY[1][2] * b;
      const ccr = toY[2][0] * r + toY[2][1] * g + toY[2][2] * b;
      const C = Math.hypot(ccb, ccr);
      if (C <= 1e-6) return [r, g, b];
      const mn255 = Math.min(r, g, b) * 255;
      let ang = Math.atan2(ccb, ccr) * (180 / Math.PI);
      if (ang < 0) ang += 360;
      const a = ccTbl.angles6;
      let s0 = 5, d = ang - a[5];
      if (d < 0) d += 360;
      if (d >= ccTbl.spans[5]) {
        for (let k = 0; k < 5; k++) {
          if (ang >= a[k] && ang < a[k + 1]) { s0 = k; d = ang - a[k]; break; }
        }
      }
      const s1 = (s0 + 1) % 6, t = d / ccTbl.spans[s0];
      const v0 = evalCcSlot(mn255, ccTbl.slots[s0]);
      const v1 = evalCcSlot(mn255, ccTbl.slots[s1]);
      if (v0 <= 0 && v1 <= 0) return [r, g, b];
      const projFxb = (ccTbl.isFxb[s0] || ccTbl.isFxb[s1])
        ? Math.max(0, (ccTbl.hue12[4] * ccb + ccTbl.hue12[5] * ccr) / 1024) : 0;
      const cScale = 0.4375 * C;
      const dY = -((1 - t) * v0 * (ccTbl.isFxb[s0] ? projFxb : cScale) + t * v1 * (ccTbl.isFxb[s1] ? projFxb : cScale));
      if (dY >= 0) return [r, g, b];
      const ny = cy + dY;
      return [
        clamp01(toRGB[0][0] * ny + toRGB[0][1] * ccb + toRGB[0][2] * ccr),
        clamp01(toRGB[1][0] * ny + toRGB[1][1] * ccb + toRGB[1][2] * ccr),
        clamp01(toRGB[2][0] * ny + toRGB[2][1] * ccb + toRGB[2][2] * ccr),
      ];
    }

    function invertColorChromePixel(rOut, gOut, bOut, ccTbl) {
      if (!ccTbl) return [rOut, gOut, bOut];
      let x0 = rOut, x1 = gOut, x2 = bOut;
      for (let k = 0; k < 5; k++) {
        const [f0, f1, f2] = applyColorChromePixel(x0, x1, x2, ccTbl);
        const e0 = rOut - f0, e1 = gOut - f1, e2 = bOut - f2;
        x0 = clamp01(x0 + e0);
        x1 = clamp01(x1 + e1);
        x2 = clamp01(x2 + e2);
        if (Math.abs(e0) + Math.abs(e1) + Math.abs(e2) < 1e-4) break;
      }
      return [x0, x1, x2];
    }

    function applySelectiveToningYcc(Y, Cb, Cr, z0) {
      if (!z0) return [Y, Cb, Cr];
      const Y255 = clamp01(Y) * 255;
      const yb = z0.yBreaks;
      const ky = Y255 < yb[0] ? 0 : Y255 < yb[1] ? 1 : Y255 < yb[2] ? 2 : 3;
      const wY = clamp01((z0.ySlopes[ky] * Y255 / 256 + z0.yIntercepts[ky]) / 256);
      if (wY <= 0) return [Y, Cb, Cr];
      const C255 = Math.hypot(Cb, Cr) * 255;
      const cb = z0.cBreaks;
      const kc = C255 < cb[0] ? 0 : C255 < cb[1] ? 1 : 2;
      const wC = clamp01((z0.cSlopes[kc] * C255 / 256 + z0.cIntercepts[kc]) / 256);
      if (wC <= 0) return [Y, Cb, Cr];
      let wH = 1.0;
      if (!(z0.winInner === 511 && z0.winSlope === 1023)) {
        const rot = z0.rot;
        const u = (rot[0] * Cr + rot[1] * Cb) / 512;
        if (u <= 1e-6) return [Y, Cb, Cr];
        const v = (rot[2] * Cr + rot[3] * Cb) / 512;
        const r = Math.abs(v) / u;
        wH = clamp01(1 - Math.max(0, r - z0.winInner / 256) * (z0.winSlope / 64));
        if (wH <= 0) return [Y, Cb, Cr];
      }
      const scale = 1 + (z0.gain / (z0.gainScale || 256)) * wH * wY * wC;
      return [Y, Cb * scale, Cr * scale];
    }

    function invertSelectiveToningYcc(Y, CbOut, CrOut, z0) {
      if (!z0) return [Y, CbOut, CrOut];
      const Y255 = clamp01(Y) * 255;
      const yb = z0.yBreaks;
      const ky = Y255 < yb[0] ? 0 : Y255 < yb[1] ? 1 : Y255 < yb[2] ? 2 : 3;
      const wY = clamp01((z0.ySlopes[ky] * Y255 / 256 + z0.yIntercepts[ky]) / 256);
      if (wY <= 0) return [Y, CbOut, CrOut];
      let cb = CbOut, cr = CrOut;
      const cbArr = z0.cBreaks;
      const fullHue = z0.winInner === 511 && z0.winSlope === 1023;
      const rot = z0.rot;
      const w0 = z0.winInner / 256, slope = z0.winSlope / 64;
      const gainRatio = z0.gain / (z0.gainScale || 256);
      for (let k = 0; k < 4; k++) {
        const C255 = Math.hypot(cb, cr) * 255;
        const kc = C255 < cbArr[0] ? 0 : C255 < cbArr[1] ? 1 : 2;
        const wC = clamp01((z0.cSlopes[kc] * C255 / 256 + z0.cIntercepts[kc]) / 256);
        let wH = 1.0;
        if (!fullHue) {
          const u = (rot[0] * cr + rot[1] * cb) / 512;
          if (u <= 1e-6) { wH = 0; }
          else {
            const v = (rot[2] * cr + rot[3] * cb) / 512;
            wH = clamp01(1 - Math.max(0, Math.abs(v) / u - w0) * slope);
          }
        }
        const scale = Math.max(0.15, 1 + gainRatio * wH * wY * wC);
        cb = CbOut / scale;
        cr = CrOut / scale;
      }
      return [Y, cb, cr];
    }

    function apply56e8e0(r, g, b) {
      const lr = sampleLut(lutC12, r), lg = sampleLut(lutC12, g), lb = sampleLut(lutC12, b);
      return [
        sampleLut(lutC13, M_A2S[0][0] * lr + M_A2S[0][1] * lg + M_A2S[0][2] * lb),
        sampleLut(lutC13, M_A2S[1][0] * lr + M_A2S[1][1] * lg + M_A2S[1][2] * lb),
        sampleLut(lutC13, M_A2S[2][0] * lr + M_A2S[2][1] * lg + M_A2S[2][2] * lb),
      ];
    }

    function invert56e8e0(r, g, b) {
      const sr = sampleLut(invC13, r), sg = sampleLut(invC13, g), sb = sampleLut(invC13, b);
      return [
        sampleLut(invC12, M_S2A[0][0] * sr + M_S2A[0][1] * sg + M_S2A[0][2] * sb),
        sampleLut(invC12, M_S2A[1][0] * sr + M_S2A[1][1] * sg + M_S2A[1][2] * sb),
        sampleLut(invC12, M_S2A[2][0] * sr + M_S2A[2][1] * sg + M_S2A[2][2] * sb),
      ];
    }

    // =========================================================================
    // Adaptive Non-Fuji sRGB Flat-Curve Helper (from separate.js)
    // =========================================================================
    const srgbAxis256 = Float64Array.from({ length: 256 }, (_, i) => srgbToLin(i / 255));
    const flatRoll256 = Float64Array.from({ length: 256 }, (_, i) => {
      const x = srgbAxis256[i];
      const a = clamp01(x / 0.025);
      const w = a * a * (3 - 2 * a);
      return x / (1 + 0.65 * w * (1 - x));
    });

    function analyzeNonFujiContrast(rgba) {
      const hist = new Uint32Array(256);
      let total = 0, clips = 0;
      const step = Math.max(1, Math.floor(rgba.length / (4 * 120000)));
      for (let i = 0; i < rgba.length; i += step * 4) {
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        const y = 0.2126 * srgbAxis256[r] + 0.7152 * srgbAxis256[g] + 0.0722 * srgbAxis256[b];
        const k = clamp(Math.round(linToSrgb(y) * 255), 0, 255);
        hist[k]++; total++;
        if (Math.max(r, g, b) >= 254 || Math.min(r, g, b) === 0) clips++;
      }
      const q = p => {
        let s = 0;
        for (let i = 0; i < 256; i++) { s += hist[i]; if (s >= total * p) return i; }
        return 255;
      };
      const lo = q(0.05), med = q(0.5), hi = q(0.95), range = hi - lo;
      const span = clamp01((range - 35) / 136);
      const room = clamp01(Math.min(med / 62, (254 - med) / 43));
      const clip = clamp01(clips / Math.max(1, total));
      const amount = Math.round((0.26 + 0.47 * span + 0.18 * room) * (1 - 0.46 * clamp01((clip - 0.06) / 0.45)) * 100);
      return { amount, lo, med, hi, clip };
    }

    function buildAdaptiveLumaGain(percent) {
      const strength = clamp01((percent || 0) / 100);
      const N = 2048;
      const curve = new Float32Array(N + 1);
      curve[0] = 1;
      const out = srgbAxis256.map((x, i) => x + strength * (flatRoll256[i] - x));
      let j = 0;
      for (let i = 1; i <= N; i++) {
        const q = i / N;
        while (j < 254 && q > srgbAxis256[j + 1]) j++;
        const val = out[j] + (q - srgbAxis256[j]) / Math.max(1e-9, srgbAxis256[j + 1] - srgbAxis256[j]) * (out[j + 1] - out[j]);
        curve[i] = val / q;
      }
      return curve;
    }

    // =========================================================================
    // STAGE A: Universal Image -> Float32 Linear X-T5 Sensor Space Inverter
    // =========================================================================
    // Returns Float32Array (length = w * h * 3) in X-T5 hardware sensor space.
    // Supports:
    //   sourceType === 'fuji_exif' | 'fuji_manual':
    //     Inverts ANY of the 20 Fujifilm modes (full exact inversion for all 11 color modes;
    //     luminance inversion for B&W/ACROS/SEPIA).
    //   sourceType === 'other_jpg':
    //     otherMode === 'neutral'  : exact inverse of PROVIA neutral (DR100, hi=0, sh=0, sat=0)
    //     otherMode === 'adaptive' : gentle adaptive highlight/contrast roll-off + PROVIA neutral inverse
    //     otherMode === 'linear'   : direct linear sRGB -> Adobe RGB -> sensor (for flat/log photos)
    function invertRgbaToSensor(rgba, w, h, srcOpt) {
      const opt = Object.assign({
        sourceType: 'fuji_exif',
        mode: 'provia',
        dr: 100,
        drPriority: 'off',
        sh: 0,
        hi: 0,
        sat: 0,
        colorChrome: 'off',
        colorChromeBlue: 'off',
        colorSpace: 'srgb',
        applyDefaultRealaCC: true,
        selectiveToning: true,
        otherMode: 'neutral', // 'neutral' | 'adaptive' | 'linear'
        otherFlatStrength: 55,
      }, srcOpt || {});

      const N = w * h;
      const sensor = new Float32Array(N * 3);

      // Direct linear path for non-Fuji flat/log sources
      if (opt.sourceType === 'other_jpg' && opt.otherMode === 'linear') {
        const isAdobe = opt.colorSpace === 'adobe_rgb';
        for (let i = 0; i < N; i++) {
          const o = i * 4, o3 = i * 3;
          const r = rgba[o] / 255, g = rgba[o + 1] / 255, b = rgba[o + 2] / 255;
          if (isAdobe) {
            sensor[o3] = sampleLut(lutC12, r);
            sensor[o3 + 1] = sampleLut(lutC12, g);
            sensor[o3 + 2] = sampleLut(lutC12, b);
          } else {
            const lr = srgbToLin(r), lg = srgbToLin(g), lb = srgbToLin(b);
            sensor[o3] = Math.max(0, M_S2A[0][0] * lr + M_S2A[0][1] * lg + M_S2A[0][2] * lb);
            sensor[o3 + 1] = Math.max(0, M_S2A[1][0] * lr + M_S2A[1][1] * lg + M_S2A[1][2] * lb);
            sensor[o3 + 2] = Math.max(0, M_S2A[2][0] * lr + M_S2A[2][1] * lg + M_S2A[2][2] * lb);
          }
        }
        return sensor;
      }

      // Non-Fuji neutral or adaptive -> anchor to PROVIA(DR100, sh=0, hi=0, sat=0)
      const isOther = opt.sourceType === 'other_jpg';
      const srcMode = isOther ? 'provia' : (db.profiles[opt.mode] ? opt.mode : 'provia');
      const srcDr = isOther ? 100 : (opt.dr || 100);
      const srcDrp = isOther ? 'off' : (opt.drPriority || 'off');
      const srcEffDr = (srcDrp && srcDrp !== 'off' && drp.tiers[srcDrp]) ? drp.tiers[srcDrp].drBase : srcDr;
      const srcDrNorm = srcEffDr / 100; // Normalize stored sensor to DR100-equivalent linear exposure
      const srcSh = isOther ? 0 : (opt.sh || 0);
      const srcHi = isOther ? 0 : (opt.hi || 0);
      const srcSat = isOther ? 0 : clamp(Math.round(opt.sat || 0), -4, 4);
      const srcCc = isOther ? 'off' : (opt.colorChrome || 'off');
      const srcFxb = isOther ? 'off' : (opt.colorChromeBlue || 'off');
      const srcIsAdobe = opt.colorSpace === 'adobe_rgb';

      const p = db.profiles[srcMode];
      const isMono = MONO_MODES.has(srcMode);
      const gain40 = getGain40(srcMode, srcDr, srcSh, srcHi, srcDrp);
      const gainFn = makeBezier(gain40, WEIGHTS, 512);
      const srcGainLut = makeLut1D(gainFn, 4096);
      const srcInvGainLLut = makeInvLut1D(L => clamp01(L * gainFn(L)), 4096);
      const invGamLuts = p.gammaIds.map(id => getInvCurveLut(id));
      const lin3 = as3(ext.linearMatrix3x3[srcMode].matrix);
      const invLin3 = inv3x3(lin3);
      const qFac = db.colorFactors[srcSat + 4];
      const abdc = p.chroma.map(v => Math.floor(v * qFac / 128));
      const C2 = [[abdc[2] / 1024, abdc[3] / 1024], [abdc[1] / 1024, abdc[0] / 1024]];
      const invC2 = isMono ? [[1, 0], [0, 1]] : inv2x2(C2);
      const addSLut = getAddSegLut(srcMode);
      const ccTable = isOther ? null : resolveCcTable(srcMode, srcCc, srcFxb, opt.applyDefaultRealaCC);
      const selInfo = !isOther && opt.selectiveToning && ext.selectiveToning575070 && ext.selectiveToning575070[srcMode];
      const selZone0 = (selInfo && selInfo.enabled && selInfo.zone0) ? selInfo.zone0 : null;
      const lid = p.lut;

      const wg0 = W_GAIN[0], wg1 = W_GAIN[1], wg2 = W_GAIN[2];

      // Optional adaptive flat curve for high-contrast non-Fuji photos
      let adaptGain = null;
      if (isOther && opt.otherMode === 'adaptive' && opt.otherFlatStrength > 0) {
        adaptGain = buildAdaptiveLumaGain(opt.otherFlatStrength);
      }

      for (let i = 0; i < N; i++) {
        const o = i * 4, o3 = i * 3;
        let r0 = rgba[o] / 255, g0 = rgba[o + 1] / 255, b0 = rgba[o + 2] / 255;

        if (adaptGain) {
          const lr = srgbToLin(r0), lg = srgbToLin(g0), lb = srgbToLin(b0);
          const lum = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
          const z = clamp01(lum) * 2048;
          const idx = Math.min(2047, z | 0);
          const s = adaptGain[idx] + (adaptGain[idx + 1] - adaptGain[idx]) * (z - idx);
          r0 = linToSrgb(lr * s);
          g0 = linToSrgb(lg * s);
          b0 = linToSrgb(lb * s);
        }

        // 1. Invert 0x56e8e0 (sRGB -> internal Adobe RGB; bypass if already Adobe RGB)
        let ar, ag, ab;
        if (srcIsAdobe) {
          ar = r0; ag = g0; ab = b0;
        } else {
          const s0r = sampleLut(invC13, r0), s0g = sampleLut(invC13, g0), s0b = sampleLut(invC13, b0);
          ar = sampleLut(invC12, M_S2A[0][0] * s0r + M_S2A[0][1] * s0g + M_S2A[0][2] * s0b);
          ag = sampleLut(invC12, M_S2A[1][0] * s0r + M_S2A[1][1] * s0g + M_S2A[1][2] * s0b);
          ab = sampleLut(invC12, M_S2A[2][0] * s0r + M_S2A[2][1] * s0g + M_S2A[2][2] * s0b);
        }

        // 2. Invert 0x57ac68 Color Chrome / FX Blue
        if (ccTable) {
          [ar, ag, ab] = invertColorChromePixel(ar, ag, ab, ccTable);
        }

        // 3. Invert 17^3 3D LUT (fixed-point iteration)
        if (lid) {
          [ar, ag, ab] = invertCubeFixedPoint(lid, ar, ag, ab, 6);
        }

        // 4. YCbCr -> Invert 0x575070 selective toning -> Invert addSeg & chroma 2x2
        let ys = toY[0][0] * ar + toY[0][1] * ag + toY[0][2] * ab;
        let pr, pg, pb;
        if (isMono) {
          // Monochrome source only carries luminance Y
          const yLin = sampleLut(invGamLuts[0], clamp01(ys));
          pr = yLin; pg = yLin; pb = yLin;
        } else {
          let cbs = toY[1][0] * ar + toY[1][1] * ag + toY[1][2] * ab;
          let crs = toY[2][0] * ar + toY[2][1] * ag + toY[2][2] * ab;
          if (selZone0) {
            [ys, cbs, crs] = invertSelectiveToningYcc(ys, cbs, crs, selZone0);
          }
          const invAs = 1 / Math.max(1e-4, sampleLut(addSLut, ys));
          const cbs0 = cbs * invAs, crs0 = crs * invAs;
          const cbPre = invC2[0][0] * cbs0 + invC2[0][1] * crs0;
          const crPre = invC2[1][0] * cbs0 + invC2[1][1] * crs0;

          // 5. Invert per-channel 31-pt curves
          pr = sampleLut(invGamLuts[0], clamp01(toRGB[0][0] * ys + toRGB[0][1] * cbPre + toRGB[0][2] * crPre));
          pg = sampleLut(invGamLuts[1], clamp01(toRGB[1][0] * ys + toRGB[1][1] * cbPre + toRGB[1][2] * crPre));
          pb = sampleLut(invGamLuts[2], clamp01(toRGB[2][0] * ys + toRGB[2][1] * cbPre + toRGB[2][2] * crPre));
        }

        // 6. Unclipped inv lin3 -> inv scalar weighted gain40
        const u0 = isMono ? pr : (invLin3[0][0] * pr + invLin3[0][1] * pg + invLin3[0][2] * pb);
        const u1 = isMono ? pg : (invLin3[1][0] * pr + invLin3[1][1] * pg + invLin3[1][2] * pb);
        const u2 = isMono ? pb : (invLin3[2][0] * pr + invLin3[2][1] * pg + invLin3[2][2] * pb);
        const lAg = clamp01(wg0 * u0 + wg1 * u1 + wg2 * u2);
        const lSen = sampleLut(srcInvGainLLut, lAg);
        const invG = 1 / Math.max(1e-6, sampleLut(srcGainLut, lSen));

        sensor[o3] = u0 * invG * srcDrNorm;
        sensor[o3 + 1] = u1 * invG * srcDrNorm;
        sensor[o3 + 2] = u2 * invG * srcDrNorm;
      }

      return sensor;
    }

    // =========================================================================
    // STAGE B: Spatial / Texture / Optics / Crop Passes
    // =========================================================================
    function boxBlur1D(src, dst, w, h, radius, horizontal) {
      const r = Math.max(1, radius);
      const inv = 1 / (2 * r + 1);
      if (horizontal) {
        for (let y = 0; y < h; y++) {
          const row = y * w;
          let sum = 0;
          for (let k = -r; k <= r; k++) sum += src[row + clamp(k, 0, w - 1)];
          for (let x = 0; x < w; x++) {
            dst[row + x] = sum * inv;
            sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
          }
        }
      } else {
        for (let x = 0; x < w; x++) {
          let sum = 0;
          for (let k = -r; k <= r; k++) sum += src[clamp(k, 0, h - 1) * w + x];
          for (let y = 0; y < h; y++) {
            dst[y * w + x] = sum * inv;
            sum += src[Math.min(h - 1, y + r + 1) * w + x] - src[Math.max(0, y - r) * w + x];
          }
        }
      }
    }

    function mulberry32(seed) {
      let a = seed >>> 0;
      return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    function applySpatialAndCrop(buf, w, h, s) {
      const N = w * h;
      const hasSpatial = s.clarity !== 0 || s.sharpness !== 0 || s.highIsoNR > 0 ||
        s.smoothSkin !== 'off' || s.lmo || s.grainRoughness !== 'off';

      if (hasSpatial) {
        let Y = new Float32Array(N), Cb = new Float32Array(N), Cr = new Float32Array(N);
        for (let i = 0; i < N; i++) {
          const o = i * 4, r = buf[o] / 255, g = buf[o + 1] / 255, b = buf[o + 2] / 255;
          Y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
          Cb[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
          Cr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
        }

        if (s.highIsoNR > 0) {
          const st = s.highIsoNR / 4, rad = st > 0.5 ? 2 : 1;
          const sigY = 0.045 + st * 0.095, sigC = 0.08 + st * 0.16;
          const i2Y = 1 / (2 * sigY * sigY), i2C = 1 / (2 * sigC * sigC);
          const nY = new Float32Array(N), nCb = new Float32Array(N), nCr = new Float32Array(N);
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const idx = y * w + x, y0 = Y[idx], cb0 = Cb[idx], cr0 = Cr[idx];
              let sY = 0, wY = 0, sCb = 0, sCr = 0, wC = 0;
              for (let dy = -rad; dy <= rad; dy++) {
                const row = clamp(y + dy, 0, h - 1) * w;
                for (let dx = -rad; dx <= rad; dx++) {
                  const j = row + clamp(x + dx, 0, w - 1);
                  const dY2 = (Y[j] - y0) ** 2;
                  const wy = Math.exp(-dY2 * i2Y);
                  sY += Y[j] * wy; wY += wy;
                  const wc = Math.exp(-(dY2 * 0.5 + (Cb[j] - cb0) ** 2 + (Cr[j] - cr0) ** 2) * i2C);
                  sCb += Cb[j] * wc; sCr += Cr[j] * wc; wC += wc;
                }
              }
              nY[idx] = y0 * (1 - 0.72 * st) + (sY / wY) * (0.72 * st);
              nCb[idx] = cb0 * (1 - 0.9 * st) + (sCb / wC) * (0.9 * st);
              nCr[idx] = cr0 * (1 - 0.9 * st) + (sCr / wC) * (0.9 * st);
            }
          }
          Y = nY; Cb = nCb; Cr = nCr;
        }

        if (s.smoothSkin !== 'off') {
          const amt = s.smoothSkin === 'strong' ? 0.8 : 0.45;
          const nY = new Float32Array(Y), nCb = new Float32Array(Cb), nCr = new Float32Array(Cr);
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const idx = y * w + x, y0 = Y[idx], cb255 = Cb[idx] * 255, cr255 = Cr[idx] * 255;
              if (cr255 < 6 || cr255 > 56 || cb255 < -48 || cb255 > 0 || y0 < 0.14 || y0 > 0.94) continue;
              const mask =
                Math.min(clamp01((cr255 - 6) / 8), clamp01((56 - cr255) / 8)) *
                Math.min(clamp01((cb255 + 48) / 8), clamp01((0 - cb255) / 8)) *
                Math.min(clamp01((y0 - 0.14) / 0.08), clamp01((0.94 - y0) / 0.08)) * amt;
              if (mask <= 0.01) continue;
              let sY = 0, sCb = 0, sCr = 0, wt = 0;
              for (let dy = -2; dy <= 2; dy++) {
                const row = clamp(y + dy, 0, h - 1) * w;
                for (let dx = -2; dx <= 2; dx++) {
                  const j = row + clamp(x + dx, 0, w - 1);
                  const wg = Math.exp(-((Y[j] - y0) ** 2) / 0.01445);
                  sY += Y[j] * wg; sCb += Cb[j] * wg; sCr += Cr[j] * wg; wt += wg;
                }
              }
              nY[idx] = y0 * (1 - mask) + (sY / wt) * mask;
              nCb[idx] = Cb[idx] * (1 - mask * 0.6) + (sCb / wt) * (mask * 0.6);
              nCr[idx] = Cr[idx] * (1 - mask * 0.6) + (sCr / wt) * (mask * 0.6);
            }
          }
          Y = nY; Cb = nCb; Cr = nCr;
        }

        if (s.clarity !== 0) {
          const rad = Math.max(4, Math.round(Math.min(w, h) * 0.025));
          const a = new Float32Array(N), b = new Float32Array(N);
          boxBlur1D(Y, a, w, h, rad, true);
          boxBlur1D(a, b, w, h, rad, false);
          boxBlur1D(b, a, w, h, rad, true);
          boxBlur1D(a, b, w, h, rad, false);
          const amt = (s.clarity / 5) * 0.42;
          for (let i = 0; i < N; i++) {
            const y0 = Y[i], d = y0 - b[i];
            Y[i] = clamp01(y0 + amt * d * 4 * y0 * (1 - y0) / (1 + (d / 0.18) ** 2));
          }
        }

        if (s.sharpness !== 0) {
          const a = new Float32Array(N), b = new Float32Array(N);
          boxBlur1D(Y, a, w, h, 1, true);
          boxBlur1D(a, b, w, h, 1, false);
          if (s.sharpness > 0) {
            const amt = (s.sharpness / 4) * 1.15;
            for (let i = 0; i < N; i++) {
              const d = Y[i] - b[i];
              Y[i] = clamp01(Y[i] + clamp(amt * (Math.abs(d) < 0.008 ? 0 : d), -0.22, 0.22));
            }
          } else {
            const sf = (-s.sharpness / 4) * 0.72;
            for (let i = 0; i < N; i++) Y[i] = Y[i] * (1 - sf) + b[i] * sf;
          }
        }

        if (s.lmo) {
          const nY = new Float32Array(Y);
          for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
              const i = y * w + x;
              nY[i] = clamp01(Y[i] + clamp(0.18 * (4 * Y[i] - Y[i - 1] - Y[i + 1] - Y[i - w] - Y[i + w]), -0.06, 0.06));
            }
          }
          Y = nY;
        }

        if (s.grainRoughness !== 'off') {
          const rng = mulberry32(s.grainSeed || 2027);
          const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-6, rng()))) * Math.cos(2 * Math.PI * rng());
          const sigma = s.grainRoughness === 'strong' ? 0.068 : 0.032;
          let nf;
          if (s.grainSize === 'large') {
            const gw = Math.max(2, (w + 1) >> 1), gh = Math.max(2, (h + 1) >> 1);
            const co = new Float32Array(gw * gh);
            for (let i = 0; i < co.length; i++) co[i] = gauss();
            nf = new Float32Array(N);
            for (let y = 0; y < h; y++) {
              const fy = (y / (h - 1 || 1)) * (gh - 1), y0 = Math.floor(fy), y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
              for (let x = 0; x < w; x++) {
                const fx = (x / (w - 1 || 1)) * (gw - 1), x0 = Math.floor(fx), x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
                nf[y * w + x] = (
                  (co[y0 * gw + x0] * (1 - tx) + co[y0 * gw + x1] * tx) * (1 - ty) +
                  (co[y1 * gw + x0] * (1 - tx) + co[y1 * gw + x1] * tx) * ty
                ) * 1.18;
              }
            }
          } else {
            nf = new Float32Array(N);
            for (let i = 0; i < N; i++) nf[i] = gauss();
          }
          for (let i = 0; i < N; i++) {
            const yv = Y[i];
            if (yv <= 0.004 || yv >= 0.996) continue;
            const d = nf[i] * sigma * (Math.sin(Math.PI * yv) ** 0.85) * (0.35 + 0.65 * (1 - Math.abs(2 * yv - 1)));
            Y[i] = clamp01(yv + d);
            Cb[i] += d * 0.06;
            Cr[i] += d * 0.06;
          }
        }

        for (let i = 0; i < N; i++) {
          const y = Y[i], cb = Cb[i], cr = Cr[i], o = i * 4;
          buf[o] = Math.round(clamp01(y + 1.402 * cr) * 255);
          buf[o + 1] = Math.round(clamp01(y - 0.344136 * cb - 0.714136 * cr) * 255);
          buf[o + 2] = Math.round(clamp01(y + 1.772 * cb) * 255);
        }
      }

      // Aspect Ratio & Digital Tele-Converter
      const ratioMap = { '3:2': 1.5, '4:3': 4 / 3, '16:9': 16 / 9, '1:1': 1.0, '65:24': 65 / 24 };
      const targetR = s.aspect === 'original' ? w / h : (ratioMap[s.aspect] || w / h);
      let cw = w, ch = h;
      if (w / h > targetR) cw = Math.round(h * targetR);
      else ch = Math.round(w / targetR);
      const z = Math.max(1.0, s.teleConv || 1.0);
      const sw = Math.max(8, Math.round(cw / z)), sh = Math.max(8, Math.round(ch / z));
      if (sw === w && sh === h && cw === w && ch === h) return { data: buf, width: w, height: h };
      const x0 = (w - sw) / 2, y0 = (h - sh) / 2;
      const out = new Uint8ClampedArray(cw * ch * 4);
      for (let y = 0; y < ch; y++) {
        const sy = clamp(y0 + (y / Math.max(1, ch - 1)) * (sh - 1), 0, h - 1);
        const iy0 = Math.floor(sy), iy1 = Math.min(h - 1, iy0 + 1), ty = sy - iy0;
        for (let x = 0; x < cw; x++) {
          const sx = clamp(x0 + (x / Math.max(1, cw - 1)) * (sw - 1), 0, w - 1);
          const ix0 = Math.floor(sx), ix1 = Math.min(w - 1, ix0 + 1), tx = sx - ix0;
          const o = (y * cw + x) * 4;
          const i00 = (iy0 * w + ix0) * 4, i10 = (iy0 * w + ix1) * 4;
          const i01 = (iy1 * w + ix0) * 4, i11 = (iy1 * w + ix1) * 4;
          for (let c = 0; c < 3; c++) {
            out[o + c] = Math.round(
              (buf[i00 + c] * (1 - tx) + buf[i10 + c] * tx) * (1 - ty) +
              (buf[i01 + c] * (1 - tx) + buf[i11 + c] * tx) * ty
            );
          }
          out[o + 3] = 255;
        }
      }
      return { data: out, width: cw, height: ch };
    }

    // =========================================================================
    // STAGE C: Forward V3 ISP Render directly from cached Float32 Sensor Buffer
    // =========================================================================
    function normalizeTargetSettings(raw) {
      const s = Object.assign({
        mode: 'provia',
        dr: 100,
        drPriority: 'off',
        sh: 0,
        hi: 0,
        sat: 0,
        wc: 0,
        mg: 0,
        pushPullEv: 0,
        wbKelvin: 5500,
        wbRefKelvin: 5500, // For RAF, set to camera As-Shot Kelvin so 5500 or As-Shot works cleanly
        wbShiftR: 0,
        wbShiftB: 0,
        colorChrome: 'off',
        colorChromeBlue: 'off',
        applyDefaultRealaCC: true,
        selectiveToning: true,
        colorSpace: 'srgb',
        colorSpacePreview: 'encoded',
        clarity: 0,
        sharpness: 0,
        highIsoNR: 0,
        grainRoughness: 'off',
        grainSize: 'small',
        grainSeed: 2027,
        smoothSkin: 'off',
        lmo: false,
        aspect: 'original',
        teleConv: 1.0,
        // For RAF true-DR exposure headroom: when shooting DR200/400 on RAF, camera underexposes 1-2 stops
        // and gains40 lifts shadows while protecting highlights. Setting isRaf=true lets DR200/400 scale linear EV!
        isRaf: false,
        rafDrHeadroom: true,
      }, raw || {});
      if (!db.profiles[s.mode]) s.mode = 'provia';
      if (!['off', 'drp100', 'weak', 'strong'].includes(s.drPriority)) s.drPriority = 'off';
      s.effectiveDr = s.drPriority !== 'off' ? drp.tiers[s.drPriority].drBase : (s.dr || 100);
      return s;
    }

    function renderFromSensor(sensorFloat32, w, h, rawTarget) {
      const s = normalizeTargetSettings(rawTarget);
      const N = w * h;
      const buf = new Uint8ClampedArray(N * 4);
      const p = db.profiles[s.mode];

      const gain40 = getGain40(s.mode, s.effectiveDr, s.sh, s.hi, s.drPriority);
      const tgtGainLut = makeLut1D(makeBezier(gain40, WEIGHTS, 512), 4096);
      const cLuts = p.gammaIds.map(id => getCurveLut(id).lut);
      const qFac = db.colorFactors[clamp(Math.round(s.sat), -4, 4) + 4];
      const abdc = p.chroma.map(v => Math.floor(v * qFac / 128));
      const tgtC = [[abdc[2] / 1024, abdc[3] / 1024], [abdc[1] / 1024, abdc[0] / 1024]];
      const isMono = abdc[0] === 0 && abdc[2] === 0;
      let bias = [p.bias[0], p.bias[1]];
      if (MONO_TONE_MODES.has(s.mode)) {
        const wcb = ext.monochromeToning.wcTable[18 + clamp(Math.round(s.wc), -18, 18)];
        const mgb = ext.monochromeToning.mgTable[18 + clamp(Math.round(s.mg), -18, 18)];
        bias = [clampBias(wcb[0] + mgb[0]), clampBias(wcb[1] + mgb[1])];
      }
      const bCr = bias[0] / 1024, bCb = bias[1] / 1024;
      const M3 = as3(ext.linearMatrix3x3[s.mode].matrix);
      const addTLut = getAddSegLut(s.mode);

      // Push/Pull EV + WB Kelvin + WB Shift + DR100/200/400 exposure normalization.
      // Because DR200/DR400/DR-P gains40 curves carry +1/+2 stop shadow/midtone gain designed
      // for 1/2 or 1/4 sensor attenuation, scaling DR100-normalized sensor by (100 / effectiveDr)
      // keeps midtones anchored at 0 EV while smoothly rolling off highlights (and recovering
      // real >1.0 highlight headroom on 14-bit RAF files!).
      const drHeadroomScale = (s.rafDrHeadroom && s.effectiveDr > 100) ? (100 / s.effectiveDr) : 1.0;
      const evM = (2 ** s.pushPullEv) * drHeadroomScale;
      const wk = wbKelvinMultipliers(s.wbKelvin, s.wbRefKelvin);
      const ws = wbShiftMultipliers(s.wbShiftR, s.wbShiftB);
      const wb0 = wk[0] * ws[0] * evM;
      const wb1 = wk[1] * ws[1] * evM;
      const wb2 = wk[2] * ws[2] * evM;

      const ccTable = resolveCcTable(s.mode, s.colorChrome, s.colorChromeBlue, s.applyDefaultRealaCC);
      const selInfo = s.selectiveToning && ext.selectiveToning575070 && ext.selectiveToning575070[s.mode];
      const selZone0 = (selInfo && selInfo.enabled && selInfo.zone0) ? selInfo.zone0 : null;
      const lid = p.lut;
      const wg0 = W_GAIN[0], wg1 = W_GAIN[1], wg2 = W_GAIN[2];
      const isAdobeOut = s.colorSpace === 'adobe_rgb';
      const isSoftproof = isAdobeOut && s.colorSpacePreview === 'softproof';

      for (let i = 0; i < N; i++) {
        const o3 = i * 3, o4 = i * 4;
        const er = sensorFloat32[o3] * wb0;
        const eg = sensorFloat32[o3 + 1] * wb1;
        const eb = sensorFloat32[o3 + 2] * wb2;

        // 1. 0x573520 scalar luminance-weighted gains40
        const gT = sampleLut(tgtGainLut, clamp01(wg0 * er + wg1 * eg + wg2 * eb));
        const gr = er * gT, gg = eg * gT, gb = eb * gT;

        // 2. 0x57b558 linear 3x3 matrix -> 0x57c288 31-pt curves
        const tr = clamp01(sampleLut(cLuts[0], clamp01(M3[0][0] * gr + M3[0][1] * gg + M3[0][2] * gb)));
        const tg = clamp01(sampleLut(cLuts[1], clamp01(M3[1][0] * gr + M3[1][1] * gg + M3[1][2] * gb)));
        const tb = clamp01(sampleLut(cLuts[2], clamp01(M3[2][0] * gr + M3[2][1] * gg + M3[2][2] * gb)));

        // 3. YCbCr -> 0x5748e0 chroma 2x2 + WC/MG bias * 0x574c30 addSeg(Y)
        let y = toY[0][0] * tr + toY[0][1] * tg + toY[0][2] * tb;
        let ncb, ncr;
        if (isMono) {
          ncb = bCb;
          ncr = bCr;
        } else {
          const cb = toY[1][0] * tr + toY[1][1] * tg + toY[1][2] * tb;
          const cr = toY[2][0] * tr + toY[2][1] * tg + toY[2][2] * tb;
          const fac = sampleLut(addTLut, y);
          ncb = (tgtC[0][0] * cb + tgtC[0][1] * cr + bCb) * fac;
          ncr = (tgtC[1][0] * cb + tgtC[1][1] * cr + bCr) * fac;
        }

        // 4. 0x575070 selective toning (pre-LUT)
        if (selZone0) {
          const res = applySelectiveToningYcc(y, ncb, ncr, selZone0);
          y = res[0]; ncb = res[1]; ncr = res[2];
        }

        let r = clamp01(toRGB[0][0] * y + toRGB[0][1] * ncb + toRGB[0][2] * ncr);
        let g = clamp01(toRGB[1][0] * y + toRGB[1][1] * ncb + toRGB[1][2] * ncr);
        let b = clamp01(toRGB[2][0] * y + toRGB[2][1] * ncb + toRGB[2][2] * ncr);

        // 5. 17^3 3D LUT -> 0x57ac68 Color Chrome / FX Blue
        if (lid) {
          const mapped = readCube(lid, r, g, b);
          r = mapped[0]; g = mapped[1]; b = mapped[2];
        }
        if (ccTable) {
          const ccOut = applyColorChromePixel(r, g, b, ccTable);
          r = ccOut[0]; g = ccOut[1]; b = ccOut[2];
        }

        // 6. 0x56e8e0 Output Color Space (sRGB vs Adobe RGB)
        if (!isAdobeOut) {
          const lr = sampleLut(lutC12, r), lg = sampleLut(lutC12, g), lb = sampleLut(lutC12, b);
          r = sampleLut(lutC13, M_A2S[0][0] * lr + M_A2S[0][1] * lg + M_A2S[0][2] * lb);
          g = sampleLut(lutC13, M_A2S[1][0] * lr + M_A2S[1][1] * lg + M_A2S[1][2] * lb);
          b = sampleLut(lutC13, M_A2S[2][0] * lr + M_A2S[2][1] * lg + M_A2S[2][2] * lb);
        } else if (isSoftproof) {
          r = linToSrgb(sampleLut(lutC12, r));
          g = linToSrgb(sampleLut(lutC12, g));
          b = linToSrgb(sampleLut(lutC12, b));
        }

        buf[o4] = Math.round(clamp01(r) * 255);
        buf[o4 + 1] = Math.round(clamp01(g) * 255);
        buf[o4 + 2] = Math.round(clamp01(b) * 255);
        buf[o4 + 3] = 255;
      }

      return applySpatialAndCrop(buf, w, h, s);
    }

    // Tone curve preview sampling (256 pts of gain40 * curves31 for UI curve plot)
    function sampleToneCurve(mode, dr, sh, hi, drPriority, N) {
      N = N || 128;
      const p = db.profiles[mode] || db.profiles.provia;
      const effDr = drPriority && drPriority !== 'off' ? drp.tiers[drPriority].drBase : (dr || 100);
      const gain40 = getGain40(mode, effDr, sh, hi, drPriority);
      const gFn = makeBezier(gain40, WEIGHTS, 512);
      const cLuts = p.gammaIds.map(id => getCurveLut(id).lut);
      const outR = new Float32Array(N), outG = new Float32Array(N), outB = new Float32Array(N);
      const drScale = 100 / effDr;
      for (let i = 0; i < N; i++) {
        const x = i / (N - 1);
        const xs = x * drScale;
        const gx = clamp01(xs * gFn(xs));
        outR[i] = sampleLut(cLuts[0], gx);
        outG[i] = sampleLut(cLuts[1], gx);
        outB[i] = sampleLut(cLuts[2], gx);
      }
      return { r: outR, g: outG, b: outB };
    }

    return {
      invertRgbaToSensor,
      renderFromSensor,
      analyzeNonFujiContrast,
      sampleToneCurve,
      normalizeTargetSettings,
      getGain40,
      wbKelvinMultipliers,
      wbShiftMultipliers,
      apply56e8e0,
      invert56e8e0,
      M_A2S,
      M_S2A,
      W_GAIN,
      MONO_MODES,
      MONO_TONE_MODES,
      COLOR_MODES,
      db,
      ext,
      drp,
    };
  }

  return {
    createEngine,
    wbKelvinMultipliers,
    wbShiftMultipliers,
    MONO_MODES,
    MONO_TONE_MODES,
    COLOR_MODES,
  };
});
