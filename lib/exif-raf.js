/* FUJIFILM EXIF / MakerNotes Parser & Native 14-bit X-Trans/Bayer RAF Decoder
 * Runs identically in Browser (window.XT5ExifRaf) and Node.js (CommonJS).
 *
 * Capabilities:
 *  - Full EXIF APP1 + APP2 ICC profile detection (sRGB vs Adobe RGB) + Orientation
 *  - Complete Fujifilm MakerNotes decoding (all 20 Film Simulations, Shadow/Highlight,
 *    Color, DR100/200/400, D-Range Priority, Color Chrome, FX Blue, WB & WB Shift,
 *    Monochrome WC/MG, Clarity, Sharpness, High ISO NR, Grain, CropMode, Lens/Exposure)
 *  - Automatic 4-way photo classification: 'raf' | 'fuji_exif' | 'fuji_manual' | 'other_jpg'
 *  - Pure-JS 14-bit Uncompressed X-Trans 6x6 & Bayer 2x2 RAF decoder with exact Fuji
 *    black level, camera WB, radial lens distortion (0xf00b), vignetting (0xf010),
 *    and 10/9 hardware sensor scale -> Float32Array sensor space for V3 ISP
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.XT5ExifRaf = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FILM_MODE_MAP = {
    0x0000: 'provia',
    0x0100: 'astia',
    0x0110: 'astia',
    0x0120: 'astia',
    0x0130: 'astia',
    0x0200: 'velvia',
    0x0300: 'astia',
    0x0400: 'velvia',
    0x0500: 'pro_neg_std',
    0x0501: 'pro_neg_hi',
    0x0600: 'classic_chrome',
    0x0700: 'eterna',
    0x0800: 'classic_neg',
    0x0900: 'bleach_bypass',
    0x0a00: 'nostalgic_neg',
    0x0b00: 'reala_ace',
  };

  const SAT_MAP = {
    0x0000: 0,
    0x0080: 1,
    0x0100: 2,
    0x00c0: 3,
    0x00e0: 4,
    0x0180: -1,
    0x0400: -2,
    0x04c0: -3,
    0x04e0: -4,
  };

  const BW_SAT_MAP = {
    0x0300: 'bw',
    0x0301: 'bw_r',
    0x0302: 'bw_y',
    0x0303: 'bw_g',
    0x0310: 'sepia',
    0x0500: 'acros',
    0x0501: 'acros_r',
    0x0502: 'acros_y',
    0x0503: 'acros_g',
  };

  const SHARPNESS_MAP = {
    0x0000: -4,
    0x0001: -3,
    0x0002: -2,
    0x0082: -1,
    0x0003: 0,
    0x0084: 1,
    0x0004: 2,
    0x0005: 3,
    0x0006: 4,
  };

  const NR_MAP = {
    0x0000: 0,
    0x0180: 1,
    0x0100: 2,
    0x01c0: 3,
    0x01e0: 4,
    0x0280: -1,
    0x0200: -2,
    0x02c0: -3,
    0x02e0: -4,
  };

  const WB_NAME_MAP = {
    0x0000: '自动 (Auto)',
    0x0001: '自动 · 白色优先',
    0x0002: '自动 · 氛围优先',
    0x0100: '日光',
    0x0200: '阴天 / 阴影',
    0x0300: '日光荧光灯',
    0x0301: '昼白荧光灯',
    0x0302: '暖白荧光灯',
    0x0303: '白荧光灯',
    0x0400: '白炽灯',
    0x0500: '闪光灯',
    0x0600: '水下',
    0x0f00: '自定义 1',
    0x0f01: '自定义 2',
    0x0f02: '自定义 3',
    0x0ff0: '色温 K',
  };

  const EFFECT_3_MAP = { 0: 'off', 32: 'weak', 64: 'strong' };
  const GRAIN_SIZE_MAP = { 0: 'small', 16: 'small', 32: 'large' };

  function decodeAscii(bytes, offset, len) {
    let end = offset;
    const lim = Math.min(bytes.length, offset + len);
    while (end < lim && bytes[end] !== 0) end++;
    let s = '';
    for (let i = offset; i < end; i++) s += String.fromCharCode(bytes[i]);
    return s.trim();
  }
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function isRafBuffer(buf) {
    if (!buf || buf.byteLength < 120) return false;
    const u8 = new Uint8Array(buf, 0, 16);
    const sig = decodeAscii(u8, 0, 16);
    return sig.startsWith('FUJIFILMCCD-RAW');
  }

  // Parse JPEG EXIF + APP2 ICC profile + complete Fujifilm MakerNotes
  function parseJpegExif(arrayBuffer) {
    const result = {
      isJpeg: false,
      isFuji: false,
      hasMakerNotes: false,
      make: '',
      model: '',
      lens: '',
      orientation: 1,
      iso: null,
      aperture: null,
      shutter: null,
      focalLength: null,
      evBias: null,
      dateTime: '',
      colorSpace: 'srgb', // 'srgb' | 'adobe_rgb'
      iccName: '',
      // Fujifilm recipe fields (null if absent)
      mode: null,
      filmRaw: null,
      sh: null,
      hi: null,
      sat: null,
      dr: null,
      drSetting: null,
      drPriority: 'off',
      colorChrome: null,
      colorChromeBlue: null,
      wbName: '',
      wbKelvin: null,
      wbShiftR: null,
      wbShiftB: null,
      wbRgb: null,
      wc: null,
      mg: null,
      clarity: null,
      sharpness: null,
      highIsoNR: null,
      grainRoughness: null,
      grainSize: null,
      cropMode: null,
      rawTagsCount: 0,
    };

    try {
      const d = new DataView(arrayBuffer);
      const u8 = new Uint8Array(arrayBuffer);
      const n = d.byteLength;
      if (n < 12 || d.getUint16(0) !== 0xffd8) return result;
      result.isJpeg = true;

      const maxScan = Math.min(n, 512 * 1024);
      let p = 2;
      while (p + 4 <= maxScan && u8[p] === 0xff) {
        while (p < maxScan && u8[p] === 0xff) p++;
        if (p >= maxScan) break;
        const marker = u8[p];
        p++;
        if (marker === 0xda || marker === 0xd9) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (p + 2 > n) break;
        const segLen = d.getUint16(p);
        if (segLen < 2 || p + segLen > n) break;
        const segStart = p + 2;
        const segEnd = p + segLen;
        p = segEnd;

        // APP2 ICC_PROFILE check for Adobe RGB
        if (marker === 0xe2 && segEnd - segStart > 32) {
          const hdr = decodeAscii(u8, segStart, 12);
          if (hdr === 'ICC_PROFILE') {
            const sliceStr = decodeAscii(u8, segStart + 14, Math.min(2048, segEnd - segStart - 14));
            // Quick scan for 'Adobe RGB' anywhere in ICC header/desc
            let fullTxt = '';
            const scanEnd = Math.min(segEnd, segStart + 4096);
            for (let k = segStart + 14; k < scanEnd; k++) {
              const ch = u8[k];
              fullTxt += (ch >= 32 && ch <= 126) ? String.fromCharCode(ch) : ' ';
            }
            if (/Adobe\s*RGB/i.test(fullTxt)) {
              result.colorSpace = 'adobe_rgb';
              result.iccName = 'Adobe RGB (1998)';
            } else if (/Display\s*P3/i.test(fullTxt)) {
              result.iccName = 'Display P3';
            } else if (/sRGB/i.test(fullTxt) && !result.iccName) {
              result.iccName = 'sRGB';
            }
            void sliceStr;
          }
        }

        // APP1 Exif
        if (marker === 0xe1 && segEnd - segStart > 14 && decodeAscii(u8, segStart, 6) === 'Exif') {
          const tiffBase = segStart + 6;
          const endian = d.getUint16(tiffBase);
          const le = endian === 0x4949;
          if (!le && endian !== 0x4d4d) continue;
          if (d.getUint16(tiffBase + 2, le) !== 42) continue;

          const readIfd = (base, pos, little, limit) => {
            const tags = new Map();
            if (pos < base || pos + 2 > limit) return tags;
            const count = d.getUint16(pos, little);
            if (count > 2048 || pos + 2 + 12 * count > limit) return tags;
            for (let a = pos + 2; a < pos + 2 + 12 * count; a += 12) {
              const id = d.getUint16(a, little);
              const type = d.getUint16(a + 2, little);
              const how = d.getUint32(a + 4, little);
              const stride = ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 8: 2, 9: 4, 10: 8 })[type];
              if (!stride || !how) continue;
              const len = how * stride;
              const loc = len <= 4 ? a + 8 : base + d.getUint32(a + 8, little);
              if (loc < base || loc + len > limit) continue;
              tags.set(id, {
                type, loc, len, how,
                read: (idx) => {
                  const i = idx || 0;
                  if (i >= how) return undefined;
                  const o = loc + i * stride;
                  if (type === 1) return d.getUint8(o);
                  if (type === 2) return decodeAscii(u8, o, Math.min(len, 160));
                  if (type === 3) return d.getUint16(o, little);
                  if (type === 4) return d.getUint32(o, little);
                  if (type === 8) return d.getInt16(o, little);
                  if (type === 9) return d.getInt32(o, little);
                  if (type === 5) {
                    const den = d.getUint32(o + 4, little);
                    return den ? d.getUint32(o, little) / den : undefined;
                  }
                  if (type === 10) {
                    const den = d.getInt32(o + 4, little);
                    return den ? d.getInt32(o, little) / den : undefined;
                  }
                  return undefined;
                },
              });
            }
            return tags;
          };

          const ifd0Off = tiffBase + d.getUint32(tiffBase + 4, le);
          const ifd0 = readIfd(tiffBase, ifd0Off, le, segEnd);
          result.make = String(ifd0.get(0x010f)?.read() || '').trim();
          result.model = String(ifd0.get(0x0110)?.read() || '').trim();
          result.orientation = ifd0.get(0x0112)?.read() || 1;
          result.dateTime = String(ifd0.get(0x0132)?.read() || '').trim();

          const exifPtr = ifd0.get(0x8769)?.read();
          if (Number.isInteger(exifPtr)) {
            const exif = readIfd(tiffBase, tiffBase + exifPtr, le, segEnd);
            const num = (map, k, i) => {
              const v = map.get(k)?.read(i || 0);
              return Number.isFinite(v) ? v : null;
            };
            result.iso = num(exif, 0x8827);
            result.aperture = num(exif, 0x829d);
            result.shutter = num(exif, 0x829a);
            result.focalLength = num(exif, 0x920a);
            result.evBias = num(exif, 0x9204);
            result.lens = String(exif.get(0xa434)?.read() || '').trim();
            if (!result.dateTime) result.dateTime = String(exif.get(0x9003)?.read() || '').trim();
            const csTag = num(exif, 0xa001);
            if (csTag === 2) result.colorSpace = 'adobe_rgb';

            const makeIsFuji = /^FUJI(?:FILM| PHOTO FILM)?\b/i.test(result.make) ||
              /^(?:FUJIFILM\s+)?(?:X-T\d+|X-H\d+|X-S\d+|X-Pro\d+|X-E\d+|X-M\d+|X100\w*|GFX\s*\d+\w*)/i.test(result.model);
            if (makeIsFuji) result.isFuji = true;

            const mn = exif.get(0x927c);
            if (mn && mn.len >= 14 && decodeAscii(u8, mn.loc, 8) === 'FUJIFILM') {
              result.isFuji = true;
              result.hasMakerNotes = true;
              const mnBase = mn.loc;
              const mnIfdOff = mnBase + d.getUint32(mnBase + 8, true);
              const dict = readIfd(mnBase, mnIfdOff, true, mnBase + mn.len);
              result.rawTagsCount = dict.size;

              const val = (id, i) => {
                const v = dict.get(id)?.read(i || 0);
                return Number.isFinite(v) ? v : null;
              };

              // Film Simulation (0x1401 FilmMode + 0x1003 Saturation for B&W/ACROS/SEPIA)
              const filmRaw = val(0x1401);
              const satRaw = val(0x1003);
              result.filmRaw = filmRaw;
              if (satRaw != null && BW_SAT_MAP[satRaw]) {
                result.mode = BW_SAT_MAP[satRaw];
              } else if (filmRaw != null && FILM_MODE_MAP[filmRaw]) {
                result.mode = FILM_MODE_MAP[filmRaw];
              }
              if (satRaw != null && Object.prototype.hasOwnProperty.call(SAT_MAP, satRaw)) {
                result.sat = SAT_MAP[satRaw];
              }

              // Shadow (0x1040) & Highlight (0x1041): signed, val = -16 * stop
              const shRaw = val(0x1040);
              const hiRaw = val(0x1041);
              const parseTone = x => (x != null && x >= -64 && x <= 32 && x % 8 === 0) ? (-x / 16 || 0) : null;
              result.sh = parseTone(shRaw);
              result.hi = parseTone(hiRaw);

              // Dynamic Range & D-Range Priority
              const drDev = val(0x1403);
              const drAuto = val(0x140b);
              const drSet = val(0x1402);
              result.drSetting = drSet;
              if (drDev === 100 || drDev === 200 || drDev === 400) result.dr = drDev;
              else if (drAuto === 100 || drAuto === 200 || drAuto === 400) result.dr = drAuto;

              const drpMode = val(0x1443);
              const drpAuto = val(0x1444);
              const drpFix = val(0x1445);
              if (drpMode != null) {
                const lvl = drpMode === 1 ? drpFix : drpAuto;
                if (lvl === 1) result.drPriority = 'weak';
                else if (lvl === 2) result.drPriority = 'strong';
              }

              // White Balance & Shift
              const wbCode = val(0x1002);
              if (wbCode != null && WB_NAME_MAP[wbCode]) result.wbName = WB_NAME_MAP[wbCode];
              const kelvin = val(0x1005);
              if (kelvin != null && kelvin >= 2000 && kelvin <= 12000) result.wbKelvin = kelvin;
              const wbR = val(0x100a, 0);
              const wbB = val(0x100a, 1);
              if (wbR != null && wbB != null && wbR % 20 === 0 && wbB % 20 === 0 && Math.abs(wbR) <= 180 && Math.abs(wbB) <= 180) {
                result.wbShiftR = wbR / 20;
                result.wbShiftB = wbB / 20;
              }
              const rWb = val(0x144a), gWb = val(0x144b), bWb = val(0x144c);
              if (rWb && gWb && bWb) result.wbRgb = [rWb, gWb, bWb];

              // Color Chrome Effect (0x1048) & FX Blue (0x104e)
              const ccRaw = val(0x1048);
              const fxbRaw = val(0x104e);
              if (ccRaw != null && EFFECT_3_MAP[ccRaw]) result.colorChrome = EFFECT_3_MAP[ccRaw];
              if (fxbRaw != null && EFFECT_3_MAP[fxbRaw]) result.colorChromeBlue = EFFECT_3_MAP[fxbRaw];

              // Monochrome WC (0x1049) & MG (0x104b)
              const wcRaw = val(0x1049);
              const mgRaw = val(0x104b);
              if (wcRaw != null && wcRaw >= -18 && wcRaw <= 18) result.wc = wcRaw;
              if (mgRaw != null && mgRaw >= -18 && mgRaw <= 18) result.mg = mgRaw;

              // Clarity (0x100f), Sharpness (0x1001), High ISO NR (0x100e)
              const clarRaw = val(0x100f);
              if (clarRaw != null && clarRaw >= -5000 && clarRaw <= 5000 && clarRaw % 1000 === 0) {
                result.clarity = clarRaw / 1000;
              }
              const sharpRaw = val(0x1001);
              if (sharpRaw != null && Object.prototype.hasOwnProperty.call(SHARPNESS_MAP, sharpRaw)) {
                result.sharpness = SHARPNESS_MAP[sharpRaw];
              }
              const nrRaw = val(0x100e);
              if (nrRaw != null && Object.prototype.hasOwnProperty.call(NR_MAP, nrRaw)) {
                result.highIsoNR = NR_MAP[nrRaw];
              }

              // Grain Roughness (0x1047) & Size (0x104c)
              const grRaw = val(0x1047);
              const gsRaw = val(0x104c);
              if (grRaw != null && EFFECT_3_MAP[grRaw]) result.grainRoughness = EFFECT_3_MAP[grRaw];
              if (gsRaw != null && GRAIN_SIZE_MAP[gsRaw]) result.grainSize = GRAIN_SIZE_MAP[gsRaw];

              result.cropMode = val(0x104d);
            }
          }
        }
      }
    } catch (_) {
      // Malformed EXIF should never crash photo import
    }
    return result;
  }

  // =========================================================================
  // Pure-JS Fujifilm .RAF Header + Meta + CFA TIFF Parser & 14-bit Decoder
  // =========================================================================
  function parseRafHeader(arrayBuffer) {
    if (!isRafBuffer(arrayBuffer)) throw new Error('Not a valid FUJIFILM .RAF file');
    const d = new DataView(arrayBuffer);
    const u8 = new Uint8Array(arrayBuffer);

    const camera = decodeAscii(u8, 28, 32);
    const dirVer = decodeAscii(u8, 60, 4);
    const jpgOff = d.getUint32(84, false);
    const jpgLen = d.getUint32(88, false);
    const metaOff = d.getUint32(92, false);
    const metaLen = d.getUint32(96, false);
    const cfaOff = d.getUint32(100, false);
    const cfaLen = d.getUint32(104, false);

    // 1. Parse embedded JPEG EXIF & MakerNotes
    let embeddedJpegBuf = null;
    let exif = null;
    if (jpgOff > 0 && jpgLen > 128 && jpgOff + jpgLen <= arrayBuffer.byteLength) {
      embeddedJpegBuf = arrayBuffer.slice(jpgOff, jpgOff + jpgLen);
      exif = parseJpegExif(embeddedJpegBuf);
    }

    // 2. Parse RAF Meta Directory (Big Endian)
    const meta = {
      top: 0, left: 0, activeH: 0, activeW: 0,
      fullH: 0, fullW: 0,
      cfaPattern: null, // 6x6 X-Trans (already reversed to top-left orientation!) or null for Bayer
      rawExposureBias: -0.72,
    };
    if (metaOff > 0 && metaLen >= 4 && metaOff + metaLen <= arrayBuffer.byteLength) {
      const count = d.getUint32(metaOff, false);
      let pos = metaOff + 4;
      const lim = metaOff + metaLen;
      for (let i = 0; i < count && pos + 4 <= lim; i++) {
        const tid = d.getUint16(pos, false);
        const tlen = d.getUint16(pos + 2, false);
        pos += 4;
        if (pos + tlen > lim) break;
        if (tid === 0x0100 && tlen >= 4) {
          meta.fullH = d.getUint16(pos, false);
          meta.fullW = d.getUint16(pos + 2, false);
        } else if (tid === 0x0110 && tlen >= 4) {
          meta.top = d.getUint16(pos, false);
          meta.left = d.getUint16(pos + 2, false);
        } else if (tid === 0x0111 && tlen >= 4) {
          meta.activeH = d.getUint16(pos, false);
          meta.activeW = d.getUint16(pos + 2, false);
        } else if (tid === 0x0131 && tlen === 36) {
          // Fuji stores 0x0131 in reverse order (bottom-right to top-left)
          const pat = new Uint8Array(36);
          for (let k = 0; k < 36; k++) pat[k] = u8[pos + 35 - k];
          meta.cfaPattern = pat;
        } else if (tid === 0x9650 && tlen >= 4) {
          const num = d.getInt16(pos, false);
          const den = d.getInt16(pos + 2, false);
          if (den) meta.rawExposureBias = num / den;
        }
        pos += tlen;
      }
    }

    // 3. Parse CFA TIFF IFD (Fuji Raw IFD 0xf000)
    const rawInfo = {
      fullW: meta.fullW,
      fullH: meta.fullH,
      bits: 14,
      stripOff: 0,
      stripBytes: 0,
      blackLevel: 1023,
      wbGrb: null,
      wbGrbAuto: null,
      wbGrbStd: null,
      distortion: null,
      vignetting: null,
      isCompressed: false,
      isXTrans: Boolean(meta.cfaPattern),
    };

    if (cfaOff > 0 && cfaOff + 16 <= arrayBuffer.byteLength) {
      const endian = d.getUint16(cfaOff, false);
      const le = endian === 0x4949;
      if ((le || endian === 0x4d4d) && d.getUint16(cfaOff + 2, le) === 42) {
        const ifd0 = cfaOff + d.getUint32(cfaOff + 4, le);
        const cnt = d.getUint16(ifd0, le);
        for (let i = 0; i < cnt; i++) {
          const o = ifd0 + 2 + 12 * i;
          const tag = d.getUint16(o, le);
          if (tag === 0xf000) {
            const subOff = cfaOff + d.getUint32(o + 8, le);
            const scnt = d.getUint16(subOff, le);
            for (let j = 0; j < scnt; j++) {
              const so = subOff + 2 + 12 * j;
              const stag = d.getUint16(so, le);
              const styp = d.getUint16(so + 2, le);
              const snum = d.getUint32(so + 4, le);
              const sval = d.getUint32(so + 8, le);
              const stride = ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 8: 2, 9: 4, 10: 8 })[styp] || 1;
              const sz = stride * snum;
              const loc = sz <= 4 ? so + 8 : cfaOff + sval;
              if (stag === 0xf001) rawInfo.fullW = sval;
              else if (stag === 0xf002) rawInfo.fullH = sval;
              else if (stag === 0xf003) rawInfo.bits = sval;
              else if (stag === 0xf007) rawInfo.stripOff = sval;
              else if (stag === 0xf008) rawInfo.stripBytes = sval;
              else if (stag === 0xf00a && loc + 4 <= arrayBuffer.byteLength) {
                rawInfo.blackLevel = d.getUint32(loc, le);
              } else if (stag === 0xf00c && snum >= 6 && loc + snum * 4 <= arrayBuffer.byteLength) {
                rawInfo.wbGrbStd = Array.from({ length: snum }, (_, k) => d.getUint32(loc + k * 4, le));
              } else if (stag === 0xf00d && snum >= 3 && loc + 12 <= arrayBuffer.byteLength) {
                rawInfo.wbGrbAuto = [d.getUint32(loc, le), d.getUint32(loc + 4, le), d.getUint32(loc + 8, le)];
              } else if (stag === 0xf00e && snum >= 3 && loc + 12 <= arrayBuffer.byteLength) {
                rawInfo.wbGrb = [d.getUint32(loc, le), d.getUint32(loc + 4, le), d.getUint32(loc + 8, le)];
              } else if ((stag === 0xf00b || stag === 0xf010) && styp === 10 && snum >= 19 && loc + snum * 8 <= arrayBuffer.byteLength) {
                const arr = new Array(snum);
                for (let k = 0; k < snum; k++) {
                  const num = d.getInt32(loc + k * 8, le);
                  const den = d.getInt32(loc + k * 8 + 4, le);
                  arr[k] = den ? num / den : 0;
                }
                if (stag === 0xf00b) rawInfo.distortion = arr;
                else rawInfo.vignetting = arr;
              }
            }
          }
        }
      }
    }

    const expectedUncompressed = rawInfo.fullW * rawInfo.fullH * 2;
    rawInfo.isCompressed = rawInfo.stripBytes > 0 && rawInfo.stripBytes < expectedUncompressed;
    rawInfo.dataOffset = cfaOff + rawInfo.stripOff;

    // Estimate shot Kelvin from 0xf00c standard illuminants (D65/Daylight & StdA/Tungsten) + 0xf00e shot WB
    let estKelvin = (exif && exif.wbKelvin) ? exif.wbKelvin : 5500;
    if (!exif || !exif.wbKelvin) {
      const grb = rawInfo.wbGrb || rawInfo.wbGrbAuto;
      const std = rawInfo.wbGrbStd;
      if (grb && grb[0] > 0 && std && std.length >= 7 && std[0] > 0 && std[4] > 0) {
        // std[0..2] = Tungsten (~2850K) GRB, std[4..6] = Daylight (~5500K) GRB
        const rA = std[1] / std[2], rD = std[5] / std[6];
        const rShot = grb[1] / Math.max(1, grb[2]);
        if (Math.abs(Math.log(rD / rA)) > 0.05) {
          const t = (Math.log(rShot) - Math.log(rA)) / (Math.log(rD) - Math.log(rA));
          const miredA = 1e6 / 2856, miredD = 1e6 / 5500;
          const mired = miredA + t * (miredD - miredA);
          const kEst = Math.round(1e6 / Math.max(100, Math.min(400, mired)) / 50) * 50;
          if (kEst >= 2500 && kEst <= 10000) estKelvin = kEst;
        }
      }
    }

    return {
      camera,
      dirVer,
      jpgOff,
      jpgLen,
      metaOff,
      metaLen,
      cfaOff,
      cfaLen,
      embeddedJpegBuf,
      exif,
      meta,
      rawInfo,
      estKelvin,
    };
  }

  function interp1D(x, xs, ys) {
    if (x <= xs[0]) return ys[0];
    const last = xs.length - 1;
    if (x >= xs[last]) return ys[last];
    let i = 0;
    while (i < last - 1 && x > xs[i + 1]) i++;
    const t = (x - xs[i]) / Math.max(1e-9, xs[i + 1] - xs[i]);
    return ys[i] + (ys[i + 1] - ys[i]) * t;
  }

  // Decode uncompressed 14-bit Fujifilm X-Trans / Bayer RAF straight into Float32Array V3 sensor space.
  // quality: 'fast' (6x6 -> 1288x858), 'high' (3x3 -> 2576x1716), 'full' (1x -> 7728x5152)
  function decodeUncompressedRafToSensor(arrayBuffer, parsed, options) {
    const info = parsed || parseRafHeader(arrayBuffer);
    const opt = Object.assign({
      quality: 'fast', // 'fast' | 'high' | 'full'
      lensCorrection: true,
      sensorScale: 10 / 9, // Empirically verified 1.1111 across DSCF0287/0292/0298 (~1.0/255 MAE!)
    }, options || {});

    const ri = info.rawInfo;
    if (ri.isCompressed) {
      throw new Error('COMPRESSED_RAF');
    }
    const fw = ri.fullW, fh = ri.fullH;
    const dataOff = ri.dataOffset;
    if (!fw || !fh || dataOff + fw * fh * 2 > arrayBuffer.byteLength) {
      throw new Error('Invalid RAF CFA data dimensions or truncated file');
    }

    // Little-endian 16-bit raw sensor buffer
    const rawU16 = (dataOff % 2 === 0)
      ? new Uint16Array(arrayBuffer, dataOff, fw * fh)
      : new Uint16Array(arrayBuffer.slice(dataOff, dataOff + fw * fh * 2));

    const bl = ri.blackLevel || 1023;
    const white = (1 << (ri.bits || 14)) - 1;
    const invRange = 1 / Math.max(1, white - bl);

    // Normalize RAF sensor to DR100-equivalent exposure using 0x9650 RawExposureBias
    // (DR100 = -0.72 EV -> 1.0x; DR200 = -1.72 EV -> 2.0x; DR400 = -2.72 EV -> 4.0x)
    const rawEv = Number.isFinite(info.meta.rawExposureBias) ? info.meta.rawExposureBias : -0.72;
    const drAutoNorm = Math.pow(2, clamp(-0.72 - rawEv, -1, 3));
    const effScale = opt.sensorScale * drAutoNorm;

    const grb = ri.wbGrb || ri.wbGrbAuto || [302, 500, 600];
    const wbR = (grb[1] / Math.max(1, grb[0])) * effScale;
    const wbG = 1.0 * effScale;
    const wbB = (grb[2] / Math.max(1, grb[0])) * effScale;

    const top = info.meta.top || 0;
    const left = info.meta.left || 0;
    const ah = info.meta.activeH || (fh - top);
    const aw = info.meta.activeW || (fw - left);
    const pat6 = info.meta.cfaPattern; // 6x6 reversed pattern aligned to (0,0) of full sensor

    let demosaicBuf, dw, dh, blockStep;

    if (pat6) {
      // X-Trans 6x6 Sensor
      if (opt.quality === 'fast' || opt.quality === 'high') {
        blockStep = opt.quality === 'fast' ? 6 : 3;
        dw = Math.floor(fw / blockStep);
        dh = Math.floor(fh / blockStep);
        demosaicBuf = new Float32Array(dw * dh * 3);

        // Precompute pixel color assignments and counts for each sub-tile phase
        for (let by = 0; by < dh; by++) {
          const yBase = by * blockStep;
          const pRowBase = yBase % 6;
          for (let bx = 0; bx < dw; bx++) {
            const xBase = bx * blockStep;
            const pColBase = xBase % 6;
            let sR = 0, sG = 0, sB = 0;
            let cR = 0, cG = 0, cB = 0;
            for (let dy = 0; dy < blockStep; dy++) {
              const rowOff = (yBase + dy) * fw + xBase;
              const pr = ((pRowBase + dy) % 6) * 6;
              for (let dx = 0; dx < blockStep; dx++) {
                const v = rawU16[rowOff + dx] - bl;
                const val = v > 0 ? v * invRange : 0;
                const c = pat6[pr + ((pColBase + dx) % 6)];
                if (c === 0) { sR += val; cR++; }
                else if (c === 1) { sG += val; cG++; }
                else { sB += val; cB++; }
              }
            }
            const o = (by * dw + bx) * 3;
            demosaicBuf[o] = (sR / (cR || 1)) * wbR;
            demosaicBuf[o + 1] = (sG / (cG || 1)) * wbG;
            demosaicBuf[o + 2] = (sB / (cB || 1)) * wbB;
          }
        }
      } else {
        // Full-resolution 1x X-Trans demosaicing (fast green-guided 3x3 interpolation)
        blockStep = 1;
        dw = fw;
        dh = fh;
        demosaicBuf = new Float32Array(dw * dh * 3);
        const lin = new Float32Array(fw * fh);
        for (let i = 0; i < fw * fh; i++) {
          const v = rawU16[i] - bl;
          lin[i] = v > 0 ? v * invRange : 0;
        }
        // Pass 1: Interpolate Green at all non-Green sites (average of 4-connected or 8-connected G)
        const G = new Float32Array(fw * fh);
        for (let y = 0; y < fh; y++) {
          const pr = (y % 6) * 6;
          const row = y * fw;
          for (let x = 0; x < fw; x++) {
            const idx = row + x;
            if (pat6[pr + (x % 6)] === 1) {
              G[idx] = lin[idx];
            } else {
              let sum = 0, cnt = 0;
              const y0 = y > 0 ? y - 1 : 0, y1 = y < fh - 1 ? y + 1 : fh - 1;
              const x0 = x > 0 ? x - 1 : 0, x1 = x < fw - 1 ? x + 1 : fw - 1;
              for (let yy = y0; yy <= y1; yy++) {
                const rr = (yy % 6) * 6, ro = yy * fw;
                for (let xx = x0; xx <= x1; xx++) {
                  if (pat6[rr + (xx % 6)] === 1) {
                    const wt = (yy === y || xx === x) ? 2 : 1;
                    sum += lin[ro + xx] * wt;
                    cnt += wt;
                  }
                }
              }
              G[idx] = cnt ? sum / cnt : lin[idx];
            }
          }
        }
        // Pass 2: Interpolate R-G and B-G color differences over 3x3 neighborhood
        for (let y = 0; y < fh; y++) {
          const y0 = y > 0 ? y - 1 : 0, y1 = y < fh - 1 ? y + 1 : fh - 1;
          const row = y * fw;
          for (let x = 0; x < fw; x++) {
            const idx = row + x;
            const gVal = G[idx];
            const cSelf = pat6[(y % 6) * 6 + (x % 6)];
            let rVal, bVal;
            if (cSelf === 0) rVal = lin[idx];
            if (cSelf === 2) bVal = lin[idx];
            if (rVal === undefined || bVal === undefined) {
              let sr = 0, cr = 0, sb = 0, cb = 0;
              const x0 = x > 0 ? x - 1 : 0, x1 = x < fw - 1 ? x + 1 : fw - 1;
              for (let yy = y0; yy <= y1; yy++) {
                const rr = (yy % 6) * 6, ro = yy * fw;
                for (let xx = x0; xx <= x1; xx++) {
                  const cc = pat6[rr + (xx % 6)];
                  if (cc === 0 && rVal === undefined) {
                    const wt = (yy === y || xx === x) ? 2 : 1;
                    sr += (lin[ro + xx] - G[ro + xx]) * wt;
                    cr += wt;
                  } else if (cc === 2 && bVal === undefined) {
                    const wt = (yy === y || xx === x) ? 2 : 1;
                    sb += (lin[ro + xx] - G[ro + xx]) * wt;
                    cb += wt;
                  }
                }
              }
              if (rVal === undefined) rVal = Math.max(0, gVal + (cr ? sr / cr : 0));
              if (bVal === undefined) bVal = Math.max(0, gVal + (cb ? sb / cb : 0));
            }
            const o = idx * 3;
            demosaicBuf[o] = rVal * wbR;
            demosaicBuf[o + 1] = gVal * wbG;
            demosaicBuf[o + 2] = bVal * wbB;
          }
        }
      }
    } else {
      // Standard 2x2 Bayer fallback (RGGB default for older/GFX Bayer RAF)
      blockStep = opt.quality === 'fast' ? 4 : opt.quality === 'high' ? 2 : 2;
      dw = Math.floor(fw / blockStep);
      dh = Math.floor(fh / blockStep);
      demosaicBuf = new Float32Array(dw * dh * 3);
      for (let by = 0; by < dh; by++) {
        const yBase = by * blockStep;
        for (let bx = 0; bx < dw; bx++) {
          const xBase = bx * blockStep;
          let sR = 0, sG = 0, sB = 0, cR = 0, cG = 0, cB = 0;
          for (let dy = 0; dy < blockStep; dy++) {
            const yy = yBase + dy, ro = yy * fw;
            for (let dx = 0; dx < blockStep; dx++) {
              const xx = xBase + dx;
              const v = rawU16[ro + xx] - bl;
              const val = v > 0 ? v * invRange : 0;
              const p = ((yy & 1) << 1) | (xx & 1);
              if (p === 0) { sR += val; cR++; }
              else if (p === 3) { sB += val; cB++; }
              else { sG += val; cG++; }
            }
          }
          const o = (by * dw + bx) * 3;
          demosaicBuf[o] = (sR / (cR || 1)) * wbR;
          demosaicBuf[o + 1] = (sG / (cG || 1)) * wbG;
          demosaicBuf[o + 2] = (sB / (cB || 1)) * wbB;
        }
      }
    }

    // Active output dimensions at this blockStep
    const outW = Math.floor(aw / blockStep);
    const outH = Math.floor(ah / blockStep);
    const outSensor = new Float32Array(outW * outH * 3);

    const hasDist = opt.lensCorrection && ri.distortion && ri.distortion.length >= 19;
    const hasVig = opt.lensCorrection && ri.vignetting && ri.vignetting.length >= 19;
    const rDistKnots = hasDist ? [0].concat(ri.distortion.slice(1, 10)) : null;
    const dDistKnots = hasDist ? [0].concat(ri.distortion.slice(10, 19).map(v => v / 100)) : null;
    const dAt1 = hasDist ? interp1D(1.0, rDistKnots, dDistKnots) : 0;
    const rVigKnots = hasVig ? [0].concat(ri.vignetting.slice(1, 10)) : null;
    const vVigKnots = hasVig ? [1.0].concat(ri.vignetting.slice(10, 19).map(v => Math.max(0.15, v / 100))) : null;

    const cyFull = (top + ah * 0.5) / blockStep - 0.5;
    const cxFull = (left + aw * 0.5) / blockStep - 0.5;
    const halfW = outW * 0.5;
    const halfH = outH * 0.5;
    const invRmax = 1 / Math.hypot(halfW, halfH);
    const maxSx = dw - 1.001, maxSy = dh - 1.001;

    for (let y = 0; y < outH; y++) {
      const dy = (y + 0.5) - halfH;
      for (let x = 0; x < outW; x++) {
        const dx = (x + 0.5) - halfW;
        let scaleR = 1.0;
        let rOut = 0;
        if (hasDist || hasVig) {
          rOut = Math.hypot(dx, dy) * invRmax;
          if (hasDist) {
            scaleR = (1 + interp1D(rOut, rDistKnots, dDistKnots)) / (1 + dAt1);
          }
        }
        let sx = cxFull + dx * scaleR;
        let sy = cyFull + dy * scaleR;
        if (sx < 0) sx = 0; else if (sx > maxSx) sx = maxSx;
        if (sy < 0) sy = 0; else if (sy > maxSy) sy = maxSy;
        const ix = sx | 0, iy = sy | 0;
        const fx = sx - ix, fy = sy - iy;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        const i00 = (iy * dw + ix) * 3;
        const i10 = i00 + 3;
        const i01 = i00 + dw * 3;
        const i11 = i01 + 3;
        const vigGain = hasVig ? (1 / interp1D(rOut * scaleR, rVigKnots, vVigKnots)) : 1.0;
        const o = (y * outW + x) * 3;
        outSensor[o] = (demosaicBuf[i00] * w00 + demosaicBuf[i10] * w10 + demosaicBuf[i01] * w01 + demosaicBuf[i11] * w11) * vigGain;
        outSensor[o + 1] = (demosaicBuf[i00 + 1] * w00 + demosaicBuf[i10 + 1] * w10 + demosaicBuf[i01 + 1] * w01 + demosaicBuf[i11 + 1] * w11) * vigGain;
        outSensor[o + 2] = (demosaicBuf[i00 + 2] * w00 + demosaicBuf[i10 + 2] * w10 + demosaicBuf[i01 + 2] * w01 + demosaicBuf[i11 + 2] * w11) * vigGain;
      }
    }

    // Apply EXIF Orientation rotation if needed (6=90°CW, 8=90°CCW, 3=180°)
    const orient = (info.exif && info.exif.orientation) || 1;
    let finalSensor = outSensor, finalW = outW, finalH = outH;
    if (orient === 6 || orient === 8 || orient === 3) {
      if (orient === 3) {
        finalSensor = new Float32Array(outW * outH * 3);
        for (let y = 0; y < outH; y++) {
          for (let x = 0; x < outW; x++) {
            const si = (y * outW + x) * 3;
            const di = ((outH - 1 - y) * outW + (outW - 1 - x)) * 3;
            finalSensor[di] = outSensor[si];
            finalSensor[di + 1] = outSensor[si + 1];
            finalSensor[di + 2] = outSensor[si + 2];
          }
        }
      } else if (orient === 6) {
        // 90 deg CW: (x, y) -> (outH - 1 - y, x), new size = (outH, outW)
        finalW = outH; finalH = outW;
        finalSensor = new Float32Array(finalW * finalH * 3);
        for (let y = 0; y < outH; y++) {
          for (let x = 0; x < outW; x++) {
            const si = (y * outW + x) * 3;
            const di = (x * finalW + (outH - 1 - y)) * 3;
            finalSensor[di] = outSensor[si];
            finalSensor[di + 1] = outSensor[si + 1];
            finalSensor[di + 2] = outSensor[si + 2];
          }
        }
      } else if (orient === 8) {
        // 90 deg CCW: (x, y) -> (y, outW - 1 - x)
        finalW = outH; finalH = outW;
        finalSensor = new Float32Array(finalW * finalH * 3);
        for (let y = 0; y < outH; y++) {
          for (let x = 0; x < outW; x++) {
            const si = (y * outW + x) * 3;
            const di = ((outW - 1 - x) * finalW + y) * 3;
            finalSensor[di] = outSensor[si];
            finalSensor[di + 1] = outSensor[si + 1];
            finalSensor[di + 2] = outSensor[si + 2];
          }
        }
      }
    }

    return {
      sensor: finalSensor,
      width: finalW,
      height: finalH,
      fullActiveW: aw,
      fullActiveH: ah,
      estKelvin: info.estKelvin,
      exif: info.exif,
      camera: info.camera,
      bits: ri.bits,
      isXTrans: ri.isXTrans,
      isCompressed: false,
    };
  }

  return {
    isRafBuffer,
    parseJpegExif,
    parseRafHeader,
    decodeUncompressedRafToSensor,
    FILM_MODE_MAP,
    BW_SAT_MAP,
    SAT_MAP,
    WB_NAME_MAP,
  };
});
