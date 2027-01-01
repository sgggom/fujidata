/* FUJIFILM X-T5 V3 Studio UI Controller (Single-Screen Adaptive Landscape/Portrait) */
(function () {
  'use strict';

  const byId = id => document.getElementById(id);
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  const FILM_META = [
    { id: 'provia',         short: 'PROVIA',       swatch: '#4a8fe7', mono: false },
    { id: 'velvia',         short: 'Velvia',       swatch: '#d9468f', mono: false },
    { id: 'astia',          short: 'ASTIA',        swatch: '#e879a0', mono: false },
    { id: 'classic_chrome', short: 'C.CHROME',     swatch: '#6b8299', mono: false },
    { id: 'reala_ace',      short: 'REALA ACE',    swatch: '#2db5a3', mono: false },
    { id: 'pro_neg_hi',     short: 'PRO Neg.Hi',   swatch: '#c89b6e', mono: false },
    { id: 'pro_neg_std',    short: 'PRO Neg.Std',  swatch: '#bfa387', mono: false },
    { id: 'classic_neg',    short: 'CLASSIC Neg',  swatch: '#d96b38', mono: false },
    { id: 'nostalgic_neg',  short: 'NOSTALGIC',    swatch: '#d4a24c', mono: false },
    { id: 'eterna',         short: 'ETERNA',       swatch: '#46748c', mono: false },
    { id: 'bleach_bypass',  short: 'BLEACH BYP.',  swatch: '#7d8a96', mono: false },
    { id: 'acros',          short: 'ACROS',        swatch: '#d0d5dd', mono: true },
    { id: 'acros_y',        short: 'ACROS+Ye',     swatch: '#e5c65c', mono: true },
    { id: 'acros_r',        short: 'ACROS+R',      swatch: '#d65c5c', mono: true },
    { id: 'acros_g',        short: 'ACROS+G',      swatch: '#5ab576', mono: true },
    { id: 'bw',             short: 'B&W',          swatch: '#9aa4b4', mono: true },
    { id: 'bw_y',           short: 'B&W+Ye',       swatch: '#cbb363', mono: true },
    { id: 'bw_r',           short: 'B&W+R',        swatch: '#b85c5c', mono: true },
    { id: 'bw_g',           short: 'B&W+G',        swatch: '#589e6d', mono: true },
    { id: 'sepia',          short: 'SEPIA',        swatch: '#9c7853', mono: true },
  ];

  const DEFAULT_TARGET = {
    mode: 'provia', wc: 0, mg: 0, dr: 100, drPriority: 'off', hi: 0, sh: 0, pushPullEv: 0,
    sat: 0, wbKelvin: 5500, wbRefKelvin: 5500, wbShiftR: 0, wbShiftB: 0,
    colorChrome: 'off', colorChromeBlue: 'off', colorSpace: 'srgb',
    selectiveToning: true, applyDefaultRealaCC: true,
    clarity: 0, sharpness: 0, highIsoNR: 0, grainRoughness: 'off', grainSize: 'small',
    smoothSkin: 'off', lmo: false, aspect: 'original', teleConv: 1,
  };

  const PRESETS = {
    neutral: { ...DEFAULT_TARGET },
    classic_cuban: {
      ...DEFAULT_TARGET, mode: 'classic_neg', dr: 400, hi: -2, sh: 1, sat: 4,
      wbKelvin: 5800, wbShiftR: 4, wbShiftB: -5, colorChrome: 'strong', colorChromeBlue: 'weak',
      clarity: -2, sharpness: -2, highIsoNR: -4, grainRoughness: 'strong', grainSize: 'large',
    },
    portra_nn: {
      ...DEFAULT_TARGET, mode: 'nostalgic_neg', dr: 200, hi: -1.5, sh: -1, sat: 1,
      wbKelvin: 5900, wbShiftR: 2, wbShiftB: -3, colorChrome: 'weak',
      grainRoughness: 'weak', grainSize: 'small', smoothSkin: 'weak',
    },
    kodak_chrome: {
      ...DEFAULT_TARGET, mode: 'classic_chrome', dr: 200, hi: -1, sh: 1.5, sat: 2,
      wbKelvin: 5700, wbShiftR: 2, wbShiftB: -4, colorChrome: 'strong', colorChromeBlue: 'weak',
      grainRoughness: 'weak', grainSize: 'small',
    },
    reala_vivid: {
      ...DEFAULT_TARGET, mode: 'reala_ace', dr: 100, hi: -0.5, sh: 0.5, sat: 1,
      colorChrome: 'strong', colorChromeBlue: 'strong', sharpness: 1,
    },
    acros_darkroom: {
      ...DEFAULT_TARGET, mode: 'acros_r', wc: 4, mg: 0, hi: 1, sh: 2,
      clarity: 3, sharpness: 2, grainRoughness: 'strong', grainSize: 'large',
    },
    eterna_cinema: {
      ...DEFAULT_TARGET, mode: 'eterna', dr: 200, hi: -2, sh: -1, sat: -1,
      clarity: -3, sharpness: -2, grainRoughness: 'weak', grainSize: 'large', aspect: '16:9',
    },
    drp_strong: {
      ...DEFAULT_TARGET, mode: 'provia', drPriority: 'strong', colorChrome: 'weak',
    },
  };

  let ISP = null;
  let rafId = 0;
  let hasLocalApi = false;

  const state = {
    fileName: '',
    fileArrayBuffer: null,
    isRafFile: false,
    rafParsed: null,
    rafCompressed: false,
    rafEmbeddedFallback: false,
    exif: null,
    detectedType: null,
    activeSourceType: null,
    overrideExifSource: false,
    fullImgBitmap: null,
    origW: 0, origH: 0,
    prevW: 0, prevH: 0,
    prevOrigRgba: null,
    sensorFloat32: null,
    lastOut: null,
    target: { ...DEFAULT_TARGET },
    srcCfg: {
      mode: 'provia', dr: 100, drPriority: 'off', hi: 0, sh: 0, sat: 0,
      colorChrome: 'off', colorChromeBlue: 'off', colorSpace: 'srgb',
      otherMode: 'neutral', otherFlatStrength: 55,
      rafQuality: 'fast', rafLensCorr: true, rafDrHeadroom: true,
    },
    viewMode: 'split',
    zoomMode: 'fit',
    splitPct: 50,
    spaceHolding: false,
    popoverOpen: false,
    activeTab: 'film',
  };

  // =========================================================================
  // Boot & Static Builders
  // =========================================================================
  async function boot() {
    buildFilmChips();
    wireStaticEvents();
    drawWbPad(0, 0);
    drawMonoPad(0, 0);

    try {
      let fw = null;
      const staticResp = await fetch('./data/xt5-432-firmware.json');
      if (staticResp.ok) {
        fw = await staticResp.json();
      } else {
        const apiResp = await fetch('./api/firmware');
        if (!apiResp.ok) throw new Error('HTTP ' + apiResp.status);
        fw = await apiResp.json();
      }
      ISP = window.XT5ISP.createEngine(fw.db, fw.ext, fw.drp);
      byId('engineLed').classList.add('ready');
      populateSourceModes();
      drawToneCurve();
      updateAllLabels();
    } catch (e) {
      byId('sourceSummary').textContent = '固件加载失败：' + e.message;
      return;
    }

    // Only probe local Node API on localhost/127.0.0.1 (avoids 404 console noise on static GitHub Pages)
    const isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
    if (isLocalHost) {
      try {
        const hResp = await fetch('./api/health');
        const ct = hResp.headers.get('content-type') || '';
        if (hResp.ok && ct.includes('json')) {
          const hData = await hResp.json();
          hasLocalApi = Boolean(hData && hData.ok);
        }
      } catch (_) {}
    }

    if (hasLocalApi) {
      try {
        const sResp = await fetch('./api/samples');
        const { samples } = await sResp.json();
        if (samples && samples.length) {
          const sel = byId('sampleSelect');
          const groups = new Map();
          for (const item of samples) {
            if (!groups.has(item.group)) groups.set(item.group, []);
            groups.get(item.group).push(item);
          }
          for (const [grp, items] of groups) {
            const og = document.createElement('optgroup');
            og.label = grp;
            for (const it of items) {
              const opt = document.createElement('option');
              opt.value = it.id;
              opt.textContent = it.label;
              og.appendChild(opt);
            }
            sel.appendChild(og);
          }
          sel.hidden = false;
          if (samples.some(s => s.id === 'DSCF0287.RAF')) byId('btnLoadQuickRaf').hidden = false;
          if (samples.some(s => s.id === 'new/DSCF0298.JPG')) byId('btnLoadQuickJpg').hidden = false;
        }
      } catch (_) {}
    }
  }

  function buildFilmChips() {
    const colorWrap = byId('filmGridColor');
    const monoWrap = byId('filmGridMono');
    colorWrap.replaceChildren();
    monoWrap.replaceChildren();
    for (const fm of FILM_META) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'film-chip' + (fm.id === state.target.mode ? ' active' : '');
      btn.dataset.mode = fm.id;
      btn.innerHTML = `<span class="film-swatch" style="background:${fm.swatch}"></span><span class="film-name">${fm.short}</span>`;
      btn.onclick = () => {
        state.target.mode = fm.id;
        syncFilmChipActive();
        scheduleRender();
      };
      (fm.mono ? monoWrap : colorWrap).appendChild(btn);
    }
  }

  function populateSourceModes() {
    const sel = byId('srcMode');
    sel.replaceChildren();
    for (const fm of FILM_META) {
      const opt = document.createElement('option');
      opt.value = fm.id;
      opt.textContent = ISP.db.profiles[fm.id].name + (fm.mono ? ' (黑白)' : '');
      sel.appendChild(opt);
    }
  }

  function syncFilmChipActive() {
    document.querySelectorAll('.film-chip').forEach(el => {
      el.classList.toggle('active', el.dataset.mode === state.target.mode);
    });
  }

  function switchTab(tabId) {
    state.activeTab = tabId;
    document.querySelectorAll('.insp-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + tabId));
    if (tabId === 'recipe' && state.lastOut) {
      requestAnimationFrame(() => drawHistograms(state.lastOut.data));
    } else if (tabId === 'film') {
      requestAnimationFrame(() => drawToneCurve());
    }
  }

  function setBusy(on, text) {
    byId('busyOverlay').hidden = !on;
    if (text) byId('busyText').textContent = text;
  }

  // =========================================================================
  // Photo Loading: All 4 Input Formats
  // =========================================================================
  async function loadPhotoBuffer(arrayBuffer, fileName) {
    if (!ISP) return;
    setBusy(true, `正在解析 ${fileName}...`);
    await new Promise(r => setTimeout(r, 20));

    try {
      state.fileName = fileName;
      state.fileArrayBuffer = arrayBuffer;
      state.overrideExifSource = false;
      state.rafParsed = null;
      state.rafCompressed = false;
      state.rafEmbeddedFallback = false;
      state.fullImgBitmap = null;

      const isRaf = window.XT5ExifRaf.isRafBuffer(arrayBuffer) || /\.raf$/i.test(fileName);
      state.isRafFile = isRaf;

      if (isRaf) {
        await ingestRaf(arrayBuffer);
      } else {
        await ingestRasterImage(arrayBuffer);
      }

      byId('emptyState').hidden = true;
      byId('canvasScroll').hidden = false;
      byId('splitLabels').hidden = false;
      byId('splitBar').hidden = state.viewMode !== 'split';
      byId('btnOpenExport').disabled = false;
      byId('btnToggleSourceCfg').hidden = false;

      updateSourceUI();
      syncControlsFromTarget();
      scheduleRender();
    } catch (err) {
      console.error(err);
      alert('导入照片失败：' + (err.message || err));
    } finally {
      setBusy(false);
    }
  }

  async function ingestRaf(arrayBuffer) {
    let parsed = null;
    try { parsed = window.XT5ExifRaf.parseRafHeader(arrayBuffer); } catch (_) {}
    state.rafParsed = parsed;
    state.exif = parsed ? parsed.exif : null;
    state.detectedType = 'raf';
    state.activeSourceType = 'raf';
    state.popoverOpen = false;

    await decodeRafIntoState();
    if (state.rafEmbeddedFallback) {
      // Static web fallback for lossless-compressed RAF: already decoded embedded Fuji JPEG + EXIF
      return;
    }
    applyExifToTarget(state.exif, state.target.wbRefKelvin);

    const refOut = ISP.renderFromSensor(state.sensorFloat32, state.prevW, state.prevH, {
      ...state.target, isRaf: true, rafDrHeadroom: state.srcCfg.rafDrHeadroom,
    });
    state.prevOrigRgba = refOut.data;
  }

  async function decodeRafIntoState() {
    const ab = state.fileArrayBuffer;
    const parsed = state.rafParsed;
    const isUncompressed = parsed && !parsed.rawInfo.isCompressed && parsed.rawInfo.fullW > 0;

    if (isUncompressed) {
      setBusy(true, `正在解码 14-bit ${parsed.rawInfo.isXTrans ? 'X-Trans' : 'Bayer'} RAF...`);
      await new Promise(r => setTimeout(r, 20));
      const dec = window.XT5ExifRaf.decodeUncompressedRafToSensor(ab, parsed, {
        quality: state.srcCfg.rafQuality,
        lensCorrection: state.srcCfg.rafLensCorr,
      });
      state.rafCompressed = false;
      state.rafEmbeddedFallback = false;
      state.sensorFloat32 = dec.sensor;
      state.prevW = dec.width;
      state.prevH = dec.height;
      state.origW = dec.fullActiveW;
      state.origH = dec.fullActiveH;
      state.target.wbRefKelvin = dec.estKelvin || 5500;
    } else if (hasLocalApi) {
      setBusy(true, '检测到压缩 RAF，正在通过 CoreImage RAW 解码...');
      const maxDim = state.srcCfg.rafQuality === 'high' ? 2200 : 1280;
      const ext = (state.fileName.match(/\.[^.]+$/) || ['.RAF'])[0];
      const resp = await fetch(`./api/decode-raf?maxDim=${maxDim}&ext=${encodeURIComponent(ext)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: ab,
      });
      if (!resp.ok) throw new Error('压缩 RAF 解码失败：' + await resp.text());
      state.rafCompressed = true;
      state.rafEmbeddedFallback = false;
      state.prevW = Number(resp.headers.get('X-Width'));
      state.prevH = Number(resp.headers.get('X-Height'));
      state.origW = Number(resp.headers.get('X-Native-Width')) || state.prevW;
      state.origH = Number(resp.headers.get('X-Native-Height')) || state.prevH;
      const tempK = Number(resp.headers.get('X-Neutral-Temp')) || 5500;
      state.target.wbRefKelvin = clamp(Math.round(tempK / 50) * 50, 2500, 10000);
      state.sensorFloat32 = new Float32Array(await resp.arrayBuffer());
    } else if (parsed && parsed.embeddedJpegBuf) {
      // Static browser mode (e.g. GitHub Pages): cleanly fall back to RAF's embedded high-res Fuji JPEG + EXIF
      setBusy(true, '压缩 RAF 网页模式：正在提取内嵌富士原片与 EXIF 进行 V3 反推...');
      await new Promise(r => setTimeout(r, 20));
      state.rafCompressed = true;
      state.rafEmbeddedFallback = true;
      state.isRafFile = false;
      await ingestRasterImage(parsed.embeddedJpegBuf);
      state.isRafFile = true;
      state.activeSourceType = 'raf';
    } else {
      throw new Error('纯网页模式仅支持未压缩 14-bit RAF 或含内嵌预览的压缩 RAF；完整压缩 RAF 线性解码请在本地运行 node server.cjs');
    }
  }

  async function ingestRasterImage(arrayBuffer) {
    const exif = window.XT5ExifRaf.parseJpegExif(arrayBuffer);
    state.exif = exif;

    const blob = new Blob([arrayBuffer]);
    const url = URL.createObjectURL(blob);
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('无法解码图片文件'));
      im.src = url;
    });
    URL.revokeObjectURL(url);

    state.fullImgBitmap = img;
    state.origW = img.naturalWidth;
    state.origH = img.naturalHeight;

    const maxEdge = 1100;
    const scale = Math.max(img.naturalWidth, img.naturalHeight) > maxEdge
      ? maxEdge / Math.max(img.naturalWidth, img.naturalHeight) : 1;
    state.prevW = Math.max(1, Math.round(img.naturalWidth * scale));
    state.prevH = Math.max(1, Math.round(img.naturalHeight * scale));

    const cv = document.createElement('canvas');
    cv.width = state.prevW; cv.height = state.prevH;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0, state.prevW, state.prevH);
    state.prevOrigRgba = ctx.getImageData(0, 0, state.prevW, state.prevH).data;

    if (exif.isFuji && exif.hasMakerNotes && exif.mode) {
      state.detectedType = 'fuji_exif';
      state.activeSourceType = 'fuji_exif';
      populateSrcCfgFromExif(exif);
      applyExifToTarget(exif, exif.wbKelvin || 5500);
      state.popoverOpen = false;
    } else if (exif.isFuji) {
      state.detectedType = 'fuji_manual';
      state.activeSourceType = 'fuji_manual';
      Object.assign(state.srcCfg, {
        mode: exif.mode || 'provia', dr: exif.dr || 100, drPriority: exif.drPriority || 'off',
        hi: exif.hi ?? 0, sh: exif.sh ?? 0, sat: exif.sat ?? 0,
        colorChrome: exif.colorChrome || 'off', colorChromeBlue: exif.colorChromeBlue || 'off',
        colorSpace: exif.colorSpace || 'srgb',
      });
      state.target = { ...DEFAULT_TARGET, colorSpace: exif.colorSpace || 'srgb' };
      state.popoverOpen = true;
    } else {
      state.detectedType = 'other_jpg';
      state.activeSourceType = 'other_jpg';
      const stats = ISP.analyzeNonFujiContrast(state.prevOrigRgba);
      Object.assign(state.srcCfg, {
        mode: 'provia', dr: 100, drPriority: 'off', hi: 0, sh: 0, sat: 0,
        colorChrome: 'off', colorChromeBlue: 'off',
        otherFlatStrength: stats.amount,
        colorSpace: exif.colorSpace || 'srgb',
      });
      state.target = { ...DEFAULT_TARGET };
      state.popoverOpen = false;
    }

    syncSrcCfgControls();
    recomputeSensorFromPreviewRgba();
  }

  function populateSrcCfgFromExif(ex) {
    state.srcCfg.mode = ex.mode || 'provia';
    state.srcCfg.dr = ex.dr || 100;
    state.srcCfg.drPriority = ex.drPriority || 'off';
    state.srcCfg.hi = ex.hi ?? 0;
    state.srcCfg.sh = ex.sh ?? 0;
    state.srcCfg.sat = ex.sat ?? 0;
    state.srcCfg.colorChrome = ex.colorChrome || 'off';
    state.srcCfg.colorChromeBlue = ex.colorChromeBlue || 'off';
    state.srcCfg.colorSpace = ex.colorSpace || 'srgb';
  }

  function applyExifToTarget(ex, refK) {
    const k = clamp(Math.round((refK || (ex && ex.wbKelvin) || 5500) / 50) * 50, 2500, 10000);
    state.target = {
      ...DEFAULT_TARGET,
      mode: (ex && ex.mode && ISP.db.profiles[ex.mode]) ? ex.mode : 'provia',
      dr: (ex && ex.dr) ? ex.dr : 100,
      drPriority: (ex && ex.drPriority) ? ex.drPriority : 'off',
      hi: (ex && ex.hi != null) ? ex.hi : 0,
      sh: (ex && ex.sh != null) ? ex.sh : 0,
      sat: (ex && ex.sat != null) ? ex.sat : 0,
      wc: (ex && ex.wc != null) ? ex.wc : 0,
      mg: (ex && ex.mg != null) ? ex.mg : 0,
      colorChrome: (ex && ex.colorChrome) ? ex.colorChrome : 'off',
      colorChromeBlue: (ex && ex.colorChromeBlue) ? ex.colorChromeBlue : 'off',
      colorSpace: (ex && ex.colorSpace) ? ex.colorSpace : 'srgb',
      wbKelvin: k,
      wbRefKelvin: k,
      wbShiftR: 0,
      wbShiftB: 0,
      clarity: state.isRafFile && ex && ex.clarity != null ? ex.clarity : 0,
      sharpness: state.isRafFile && ex && ex.sharpness != null ? ex.sharpness : 0,
      grainRoughness: state.isRafFile && ex && ex.grainRoughness ? ex.grainRoughness : 'off',
      grainSize: state.isRafFile && ex && ex.grainSize ? ex.grainSize : 'small',
    };
  }

  function recomputeSensorFromPreviewRgba() {
    if (!state.prevOrigRgba || state.isRafFile) return;
    state.sensorFloat32 = ISP.invertRgbaToSensor(state.prevOrigRgba, state.prevW, state.prevH, {
      sourceType: state.activeSourceType,
      mode: state.srcCfg.mode, dr: state.srcCfg.dr, drPriority: state.srcCfg.drPriority,
      hi: state.srcCfg.hi, sh: state.srcCfg.sh, sat: state.srcCfg.sat,
      colorChrome: state.srcCfg.colorChrome, colorChromeBlue: state.srcCfg.colorChromeBlue,
      colorSpace: state.srcCfg.colorSpace, otherMode: state.srcCfg.otherMode,
      otherFlatStrength: state.srcCfg.otherFlatStrength,
    });
  }

  // =========================================================================
  // Source Bar & Floating Calibration Popover Sync
  // =========================================================================
  function fmtSigned(v, dec) {
    if (v == null || !Number.isFinite(v)) return '—';
    const s = dec ? Number(v).toFixed(dec) : String(v);
    return (v > 0 ? '+' : '') + s;
  }

  function buildMetaChips(ex) {
    const chips = [];
    if (state.fileName) chips.push({ text: `${state.origW}×${state.origH}` });
    if (!ex) return chips;
    if (ex.model || ex.make) chips.push({ text: [ex.make, ex.model].filter(Boolean).join(' '), hi: true });
    if (ex.mode && ISP.db.profiles[ex.mode]) chips.push({ text: `原片 ${ISP.db.profiles[ex.mode].name}`, hi: true });
    if (ex.hi != null || ex.sh != null || ex.sat != null) {
      chips.push({ text: `H${fmtSigned(ex.hi, 1)} S${fmtSigned(ex.sh, 1)} C${fmtSigned(ex.sat)}`, hi: true });
    }
    if (ex.dr) chips.push({ text: `DR${ex.dr}%` });
    if (ex.drPriority && ex.drPriority !== 'off') chips.push({ text: `DR-P ${ex.drPriority}` });
    if (ex.colorChrome && ex.colorChrome !== 'off') chips.push({ text: `CC ${ex.colorChrome}` });
    if (ex.colorChromeBlue && ex.colorChromeBlue !== 'off') chips.push({ text: `FXB ${ex.colorChromeBlue}` });
    if (ex.wbName) chips.push({ text: `WB ${ex.wbName}` });
    if (ex.wbShiftR || ex.wbShiftB) chips.push({ text: `Shift R${fmtSigned(ex.wbShiftR)} B${fmtSigned(ex.wbShiftB)}` });
    chips.push({ text: ex.colorSpace === 'adobe_rgb' ? 'Adobe RGB' : (ex.iccName || 'sRGB'), hi: ex.colorSpace === 'adobe_rgb' });
    if (ex.lens) chips.push({ text: ex.lens });
    const shot = [];
    if (ex.focalLength) shot.push(`${+ex.focalLength.toFixed(0)}mm`);
    if (ex.aperture) shot.push(`f/${+ex.aperture.toFixed(1)}`);
    if (ex.shutter) shot.push(ex.shutter < 0.25 ? `1/${Math.round(1 / ex.shutter)}s` : `${+ex.shutter.toFixed(2)}s`);
    if (ex.iso) shot.push(`ISO ${ex.iso}`);
    if (shot.length) chips.push({ text: shot.join(' · ') });
    return chips;
  }

  function renderChips(container, chips) {
    container.replaceChildren();
    for (const c of chips) {
      const span = document.createElement('span');
      span.className = 'meta-chip' + (c.hi ? ' hi' : '');
      span.textContent = c.text;
      container.appendChild(span);
    }
  }

  function updateSourceUI() {
    const t = state.activeSourceType;
    document.querySelectorAll('.src-pill').forEach(btn => {
      const k = btn.dataset.src;
      btn.classList.toggle('active', k === t);
      if (state.fileName) {
        if (state.isRafFile) btn.disabled = k !== 'raf';
        else btn.disabled = k === 'raf' || (k === 'fuji_exif' && !(state.exif && state.exif.hasMakerNotes));
      } else {
        btn.disabled = true;
      }
    });

    const sum = byId('sourceSummary');
    const ex = state.exif;
    const allChips = buildMetaChips(ex);
    if (t === 'raf') {
      const p = state.rafParsed;
      const modeLabel = ex && ex.mode && ISP.db.profiles[ex.mode] ? ISP.db.profiles[ex.mode].name : 'RAW';
      const fmtTag = state.rafEmbeddedFallback
        ? '压缩RAF(内嵌原片+EXIF V3反推)'
        : (state.rafCompressed ? '压缩RAF(CoreImage线性)' : `14-bit ${p && p.rawInfo.isXTrans ? 'X-Trans' : 'Bayer'}`);
      sum.innerHTML = `<strong>${state.fileName}</strong> · ${fmtTag} · ${state.origW}×${state.origH} · ${modeLabel} · ${state.target.wbRefKelvin}K`;
      byId('popTitle').textContent = 'RAF 原始传感器解码设置';
      if (p && p.rawInfo.wbGrb) allChips.push({ text: `RAW WB G:${p.rawInfo.wbGrb[0]} R:${p.rawInfo.wbGrb[1]} B:${p.rawInfo.wbGrb[2]}` });
      allChips.push({ text: `估算色温 ${state.target.wbRefKelvin}K` });
      renderChips(byId('rafMetaLine'), allChips);
    } else if (t === 'fuji_exif') {
      const mName = ex && ex.mode && ISP.db.profiles[ex.mode] ? ISP.db.profiles[ex.mode].name : 'PROVIA';
      sum.innerHTML = `<strong>${state.fileName}</strong> · 富士 EXIF：<strong>${mName}</strong> (H${fmtSigned(ex.hi, 1)} S${fmtSigned(ex.sh, 1)} C${fmtSigned(ex.sat)} DR${ex.dr || 100})`;
      byId('popTitle').textContent = state.overrideExifSource ? '手动覆写富士原片反推' : '富士 EXIF 自动识别信息';
      renderChips(byId('exifChips'), allChips);
    } else if (t === 'fuji_manual') {
      const mName = ISP.db.profiles[state.srcCfg.mode]?.name || 'PROVIA';
      sum.innerHTML = `<strong>${state.fileName}</strong> · 无 EXIF 手动基准：<strong>${mName}</strong> (H${fmtSigned(state.srcCfg.hi, 1)} S${fmtSigned(state.srcCfg.sh, 1)} C${fmtSigned(state.srcCfg.sat)} DR${state.srcCfg.dr})`;
      byId('popTitle').textContent = '富士 JPG（无 EXIF）原片反推校准';
    } else if (t === 'other_jpg') {
      const cam = ex && (ex.model || ex.make) ? `${ex.make} ${ex.model}`.trim() : '无 EXIF';
      const mLabel = { neutral: '标准中性 sRGB', adaptive: `自适应灰片 ${state.srcCfg.otherFlatStrength}%`, linear: '线性直入' }[state.srcCfg.otherMode];
      sum.innerHTML = `<strong>${state.fileName}</strong> · ${cam} · <strong>${mLabel}</strong>`;
      byId('popTitle').textContent = '其他 JPG 输入映射策略';
      renderChips(byId('otherMetaLine'), allChips);
      byId('otherFlatWrap').hidden = state.srcCfg.otherMode !== 'adaptive';
    }

    renderChips(byId('tabExifChips'), allChips);

    byId('btnToggleSourceCfg').classList.toggle('open', state.popoverOpen);
    byId('sourcePopover').hidden = !state.popoverOpen;
    byId('srcPaneRaf').hidden = t !== 'raf';
    byId('srcPaneFujiExif').hidden = t !== 'fuji_exif' || state.overrideExifSource;
    byId('srcPaneFujiManual').hidden = !(t === 'fuji_manual' || (t === 'fuji_exif' && state.overrideExifSource));
    byId('srcPaneOther').hidden = t !== 'other_jpg';
  }

  function syncSrcCfgControls() {
    const c = state.srcCfg;
    byId('srcMode').value = c.mode;
    byId('srcDr').value = String(c.dr);
    byId('srcHi').value = c.hi;
    byId('srcSh').value = c.sh;
    byId('srcSat').value = c.sat;
    byId('srcCc').value = c.colorChrome;
    byId('srcFxb').value = c.colorChromeBlue;
    byId('srcCs').value = c.colorSpace;
    byId('lblSrcHi').textContent = fmtSigned(c.hi, 1);
    byId('lblSrcSh').textContent = fmtSigned(c.sh, 1);
    byId('lblSrcSat').textContent = fmtSigned(c.sat);

    byId('otherMode').value = c.otherMode;
    byId('otherFlat').value = c.otherFlatStrength;
    byId('lblOtherFlat').textContent = c.otherFlatStrength + '%';
    byId('otherCs').value = c.colorSpace;
    byId('otherFlatWrap').hidden = c.otherMode !== 'adaptive';

    byId('rafQuality').value = c.rafQuality;
    byId('rafLensCorr').checked = c.rafLensCorr;
    byId('rafDrHeadroom').checked = c.rafDrHeadroom;
  }

  // =========================================================================
  // Target Controls Sync, Labels & Modified Dots
  // =========================================================================
  function setSegActive(containerId, attr, value) {
    document.querySelectorAll(`#${containerId} button`).forEach(b => {
      b.classList.toggle('active', String(b.dataset[attr]) === String(value));
    });
  }

  function syncControlsFromTarget() {
    const t = state.target;
    syncFilmChipActive();
    byId('ctrlWc').value = t.wc;
    byId('ctrlMg').value = t.mg;
    byId('ctrlHi').value = t.hi;
    byId('ctrlSh').value = t.sh;
    byId('ctrlEv').value = t.pushPullEv;
    byId('ctrlWbK').value = t.wbKelvin;
    byId('ctrlWbR').value = t.wbShiftR;
    byId('ctrlWbB').value = t.wbShiftB;
    byId('ctrlSat').value = t.sat;
    byId('ctrlSelTone').checked = t.selectiveToning;
    byId('ctrlRealaCC').checked = t.applyDefaultRealaCC;
    byId('ctrlClarity').value = t.clarity;
    byId('ctrlSharp').value = t.sharpness;
    byId('ctrlNr').value = t.highIsoNR;
    byId('ctrlLmo').checked = t.lmo;

    setSegActive('drSeg', 'dr', t.dr);
    setSegActive('drpSeg', 'drp', t.drPriority);
    setSegActive('ccSeg', 'cc', t.colorChrome);
    setSegActive('fxbSeg', 'fxb', t.colorChromeBlue);
    setSegActive('csSeg', 'cs', t.colorSpace);
    setSegActive('grainRSeg', 'gr', t.grainRoughness);
    setSegActive('grainSSeg', 'gs', t.grainSize);
    setSegActive('skinSeg', 'sk', t.smoothSkin);
    setSegActive('aspectSeg', 'aspect', t.aspect);
    setSegActive('teleSeg', 'tele', t.teleConv);

    updateWbPresetActive();
    updateAllLabels();
  }

  function updateWbPresetActive() {
    const t = state.target;
    document.querySelectorAll('#wbPresets button').forEach(b => {
      const v = b.dataset.wb;
      const match = v === 'shot'
        ? Math.abs(t.wbKelvin - t.wbRefKelvin) < 25
        : Math.abs(t.wbKelvin - Number(v)) < 25 && Math.abs(Number(v) - t.wbRefKelvin) >= 25;
      b.classList.toggle('active', match);
    });
  }

  function updateAllLabels() {
    if (!ISP) return;
    const t = state.target;
    const prof = ISP.db.profiles[t.mode];
    const drpOn = t.drPriority !== 'off';
    const isMonoTone = ISP.MONO_TONE_MODES.has(t.mode);

    byId('lblActiveMode').textContent = prof.name;
    byId('lblRightTag').textContent = prof.name;
    byId('monoBlock').hidden = !isMonoTone;
    byId('lblWc').textContent = fmtSigned(t.wc);
    byId('lblMg').textContent = fmtSigned(t.mg);

    byId('drpLockTag').hidden = !drpOn;
    byId('drCtrlWrap').classList.toggle('disabled', drpOn);
    byId('hiCtrlWrap').classList.toggle('disabled', drpOn);
    byId('shCtrlWrap').classList.toggle('disabled', drpOn);
    byId('lblHi').textContent = fmtSigned(t.hi, 1);
    byId('lblSh').textContent = fmtSigned(t.sh, 1);
    byId('lblEv').textContent = fmtSigned(t.pushPullEv, 1) + ' EV';

    byId('lblWbK').textContent = `${t.wbKelvin} K` + (Math.abs(t.wbKelvin - t.wbRefKelvin) < 25 ? ' · 原片' : '');
    byId('lblWbR').textContent = fmtSigned(t.wbShiftR);
    byId('lblWbB').textContent = fmtSigned(t.wbShiftB);
    byId('lblSat').textContent = fmtSigned(t.sat);
    byId('lblClarity').textContent = fmtSigned(t.clarity);
    byId('lblSharp').textContent = fmtSigned(t.sharpness);
    byId('lblNr').textContent = fmtSigned(t.highIsoNR);

    // Tab activity indicator dots
    const modFilm = t.mode !== 'provia' || t.dr !== 100 || drpOn || t.hi !== 0 || t.sh !== 0 || t.pushPullEv !== 0 || t.sat !== 0 || t.wc !== 0 || t.mg !== 0;
    const modWb = Math.abs(t.wbKelvin - t.wbRefKelvin) >= 25 || t.wbShiftR !== 0 || t.wbShiftB !== 0 || t.colorChrome !== 'off' || t.colorChromeBlue !== 'off' || t.colorSpace !== 'srgb';
    const modDetail = t.clarity !== 0 || t.sharpness !== 0 || t.highIsoNR !== 0 || t.grainRoughness !== 'off' || t.smoothSkin !== 'off' || t.lmo || t.aspect !== 'original' || t.teleConv !== 1;
    byId('dotFilm').hidden = !modFilm;
    byId('dotWb').hidden = !modWb;
    byId('dotDetail').hidden = !modDetail;

    drawWbPad(t.wbShiftR, t.wbShiftB);
    if (isMonoTone) drawMonoPad(t.wc, t.mg);
    drawToneCurve();

    const drStr = drpOn ? `DR-P ${t.drPriority}` : `DR${t.dr}%`;
    byId('curvePill').textContent = drpOn ? `DRP-${t.drPriority}` : `DR${t.dr} H${fmtSigned(t.hi, 1)} S${fmtSigned(t.sh, 1)}`;
    byId('recipeText').textContent =
      `Film Sim : ${prof.name}${isMonoTone ? ` (WC${fmtSigned(t.wc)}/MG${fmtSigned(t.mg)})` : ''}\n` +
      `Dynamic  : ${drStr} | Hi ${fmtSigned(t.hi, 1)} | Sh ${fmtSigned(t.sh, 1)} | EV ${fmtSigned(t.pushPullEv, 1)}\n` +
      `Color/WB : Color ${fmtSigned(t.sat)} | ${t.wbKelvin}K (R${fmtSigned(t.wbShiftR)}, B${fmtSigned(t.wbShiftB)})\n` +
      `Chrome   : CC ${t.colorChrome} | FXB ${t.colorChromeBlue} | ${t.colorSpace.toUpperCase()}\n` +
      `Detail   : Clarity ${fmtSigned(t.clarity)} | Sharp ${fmtSigned(t.sharpness)} | NR ${fmtSigned(t.highIsoNR)}\n` +
      `Texture  : Grain ${t.grainRoughness}/${t.grainSize} | Skin ${t.smoothSkin} | LMO ${t.lmo ? 'On' : 'Off'}\n` +
      `Framing  : ${t.aspect} | Tele ${t.teleConv}×`;
  }

  function runRender() {
    rafId = 0;
    updateAllLabels();
    if (!state.sensorFloat32 || !ISP) return;
    const t0 = performance.now();
    state.lastOut = ISP.renderFromSensor(state.sensorFloat32, state.prevW, state.prevH, {
      ...state.target,
      isRaf: state.isRafFile && !state.rafEmbeddedFallback,
      rafDrHeadroom: state.srcCfg.rafDrHeadroom,
    });
    const dt = performance.now() - t0;
    byId('perfPill').textContent = `${dt.toFixed(0)} ms`;
    byId('dimFooter').textContent = `${state.lastOut.width}×${state.lastOut.height} (原 ${state.origW}×${state.origH})`;
    paintViewport();
    drawHistograms(state.lastOut.data);
  }

  function scheduleRender() {
    if (!rafId) rafId = requestAnimationFrame(runRender);
  }

  // =========================================================================
  // Canvas Viewport & Telemetry Drawing
  // =========================================================================
  function paintViewport() {
    if (!state.lastOut || !state.prevOrigRgba) return;
    const cv = byId('previewCanvas');
    const scroll = byId('canvasScroll');
    const { data: out, width: ow, height: oh } = state.lastOut;
    const sw = state.prevW, sh = state.prevH;

    const offIn = document.createElement('canvas');
    offIn.width = sw; offIn.height = sh;
    offIn.getContext('2d').putImageData(new ImageData(state.prevOrigRgba, sw, sh), 0, 0);

    const offOut = document.createElement('canvas');
    offOut.width = ow; offOut.height = oh;
    offOut.getContext('2d').putImageData(new ImageData(out, ow, oh), 0, 0);

    const mode = state.spaceHolding ? 'before' : state.viewMode;
    byId('splitBar').hidden = mode !== 'split';
    cv.width = ow; cv.height = oh;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, ow, oh);

    if (mode === 'result') {
      ctx.drawImage(offOut, 0, 0);
      byId('lblLeftTag').hidden = true;
      byId('lblRightTag').hidden = false;
    } else if (mode === 'before') {
      ctx.drawImage(offIn, 0, 0, sw, sh, 0, 0, ow, oh);
      byId('lblLeftTag').hidden = false;
      byId('lblRightTag').hidden = true;
    } else if (mode === 'side') {
      const half = Math.floor(ow / 2);
      const fitH = Math.round(half * (oh / ow));
      const yOff = Math.floor((oh - fitH) / 2);
      ctx.fillStyle = '#07080b';
      ctx.fillRect(0, 0, ow, oh);
      ctx.drawImage(offIn, 0, 0, sw, sh, 0, yOff, half - 1, fitH);
      ctx.drawImage(offOut, 0, 0, ow, oh, half + 1, yOff, half - 1, fitH);
      byId('lblLeftTag').hidden = false;
      byId('lblRightTag').hidden = false;
    } else if (mode === 'diff' && ow === sw && oh === sh) {
      const diff = new Uint8ClampedArray(out.length);
      for (let i = 0; i < out.length; i += 4) {
        diff[i] = Math.min(255, Math.abs(out[i] - state.prevOrigRgba[i]) * 4);
        diff[i + 1] = Math.min(255, Math.abs(out[i + 1] - state.prevOrigRgba[i + 1]) * 4);
        diff[i + 2] = Math.min(255, Math.abs(out[i + 2] - state.prevOrigRgba[i + 2]) * 4);
        diff[i + 3] = 255;
      }
      ctx.putImageData(new ImageData(diff, ow, oh), 0, 0);
      byId('lblLeftTag').hidden = true;
      byId('lblRightTag').hidden = false;
    } else {
      const sx = (state.splitPct / 100) * ow;
      ctx.drawImage(offIn, 0, 0, sw, sh, 0, 0, ow, oh);
      ctx.save();
      ctx.beginPath(); ctx.rect(sx, 0, ow - sx, oh); ctx.clip();
      ctx.drawImage(offOut, 0, 0);
      ctx.restore();
      // Precision optical split line + center grip circle
      const lw = Math.max(1.5, ow / 560);
      ctx.strokeStyle = 'rgba(255,255,255,0.88)';
      ctx.lineWidth = lw;
      ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, oh); ctx.stroke();
      const rGrip = Math.max(10, ow / 68);
      const cy = oh * 0.5;
      ctx.fillStyle = 'rgba(14, 17, 22, 0.82)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = lw;
      ctx.beginPath(); ctx.arc(sx, cy, rGrip, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      // Tiny left/right chevrons inside grip
      const d = rGrip * 0.34;
      ctx.beginPath();
      ctx.moveTo(sx - d * 0.6, cy - d); ctx.lineTo(sx - d * 1.4, cy); ctx.lineTo(sx - d * 0.6, cy + d);
      ctx.moveTo(sx + d * 0.6, cy - d); ctx.lineTo(sx + d * 1.4, cy); ctx.lineTo(sx + d * 0.6, cy + d);
      ctx.stroke();

      byId('lblLeftTag').hidden = false;
      byId('lblRightTag').hidden = false;
    }

    if (state.zoomMode === 'fit') {
      scroll.classList.remove('zoomed');
      cv.style.width = ''; cv.style.height = '';
    } else {
      scroll.classList.add('zoomed');
      const mult = state.zoomMode === '200' ? 2 : 1;
      cv.style.width = (ow * mult) + 'px';
      cv.style.height = (oh * mult) + 'px';
    }
  }

  function drawHistograms(rgba) {
    const hr = new Uint32Array(64), hg = new Uint32Array(64), hb = new Uint32Array(64), hl = new Uint32Array(64);
    let hiClip = 0, loClip = 0, total = rgba.length / 4;
    for (let i = 0; i < rgba.length; i += 4) {
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      hr[r >> 2]++; hg[g >> 2]++; hb[b >> 2]++;
      const lum = Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b));
      hl[lum >> 2]++;
      if (r >= 253 || g >= 253 || b >= 253) hiClip++;
      if (r <= 2 && g <= 2 && b <= 2) loClip++;
    }
    let mx = 1;
    for (let i = 1; i < 63; i++) mx = Math.max(mx, hr[i], hg[i], hb[i], hl[i]);

    const paintTo = (canvas, w, h, padTop) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = w * dpr; canvas.height = h * dpr;
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const drawCh = (arr, fill, stroke) => {
        ctx.beginPath(); ctx.moveTo(0, h);
        for (let i = 0; i < 64; i++) {
          ctx.lineTo((i / 63) * w, h - Math.min(1, arr[i] / mx) * (h - padTop));
        }
        ctx.lineTo(w, h); ctx.closePath();
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
      };
      drawCh(hr, 'rgba(239,68,68,0.36)');
      drawCh(hg, 'rgba(48,204,118,0.34)');
      drawCh(hb, 'rgba(79,142,247,0.40)');
      drawCh(hl, null, 'rgba(238,242,246,0.58)');
    };

    paintTo(byId('miniHistCanvas'), 84, 24, 2);
    const fullC = byId('histCanvas');
    if (fullC.clientWidth > 20) {
      paintTo(fullC, fullC.clientWidth, fullC.clientHeight || 96, 6);
    }

    const hp = ((hiClip / Math.max(1, total)) * 100).toFixed(1);
    const lp = ((loClip / Math.max(1, total)) * 100).toFixed(1);
    byId('clipPill').textContent = `暗部 ${lp}% · 高光 ${hp}%`;
  }

  function drawToneCurve() {
    if (!ISP) return;
    const c = byId('curveCanvas');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.clientWidth || 108, h = c.clientHeight || 96;
    c.width = w * dpr; c.height = h * dpr;
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (let k = 1; k < 4; k++) {
      ctx.beginPath();
      ctx.moveTo((w * k) / 4, 0); ctx.lineTo((w * k) / 4, h);
      ctx.moveTo(0, (h * k) / 4); ctx.lineTo(w, (h * k) / 4);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(4, h - 4); ctx.lineTo(w - 4, 4); ctx.stroke();
    ctx.setLineDash([]);

    const t = state.target;
    const tc = ISP.sampleToneCurve(t.mode, t.dr, t.sh, t.hi, t.drPriority, 80);
    const same = tc.r[40] === tc.g[40] && tc.g[40] === tc.b[40];
    const plot = (arr, color, lw) => {
      ctx.strokeStyle = color; ctx.lineWidth = lw;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const x = 4 + (i / (arr.length - 1)) * (w - 8);
        const y = (h - 4) - arr[i] * (h - 8);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };
    if (same) {
      plot(tc.g, '#e8843c', 1.8);
    } else {
      plot(tc.r, 'rgba(239,68,68,0.88)', 1.5);
      plot(tc.g, 'rgba(48,204,118,0.88)', 1.5);
      plot(tc.b, 'rgba(79,142,247,0.88)', 1.5);
    }
  }

  function drawWbPad(sr, sb) {
    const c = byId('wbPad'), ctx = c.getContext('2d'), W = c.width, H = c.height;
    const g = ctx.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, '#164d56'); g.addColorStop(0.5, '#222630'); g.addColorStop(1, '#752929');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const g2 = ctx.createLinearGradient(0, 0, 0, H);
    g2.addColorStop(0, 'rgba(59,130,246,0.52)'); g2.addColorStop(0.5, 'rgba(0,0,0,0)'); g2.addColorStop(1, 'rgba(234,179,8,0.48)');
    ctx.fillStyle = g2; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
    const px = ((sr + 9) / 18) * (W - 14) + 7;
    const py = ((9 - sb) / 18) * (H - 14) + 7;
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#111'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }

  function drawMonoPad(wc, mg) {
    const c = byId('monoPad'), ctx = c.getContext('2d'), W = c.width, H = c.height;
    const g = ctx.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, '#2a4b70'); g.addColorStop(0.5, '#252932'); g.addColorStop(1, '#735027');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const g2 = ctx.createLinearGradient(0, 0, 0, H);
    g2.addColorStop(0, 'rgba(192,72,148,0.42)'); g2.addColorStop(0.5, 'rgba(0,0,0,0)'); g2.addColorStop(1, 'rgba(46,160,96,0.42)');
    ctx.fillStyle = g2; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
    const px = ((wc + 18) / 36) * (W - 12) + 6;
    const py = ((18 - mg) / 36) * (H - 12) + 6;
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#111'; ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }

  // =========================================================================
  // Export
  // =========================================================================
  async function performExport() {
    if (!state.sensorFloat32 || !ISP) return;
    const fmt = byId('expFormat').value;
    const qual = Number(byId('expQuality').value) / 100;
    const scaleMode = byId('expScale').value;

    byId('exportModal').hidden = true;
    setBusy(true, '正在渲染导出图像...');
    await new Promise(r => setTimeout(r, 40));

    try {
      let out;
      if (scaleMode === 'preview') {
        out = state.lastOut;
      } else if (state.isRafFile && !state.rafEmbeddedFallback) {
        let decSensor, decW, decH;
        if (!state.rafCompressed) {
          const rafQ = scaleMode === 'raf_full' ? 'full' : 'high';
          setBusy(true, rafQ === 'full' ? `正在全尺寸 1× 解码 ${state.origW}×${state.origH} RAF...` : '正在高清 3×3 解码 RAF...');
          await new Promise(r => setTimeout(r, 30));
          const dec = window.XT5ExifRaf.decodeUncompressedRafToSensor(state.fileArrayBuffer, state.rafParsed, {
            quality: rafQ, lensCorrection: state.srcCfg.rafLensCorr,
          });
          decSensor = dec.sensor; decW = dec.width; decH = dec.height;
        } else {
          const maxDim = scaleMode === '2048' ? 2048 : (scaleMode === 'raf_full' ? 0 : 2800);
          const ext = (state.fileName.match(/\.[^.]+$/) || ['.RAF'])[0];
          const resp = await fetch(`./api/decode-raf?maxDim=${maxDim}&ext=${encodeURIComponent(ext)}`, {
            method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: state.fileArrayBuffer,
          });
          if (!resp.ok) throw new Error(await resp.text());
          decW = Number(resp.headers.get('X-Width'));
          decH = Number(resp.headers.get('X-Height'));
          decSensor = new Float32Array(await resp.arrayBuffer());
        }
        setBusy(true, `正在执行 V3 固件管线 (${decW}×${decH})...`);
        await new Promise(r => setTimeout(r, 30));
        out = ISP.renderFromSensor(decSensor, decW, decH, {
          ...state.target, isRaf: true, rafDrHeadroom: state.srcCfg.rafDrHeadroom,
        });
      } else {
        const img = state.fullImgBitmap;
        let tw = img.naturalWidth, th = img.naturalHeight;
        if (scaleMode === '2048' && Math.max(tw, th) > 2048) {
          const sc = 2048 / Math.max(tw, th);
          tw = Math.round(tw * sc); th = Math.round(th * sc);
        }
        setBusy(true, `正在全分辨率反推并渲染 (${tw}×${th})...`);
        await new Promise(r => setTimeout(r, 30));
        const cv = document.createElement('canvas');
        cv.width = tw; cv.height = th;
        const ctx = cv.getContext('2d');
        ctx.drawImage(img, 0, 0, tw, th);
        const rgba = ctx.getImageData(0, 0, tw, th).data;
        const srcTypeForInv = state.rafEmbeddedFallback ? 'fuji_exif' : state.activeSourceType;
        const sen = ISP.invertRgbaToSensor(rgba, tw, th, {
          sourceType: srcTypeForInv,
          mode: state.srcCfg.mode, dr: state.srcCfg.dr, drPriority: state.srcCfg.drPriority,
          hi: state.srcCfg.hi, sh: state.srcCfg.sh, sat: state.srcCfg.sat,
          colorChrome: state.srcCfg.colorChrome, colorChromeBlue: state.srcCfg.colorChromeBlue,
          colorSpace: state.srcCfg.colorSpace, otherMode: state.srcCfg.otherMode,
          otherFlatStrength: state.srcCfg.otherFlatStrength,
        });
        out = ISP.renderFromSensor(sen, tw, th, { ...state.target, isRaf: false });
      }

      const outCv = document.createElement('canvas');
      outCv.width = out.width; outCv.height = out.height;
      outCv.getContext('2d').putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
      const baseName = (state.fileName || 'photo').replace(/\.[^.]+$/, '');
      const extOut = fmt === 'image/png' ? 'png' : 'jpg';
      const blob = await new Promise(res => outCv.toBlob(res, fmt, qual));
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.download = `${baseName}_XT5-${state.target.mode}.${extOut}`;
      a.href = dlUrl;
      a.click();
      setTimeout(() => URL.revokeObjectURL(dlUrl), 3000);
    } catch (err) {
      alert('导出失败：' + (err.message || err));
    } finally {
      setBusy(false);
    }
  }

  async function loadSampleById(id) {
    if (!id) return;
    const [file, qs] = id.split('?');
    const strip = qs === 'strip=1';
    setBusy(true, `正在加载样本 ${file}...`);
    try {
      const resp = await fetch(`./api/sample?file=${encodeURIComponent(file)}${strip ? '&strip=1' : ''}`);
      if (!resp.ok) throw new Error('样本加载失败');
      const ab = await resp.arrayBuffer();
      const displayName = strip ? file.replace(/\.jpg$/i, '_NoEXIF.JPG') : file.split('/').pop();
      await loadPhotoBuffer(ab, displayName);
      if (strip) {
        state.activeSourceType = 'fuji_manual';
        state.popoverOpen = true;
        recomputeSensorFromPreviewRgba();
        updateSourceUI();
        scheduleRender();
      }
    } catch (err) {
      alert(err.message);
      setBusy(false);
    }
  }

  // =========================================================================
  // Event Wiring
  // =========================================================================
  function wireStaticEvents() {
    // Inspector Tabs
    document.querySelectorAll('.insp-tab').forEach(b => {
      b.onclick = () => switchTab(b.dataset.tab);
    });
    byId('miniHistCanvas').onclick = () => switchTab('recipe');

    // Import & Drop
    const openPicker = () => byId('fileInput').click();
    byId('btnImport').onclick = openPicker;
    byId('btnEmptyImport').onclick = openPicker;
    byId('fileInput').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      await loadPhotoBuffer(await f.arrayBuffer(), f.name);
      e.target.value = '';
    };
    const dz = byId('dropZone');
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', async e => {
      e.preventDefault(); dz.classList.remove('dragover');
      const f = e.dataTransfer.files[0]; if (!f) return;
      await loadPhotoBuffer(await f.arrayBuffer(), f.name);
    });

    // Samples
    byId('sampleSelect').onchange = e => { if (e.target.value) loadSampleById(e.target.value); };
    byId('btnLoadQuickRaf').onclick = () => loadSampleById('DSCF0287.RAF');
    byId('btnLoadQuickJpg').onclick = () => loadSampleById('new/DSCF0298.JPG');

    // Source 4-way pills & Floating Popover
    document.querySelectorAll('.src-pill').forEach(btn => {
      btn.onclick = () => {
        const k = btn.dataset.src;
        if (!state.fileName || btn.disabled) return;
        if (k === state.activeSourceType) {
          state.popoverOpen = !state.popoverOpen;
          updateSourceUI();
          return;
        }
        state.activeSourceType = k;
        state.overrideExifSource = false;
        if (k === 'fuji_exif' && state.exif) {
          populateSrcCfgFromExif(state.exif);
          syncSrcCfgControls();
          state.popoverOpen = false;
        } else {
          state.popoverOpen = true;
        }
        recomputeSensorFromPreviewRgba();
        updateSourceUI();
        scheduleRender();
      };
    });

    byId('btnToggleSourceCfg').onclick = e => {
      e.stopPropagation();
      state.popoverOpen = !state.popoverOpen;
      updateSourceUI();
    };
    byId('btnClosePopover').onclick = () => { state.popoverOpen = false; updateSourceUI(); };
    document.addEventListener('pointerdown', e => {
      if (!state.popoverOpen) return;
      const pop = byId('sourcePopover');
      const strip = document.querySelector('.source-strip');
      if (!pop.contains(e.target) && !strip.contains(e.target)) {
        state.popoverOpen = false;
        updateSourceUI();
      }
    });

    byId('btnOverrideExif').onclick = () => { state.overrideExifSource = true; updateSourceUI(); };
    byId('btnSwitchToFujiManual').onclick = () => {
      state.activeSourceType = 'fuji_manual';
      state.popoverOpen = true;
      recomputeSensorFromPreviewRgba();
      updateSourceUI();
      scheduleRender();
    };

    // Source manual controls
    const onManualSrcChange = () => {
      state.srcCfg.mode = byId('srcMode').value;
      state.srcCfg.dr = Number(byId('srcDr').value);
      state.srcCfg.hi = Number(byId('srcHi').value);
      state.srcCfg.sh = Number(byId('srcSh').value);
      state.srcCfg.sat = Number(byId('srcSat').value);
      state.srcCfg.colorChrome = byId('srcCc').value;
      state.srcCfg.colorChromeBlue = byId('srcFxb').value;
      state.srcCfg.colorSpace = byId('srcCs').value;
      byId('lblSrcHi').textContent = fmtSigned(state.srcCfg.hi, 1);
      byId('lblSrcSh').textContent = fmtSigned(state.srcCfg.sh, 1);
      byId('lblSrcSat').textContent = fmtSigned(state.srcCfg.sat);
      recomputeSensorFromPreviewRgba();
      updateSourceUI();
      scheduleRender();
    };
    ['srcMode', 'srcDr', 'srcHi', 'srcSh', 'srcSat', 'srcCc', 'srcFxb', 'srcCs'].forEach(id => {
      byId(id).addEventListener('change', onManualSrcChange);
      byId(id).addEventListener('input', () => {
        byId('lblSrcHi').textContent = fmtSigned(Number(byId('srcHi').value), 1);
        byId('lblSrcSh').textContent = fmtSigned(Number(byId('srcSh').value), 1);
        byId('lblSrcSat').textContent = fmtSigned(Number(byId('srcSat').value));
      });
    });

    byId('btnSyncManualToTarget').onclick = () => {
      const c = state.srcCfg;
      Object.assign(state.target, {
        mode: c.mode, dr: c.dr, drPriority: 'off', hi: c.hi, sh: c.sh, sat: c.sat,
        colorChrome: c.colorChrome, colorChromeBlue: c.colorChromeBlue, colorSpace: c.colorSpace,
      });
      syncControlsFromTarget(); scheduleRender();
    };
    byId('btnResetManualSrc').onclick = () => {
      Object.assign(state.srcCfg, {
        mode: 'provia', dr: 100, drPriority: 'off', hi: 0, sh: 0, sat: 0,
        colorChrome: 'off', colorChromeBlue: 'off', colorSpace: 'srgb',
      });
      syncSrcCfgControls(); onManualSrcChange();
    };
    byId('btnSyncExifToTarget').onclick = () => {
      if (!state.exif) return;
      applyExifToTarget(state.exif, state.exif.wbKelvin || 5500);
      syncControlsFromTarget(); scheduleRender();
    };
    byId('btnSyncRafExif').onclick = () => {
      applyExifToTarget(state.exif, state.target.wbRefKelvin);
      syncControlsFromTarget(); scheduleRender();
    };

    // Other JPG controls
    const onOtherChange = () => {
      state.srcCfg.otherMode = byId('otherMode').value;
      state.srcCfg.otherFlatStrength = Number(byId('otherFlat').value);
      state.srcCfg.colorSpace = byId('otherCs').value;
      byId('lblOtherFlat').textContent = state.srcCfg.otherFlatStrength + '%';
      byId('otherFlatWrap').hidden = state.srcCfg.otherMode !== 'adaptive';
      recomputeSensorFromPreviewRgba();
      updateSourceUI();
      scheduleRender();
    };
    ['otherMode', 'otherFlat', 'otherCs'].forEach(id => byId(id).addEventListener('change', onOtherChange));
    byId('otherFlat').addEventListener('input', () => { byId('lblOtherFlat').textContent = byId('otherFlat').value + '%'; });

    // RAF decode options
    const onRafReDecode = async () => {
      state.srcCfg.rafQuality = byId('rafQuality').value;
      state.srcCfg.rafLensCorr = byId('rafLensCorr').checked;
      state.srcCfg.rafDrHeadroom = byId('rafDrHeadroom').checked;
      if (!state.isRafFile || !state.fileArrayBuffer) return;
      try {
        await decodeRafIntoState();
        const refOut = ISP.renderFromSensor(state.sensorFloat32, state.prevW, state.prevH, {
          ...state.target, isRaf: true, rafDrHeadroom: state.srcCfg.rafDrHeadroom,
        });
        state.prevOrigRgba = refOut.data;
        updateSourceUI(); scheduleRender();
      } catch (err) { alert(err.message); }
      finally { setBusy(false); }
    };
    byId('rafQuality').addEventListener('change', onRafReDecode);
    byId('rafLensCorr').addEventListener('change', onRafReDecode);
    byId('rafDrHeadroom').addEventListener('change', () => {
      state.srcCfg.rafDrHeadroom = byId('rafDrHeadroom').checked;
      scheduleRender();
    });

    // Target Sliders & Checkboxes
    const bindNum = (id, key) => {
      const el = byId(id);
      const fn = () => { state.target[key] = Number(el.value); updateWbPresetActive(); scheduleRender(); };
      el.addEventListener('input', fn);
      el.addEventListener('change', fn);
    };
    const bindChk = (id, key) => {
      byId(id).addEventListener('change', e => { state.target[key] = e.target.checked; scheduleRender(); });
    };
    const bindSeg = (containerId, attr, key, isNum) => {
      document.querySelectorAll(`#${containerId} button`).forEach(b => {
        b.onclick = () => {
          state.target[key] = isNum ? Number(b.dataset[attr]) : b.dataset[attr];
          setSegActive(containerId, attr, state.target[key]);
          scheduleRender();
        };
      });
    };

    bindNum('ctrlWc', 'wc');
    bindNum('ctrlMg', 'mg');
    bindNum('ctrlHi', 'hi');
    bindNum('ctrlSh', 'sh');
    bindNum('ctrlEv', 'pushPullEv');
    bindNum('ctrlWbK', 'wbKelvin');
    bindNum('ctrlWbR', 'wbShiftR');
    bindNum('ctrlWbB', 'wbShiftB');
    bindNum('ctrlSat', 'sat');
    bindNum('ctrlClarity', 'clarity');
    bindNum('ctrlSharp', 'sharpness');
    bindNum('ctrlNr', 'highIsoNR');

    bindChk('ctrlSelTone', 'selectiveToning');
    bindChk('ctrlRealaCC', 'applyDefaultRealaCC');
    bindChk('ctrlLmo', 'lmo');

    bindSeg('drSeg', 'dr', 'dr', true);
    bindSeg('drpSeg', 'drp', 'drPriority', false);
    bindSeg('ccSeg', 'cc', 'colorChrome', false);
    bindSeg('fxbSeg', 'fxb', 'colorChromeBlue', false);
    bindSeg('csSeg', 'cs', 'colorSpace', false);
    bindSeg('grainRSeg', 'gr', 'grainRoughness', false);
    bindSeg('grainSSeg', 'gs', 'grainSize', false);
    bindSeg('skinSeg', 'sk', 'smoothSkin', false);
    bindSeg('aspectSeg', 'aspect', 'aspect', false);
    bindSeg('teleSeg', 'tele', 'teleConv', true);

    // WB Presets
    document.querySelectorAll('#wbPresets button').forEach(b => {
      b.onclick = () => {
        const v = b.dataset.wb;
        state.target.wbKelvin = v === 'shot' ? state.target.wbRefKelvin : Number(v);
        byId('ctrlWbK').value = state.target.wbKelvin;
        updateWbPresetActive();
        scheduleRender();
      };
    });

    // 2D WB Shift pad
    let wbDrag = false;
    const setWb = e => {
      const r = byId('wbPad').getBoundingClientRect();
      state.target.wbShiftR = Math.round(clamp(((e.clientX - r.left) / r.width) * 18 - 9, -9, 9));
      state.target.wbShiftB = Math.round(clamp(9 - ((e.clientY - r.top) / r.height) * 18, -9, 9));
      byId('ctrlWbR').value = state.target.wbShiftR;
      byId('ctrlWbB').value = state.target.wbShiftB;
      scheduleRender();
    };
    byId('wbPad').addEventListener('pointerdown', e => { wbDrag = true; e.target.setPointerCapture(e.pointerId); setWb(e); });
    byId('wbPad').addEventListener('pointermove', e => { if (wbDrag) setWb(e); });
    byId('wbPad').addEventListener('pointerup', () => { wbDrag = false; });
    byId('wbPad').addEventListener('dblclick', () => {
      state.target.wbShiftR = 0; state.target.wbShiftB = 0;
      byId('ctrlWbR').value = 0; byId('ctrlWbB').value = 0;
      scheduleRender();
    });

    // 2D Mono pad
    let monoDrag = false;
    const setMono = e => {
      const r = byId('monoPad').getBoundingClientRect();
      state.target.wc = Math.round(clamp(((e.clientX - r.left) / r.width) * 36 - 18, -18, 18));
      state.target.mg = Math.round(clamp(18 - ((e.clientY - r.top) / r.height) * 36, -18, 18));
      byId('ctrlWc').value = state.target.wc;
      byId('ctrlMg').value = state.target.mg;
      scheduleRender();
    };
    byId('monoPad').addEventListener('pointerdown', e => { monoDrag = true; e.target.setPointerCapture(e.pointerId); setMono(e); });
    byId('monoPad').addEventListener('pointermove', e => { if (monoDrag) setMono(e); });
    byId('monoPad').addEventListener('pointerup', () => { monoDrag = false; });
    byId('monoPad').addEventListener('dblclick', () => {
      state.target.wc = 0; state.target.mg = 0;
      byId('ctrlWc').value = 0; byId('ctrlMg').value = 0;
      scheduleRender();
    });

    // Resets & Presets
    byId('btnResetMono').onclick = () => { state.target.wc = 0; state.target.mg = 0; syncControlsFromTarget(); scheduleRender(); };
    byId('btnResetWb').onclick = () => {
      state.target.wbKelvin = state.target.wbRefKelvin;
      state.target.wbShiftR = 0; state.target.wbShiftB = 0;
      syncControlsFromTarget(); scheduleRender();
    };
    byId('btnResetDetail').onclick = () => {
      Object.assign(state.target, {
        clarity: 0, sharpness: 0, highIsoNR: 0, grainRoughness: 'off', grainSize: 'small', smoothSkin: 'off', lmo: false,
      });
      syncControlsFromTarget(); scheduleRender();
    };
    byId('btnResetTarget').onclick = () => {
      const refK = state.target.wbRefKelvin;
      state.target = { ...DEFAULT_TARGET, wbKelvin: refK, wbRefKelvin: refK };
      byId('presetSelect').value = '';
      syncControlsFromTarget(); scheduleRender();
    };
    byId('presetSelect').onchange = e => {
      const p = PRESETS[e.target.value];
      if (!p) return;
      const refK = state.target.wbRefKelvin;
      state.target = { ...p, wbRefKelvin: refK };
      if (e.target.value === 'neutral') state.target.wbKelvin = refK;
      syncControlsFromTarget(); scheduleRender();
    };

    // Viewport Controls
    document.querySelectorAll('#viewModeSeg button').forEach(b => {
      b.onclick = () => {
        state.viewMode = b.dataset.view;
        setSegActive('viewModeSeg', 'view', state.viewMode);
        paintViewport();
      };
    });
    document.querySelectorAll('#zoomSeg button').forEach(b => {
      b.onclick = () => {
        state.zoomMode = b.dataset.zoom;
        setSegActive('zoomSeg', 'zoom', state.zoomMode);
        paintViewport();
      };
    });
    byId('splitSlider').oninput = e => {
      state.splitPct = Number(e.target.value);
      byId('splitPctVal').textContent = state.splitPct + '%';
      paintViewport();
    };
    let splitDrag = false;
    const setSplitPtr = e => {
      if (state.viewMode !== 'split') return;
      const r = byId('previewCanvas').getBoundingClientRect();
      state.splitPct = Math.round(clamp(((e.clientX - r.left) / r.width) * 100, 0, 100));
      byId('splitSlider').value = state.splitPct;
      byId('splitPctVal').textContent = state.splitPct + '%';
      paintViewport();
    };
    byId('previewCanvas').addEventListener('pointerdown', e => {
      if (state.viewMode !== 'split') return;
      splitDrag = true; e.target.setPointerCapture(e.pointerId); setSplitPtr(e);
    });
    byId('previewCanvas').addEventListener('pointermove', e => { if (splitDrag) setSplitPtr(e); });
    byId('previewCanvas').addEventListener('pointerup', () => { splitDrag = false; });

    window.addEventListener('keydown', e => {
      if (e.code === 'Escape' && state.popoverOpen) {
        state.popoverOpen = false; updateSourceUI();
      }
      if (e.code === 'Space' && !e.repeat && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'SELECT') {
        e.preventDefault();
        state.spaceHolding = true;
        paintViewport();
      }
    });
    window.addEventListener('keyup', e => {
      if (e.code === 'Space' && state.spaceHolding) {
        state.spaceHolding = false;
        paintViewport();
      }
    });
    window.addEventListener('resize', () => {
      if (state.lastOut && state.activeTab === 'recipe') drawHistograms(state.lastOut.data);
      if (state.activeTab === 'film') drawToneCurve();
    });

    // Recipe Copy / Save / Load
    byId('btnCopyRecipe').onclick = () => {
      if (navigator.clipboard) navigator.clipboard.writeText(byId('recipeText').textContent).catch(() => {});
      byId('btnCopyRecipe').textContent = '已复制 ✓';
      setTimeout(() => { byId('btnCopyRecipe').textContent = '复制'; }, 1200);
    };
    byId('btnSaveJson').onclick = () => {
      const blob = new Blob([JSON.stringify(state.target, null, 2)], { type: 'application/json' });
      const u = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.download = `XT5-recipe-${state.target.mode}.json`;
      a.href = u; a.click();
      setTimeout(() => URL.revokeObjectURL(u), 2000);
    };
    byId('btnLoadJson').onclick = () => byId('recipeJsonInput').click();
    byId('recipeJsonInput').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        state.target = { ...DEFAULT_TARGET, ...parsed, wbRefKelvin: state.target.wbRefKelvin };
        syncControlsFromTarget(); scheduleRender();
      } catch (_) { alert('配方 JSON 格式无效'); }
      e.target.value = '';
    };

    // Export Modal
    byId('btnOpenExport').onclick = () => {
      const rafOpt = byId('expScale').querySelector('option[value="raf_full"]');
      const trueRaf = state.isRafFile && !state.rafEmbeddedFallback;
      if (rafOpt) rafOpt.hidden = !trueRaf;
      if (!trueRaf && byId('expScale').value === 'raf_full') byId('expScale').value = 'full';
      byId('expDimHint').textContent = `源文件：${state.fileName}（原始 ${state.origW}×${state.origH} · 预览 ${state.prevW}×${state.prevH}）`;
      byId('exportModal').hidden = false;
    };
    const closeExp = () => { byId('exportModal').hidden = true; };
    byId('btnCloseExport').onclick = closeExp;
    byId('btnCancelExport').onclick = closeExp;
    byId('expFormat').onchange = e => { byId('expQualityWrap').hidden = e.target.value === 'image/png'; };
    byId('expQuality').oninput = e => { byId('lblExpQ').textContent = e.target.value + '%'; };
    byId('btnDoExport').onclick = performExport;
  }

  window.__XT5_STUDIO__ = { state, loadSampleById, switchTab, scheduleRender };
  boot();
})();
