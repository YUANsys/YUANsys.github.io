// assets/demo.js — 浏览器内颜色迁移引擎
// 管线：Sobel 内容边缘 → 风格颜色指纹（Lab μ/σ + 直方图 + 主色板）→ L 直方图匹配 → a/b 统计迁移 → 边缘保持 → 强度混合
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };

  var state = { running: false };
  var IMG = { content: null, styleA: null, styleB: null };

  /* ================= 工具 ================= */
  function frame() { return new Promise(function (r) { requestAnimationFrame(function () { setTimeout(r, 20); }); }); }
  function fileToImage(file) {
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(file);
      var im = new Image();
      im.onload = function () { URL.revokeObjectURL(u); res(im); };
      im.onerror = function () { URL.revokeObjectURL(u); rej(new Error('图片解码失败')); };
      im.src = u;
    });
  }
  function loadSrc(src) {
    return new Promise(function (res, rej) {
      var im = new Image();
      im.onload = function () { res(im); };
      im.onerror = rej;
      im.src = src;
    });
  }
  function fitCanvas(img, maxSide) {
    var s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    var w = Math.max(8, Math.round(img.naturalWidth * s));
    var h = Math.max(8, Math.round(img.naturalHeight * s));
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    return c;
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  /* ================= 颜色科学（sRGB ↔ CIELAB, D65） ================= */
  function labF(t) { return t > 0.008856 ? Math.cbrt(t) : (7.787 * t + 16 / 116); }
  function labFi(t) { var t3 = t * t * t; return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787; }
  function rgb2labInto(rgb, lab, n) {
    for (var i = 0, j = 0; i < n; i += 4, j += 3) {
      var r = rgb[i] / 255, g = rgb[i + 1] / 255, b = rgb[i + 2] / 255;
      r = r > 0.04045 ? Math.pow((r + 0.055) / 1.055, 2.4) : r / 12.92;
      g = g > 0.04045 ? Math.pow((g + 0.055) / 1.055, 2.4) : g / 12.92;
      b = b > 0.04045 ? Math.pow((b + 0.055) / 1.055, 2.4) : b / 12.92;
      var x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
      var y = r * 0.2126 + g * 0.7152 + b * 0.0722;
      var z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
      var fx = labF(x), fy = labF(y), fz = labF(z);
      lab[j] = 116 * fy - 16;
      lab[j + 1] = 500 * (fx - fy);
      lab[j + 2] = 200 * (fy - fz);
    }
  }
  function lab2rgbInto(lab, rgb, n) {
    for (var i = 0, j = 0; i < n; i += 4, j += 3) {
      var fy = (lab[j] + 16) / 116, fx = fy + lab[j + 1] / 500, fz = fy - lab[j + 2] / 200;
      var x = labFi(fx) * 0.95047, y = labFi(fy), z = labFi(fz) * 1.08883;
      var r = x * 3.2406 + y * -1.5372 + z * -0.4986;
      var g = x * -0.9689 + y * 1.8758 + z * 0.0415;
      var b = x * 0.0557 + y * -0.2040 + z * 1.0570;
      rgb[i] = clamp(gamma(r), 0, 255);
      rgb[i + 1] = clamp(gamma(g), 0, 255);
      rgb[i + 2] = clamp(gamma(b), 0, 255);
      rgb[i + 3] = 255;
    }
  }
  function gamma(v) {
    v = v > 0.0031308 ? 1.055 * Math.pow(v, 1 / 2.4) - 0.055 : 12.92 * v;
    return v * 255;
  }

  /* ================= 统计 ================= */
  function labStats(lab, n) {
    var s = [0, 0, 0], s2 = [0, 0, 0];
    for (var j = 0; j < n; j += 3) {
      for (var k = 0; k < 3; k++) { var v = lab[j + k]; s[k] += v; s2[k] += v * v; }
    }
    var m = n / 3, out = { mean: [0, 0, 0], std: [0, 0, 0] };
    for (k = 0; k < 3; k++) {
      out.mean[k] = s[k] / m;
      out.std[k] = Math.sqrt(Math.max(1e-4, s2[k] / m - out.mean[k] * out.mean[k]));
    }
    return out;
  }
  // 单通道均值/标准差对齐（Reinhard 2001 的核心操作）
  // v' = (v - μ内容) × (σ目标 / σ内容) + μ目标，w 为"向风格靠拢"的程度
  function transferChannel(lab, n, ch, cStats, sStats, w) {
    var mu = cStats.mean[ch], sd = cStats.std[ch];
    var muT = mu + (sStats.mean[ch] - mu) * w;
    var sdT = sd + (sStats.std[ch] - sd) * w;
    // 明度允许适度拉开，色度只做轻微扩张，避免出现大片荧光/死板色块
    var lo = ch === 0 ? 0.88 : 0.80, hi = ch === 0 ? 1.15 : 1.05;
    var ratio = clamp(sdT / Math.max(1e-3, sd), lo, hi);
    for (var j = ch; j < n; j += 3) lab[j] = (lab[j] - mu) * ratio + muT;
  }
  // 盒式模糊 L 通道（积分图），用于提取"局部细节"
  function blurL(lab, w, h) {
    var r = Math.max(2, Math.round(Math.min(w, h) / 55));
    var sum = new Float64Array((w + 1) * (h + 1));
    for (var y = 1; y <= h; y++) {
      var rowAcc = 0;
      for (var x = 1; x <= w; x++) {
        rowAcc += lab[((y - 1) * w + (x - 1)) * 3];
        sum[y * (w + 1) + x] = sum[(y - 1) * (w + 1) + x] + rowAcc;
      }
    }
    var out = new Float32Array(w * h);
    for (y = 0; y < h; y++) {
      var y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
      for (x = 0; x < w; x++) {
        var x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
        var A = sum[y0 * (w + 1) + x0], B = sum[y0 * (w + 1) + (x1 + 1)];
        var C = sum[(y1 + 1) * (w + 1) + x0], D = sum[(y1 + 1) * (w + 1) + (x1 + 1)];
        out[y * w + x] = (D - B - C + A) / ((x1 - x0 + 1) * (y1 - y0 + 1));
      }
    }
    return out;
  }

  // 限制单像素色度偏移总量，保护水面、阴影等大面积平坦区域
  function limitChromaShift(lab, n, srcLab, maxShift) {
    for (var j = 0; j < n; j += 3) {
      var da = lab[j + 1] - srcLab[j + 1], db = lab[j + 2] - srcLab[j + 2];
      var d = Math.sqrt(da * da + db * db);
      if (d > maxShift) {
        var f = maxShift / d;
        lab[j + 1] = srcLab[j + 1] + da * f;
        lab[j + 2] = srcLab[j + 2] + db * f;
      }
    }
  }
  // L 限制在 4–100（暗部留一点底，避免压成死黑），a/b 用 tanh 软限幅，避免溢出产生荧光色
  function clampLab(lab, n) {
    for (var j = 0; j < n; j += 3) {
      lab[j] = clamp(lab[j], 4, 100);
      lab[j + 1] = 92 * Math.tanh(lab[j + 1] / 92);
      lab[j + 2] = 92 * Math.tanh(lab[j + 2] / 92);
    }
  }

  /* ================= Sobel 边缘（内容结构） ================= */
  function sobel(rgba, w, h) {
    var lum = new Float32Array(w * h);
    for (var p = 0; p < w * h; p++) lum[p] = (rgba[p * 4] * 0.299 + rgba[p * 4 + 1] * 0.587 + rgba[p * 4 + 2] * 0.114) / 255;
    var out = new Float32Array(w * h), maxE = 1e-6;
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        var gx = -lum[i - w - 1] - 2 * lum[i - 1] - lum[i + w - 1] + lum[i - w + 1] + 2 * lum[i + 1] + lum[i + w + 1];
        var gy = -lum[i - w - 1] - 2 * lum[i - w] - lum[i - w + 1] + lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1];
        var e = Math.sqrt(gx * gx + gy * gy);
        out[i] = e; if (e > maxE) maxE = e;
      }
    }
    for (p = 0; p < w * h; p++) out[p] = out[p] / maxE;
    return out;
  }

  /* ================= UI 引用 ================= */
  var slots = {
    content: $('#slotContent'), styleA: $('#slotStyleA'), styleB: $('#slotStyleB')
  };
  var runBtn = $('#runBtn'), pbar = $('#pbarFill'), plog = $('#plog'), progress = $('#progress');
  var cvResult = $('#cvResult'), cvOrig = $('#cvOrig');
  var cvEdges = $('#cvEdges'), cvPalette = $('#cvPalette');
  var compareEmpty = $('#compareEmpty'), edgesEmpty = $('#edgesEmpty'), paletteEmpty = $('#paletteEmpty');
  var strengthIn = $('#strength'), toneIn = $('#tone'), colorIn = $('#colorT'), mixRatioIn = $('#mixRatio'), mixRow = $('#mixRow');

  function log(msg, cls) {
    var d = document.createElement('div');
    if (cls) d.className = cls;
    d.textContent = msg;
    plog.appendChild(d);
    plog.scrollTop = plog.scrollHeight;
  }
  function setBar(p) { pbar.style.width = Math.round(p * 100) + '%'; }

  /* ================= 上传槽 ================= */
  Object.keys(slots).forEach(function (key) {
    var slot = slots[key];
    var input = slot.querySelector('input[type=file]');
    var thumb = slot.querySelector('.thumb');
    var meta = slot.querySelector('.meta span');
    input.addEventListener('change', function () {
      if (input.files && input.files[0]) accept(key, input.files[0], slot, thumb, meta);
    });
    slot.addEventListener('dragover', function (e) { e.preventDefault(); slot.classList.add('dragover'); });
    slot.addEventListener('dragleave', function () { slot.classList.remove('dragover'); });
    slot.addEventListener('drop', function (e) {
      e.preventDefault(); slot.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) accept(key, e.dataTransfer.files[0], slot, thumb, meta);
    });
  });
  function accept(key, file, slot, thumb, meta) {
    fileToImage(file).then(function (im) {
      IMG[key] = im;
      slot.classList.add('filled');
      thumb.style.backgroundImage = 'url(' + im.src + ')';
      thumb.textContent = '';
      meta.textContent = im.naturalWidth + '×' + im.naturalHeight + ' · 已就绪';
    }).catch(function () { log('✘ 图片读取失败', ''); });
  }
  function fillSlot(key, img, label) {
    var slot = slots[key];
    var thumb = slot.querySelector('.thumb');
    var meta = slot.querySelector('.meta span');
    IMG[key] = img;
    slot.classList.add('filled');
    thumb.style.backgroundImage = 'url(' + img.src + ')';
    thumb.textContent = '';
    meta.textContent = label + ' · ' + img.naturalWidth + '×' + img.naturalHeight;
  }
  function resetSlot(key) {
    var slot = slots[key];
    var thumb = slot.querySelector('.thumb');
    var meta = slot.querySelector('.meta span');
    IMG[key] = null;
    slot.classList.remove('filled');
    thumb.style.backgroundImage = '';
    thumb.textContent = { content: '🖼️', styleA: '🎨', styleB: '✨' }[key];
    meta.textContent = { content: '画了什么 · 保留其结构轮廓', styleA: '怎么画的 · 提供颜色指纹', styleB: '加载后可与风格 A 按比例混合' }[key];
  }

  /* ================= 预设示例（内嵌 data URI，双击打开也可用） ================= */
  var PRESETS = {
    starry: { content: 'town', styleA: 'starry', styleB: null, mix: null },
    scream: { content: 'town', styleA: 'scream', styleB: null, mix: null },
    mix: { content: 'town', styleA: 'starry', styleB: 'scream', mix: 50 }
  };
  function presetSrc(name) {
    var P = window.PRESET_DATA || {};
    return P[name] || ('assets/demo_' + name + '.jpg');
  }
  document.querySelectorAll('.presets button').forEach(function (btn) {
    btn.addEventListener('click', function () { loadPreset(btn.getAttribute('data-preset')); });
  });
  function loadPreset(name) {
    var p = PRESETS[name];
    if (!p) return;
    var jobs = {
      content: loadSrc(presetSrc(p.content)).then(function (im) { fillSlot('content', im, '示例内容图'); }),
      styleA: loadSrc(presetSrc(p.styleA)).then(function (im) { fillSlot('styleA', im, '示例风格图 A'); })
    };
    if (p.styleB) {
      jobs.styleB = loadSrc(presetSrc(p.styleB)).then(function (im) { fillSlot('styleB', im, '示例风格图 B'); });
    } else {
      resetSlot('styleB');
    }
    Promise.all([jobs.content, jobs.styleA, jobs.styleB].filter(Boolean)).then(function () {
      if (p.mix !== null) { mixRow.style.display = 'block'; mixRatioIn.value = p.mix; updateMixROut(); }
      else { mixRow.style.display = 'none'; }
      run();
    }).catch(function () { log('✘ 示例素材加载失败', ''); });
  }

  /* ================= 控件 ================= */
  function updateMixROut() {
    var v = +mixRatioIn.value;
    $('#mixROut').textContent = 'A ' + (100 - v) + '% : B ' + v + '%';
  }
  $('#strengthOut').textContent = strengthIn.value + '%';
  $('#toneOut').textContent = toneIn.value + '%';
  $('#colorTOut').textContent = colorIn.value + '%';
  strengthIn.addEventListener('input', function () { $('#strengthOut').textContent = strengthIn.value + '%'; });
  toneIn.addEventListener('input', function () { $('#toneOut').textContent = toneIn.value + '%'; });
  colorIn.addEventListener('input', function () { $('#colorTOut').textContent = colorIn.value + '%'; });
  mixRatioIn.addEventListener('input', updateMixROut);

  /* ================= 对比滑杆 & 下载 ================= */
  var wipe = $('#wipe');
  wipe.addEventListener('input', function () {
    $('#compare').style.setProperty('--split', wipe.value + '%');
  });
  $('#dlBtn').addEventListener('click', function () {
    if (!cvResult.style.display || cvResult.style.display === 'none') return;
    cvResult.toBlob(function (blob) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'color-transfer-result.png';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    }, 'image/png');
  });

  /* ================= 主流程 ================= */
  runBtn.addEventListener('click', run);
  function run() {
    if (state.running) return;
    if (!IMG.content || !IMG.styleA) {
      progress.classList.add('on');
      log('✘ 请先准备「内容图」和「风格图 A」（可直接点击左侧示例按钮）', '');
      return;
    }
    state.running = true;
    runBtn.disabled = true;
    plog.innerHTML = '';
    progress.classList.add('on');
    setBar(0);
    var t0 = performance.now();

    var strength = (+strengthIn.value) / 100;   // 与原图整体混合
    var toneF = (+toneIn.value) / 100;          // L 通道直方图匹配强度
    var colorF = (+colorIn.value) / 100;        // a/b 通道迁移强度
    var hasB = !!IMG.styleB;
    var mixR = hasB ? (+mixRatioIn.value) / 100 : 0;

    var contentC = fitCanvas(IMG.content, 560);
    var styleAC = fitCanvas(IMG.styleA, 300);
    var styleBC = hasB ? fitCanvas(IMG.styleB, 300) : null;
    var w = contentC.width, h = contentC.height, N = w * h;
    var edgesCache = null, contentLabCache = null;

    log('▸ ' + (new Date()).toLocaleTimeString() + ' 开始颜色迁移 · ' + w + '×' + h + ' px', 'run');
    log('① 读取内容图与风格图（内容 ≤560px，风格 ≤300px）');

    frame().then(function () {
      /* ---- 内容特征：Sobel ---- */
      var ctxC = contentC.getContext('2d');
      var srcRGB = ctxC.getImageData(0, 0, w, h).data;
      edgesCache = sobel(srcRGB, w, h);
      drawEdges(edgesCache, w, h);
      log('② 内容特征提取完成：Sobel 边缘图已生成（结构骨架，全程保留）', 'ok');
      setBar(0.15);
      return frame();
    }).then(function () {
      /* ---- 风格颜色统计 ---- */
      var ctx = contentC.getContext('2d');
      contentLabCache = new Float32Array(N * 3);
      rgb2labInto(ctx.getImageData(0, 0, w, h).data, contentLabCache, N * 3);

      var sa = styleAC.getContext('2d').getImageData(0, 0, styleAC.width, styleAC.height);
      var sb = styleBC ? styleBC.getContext('2d').getImageData(0, 0, styleBC.width, styleBC.height) : null;
      var labA = new Float32Array(sa.width * sa.height * 3);
      rgb2labInto(sa.data, labA, labA.length);
      var stA = labStats(labA, labA.length);
      var stB = null;
      if (sb) {
        var labB = new Float32Array(sb.width * sb.height * 3);
        rgb2labInto(sb.data, labB, labB.length);
        stB = labStats(labB, labB.length);
      }
      // 混合两种风格的颜色指纹（按比例加权）
      var sMean = stA.mean.slice(), sStd = stA.std.slice();
      if (sb) {
        for (var k = 0; k < 3; k++) {
          sMean[k] = stA.mean[k] * (1 - mixR) + stB.mean[k] * mixR;
          sStd[k] = stA.std[k] * (1 - mixR) + stB.std[k] * mixR;
        }
      }
      drawPalette(sa.data, sb ? sb.data : null, sMean, sStd, contentLabCache);
      log('③ 风格颜色指纹提取完成：Lab μ/σ + 明度直方图 + 主色板' + (sb ? '（A:' + Math.round((1 - mixR) * 100) + '% / B:' + Math.round(mixR * 100) + '% 加权混合）' : ''), 'ok');
      setBar(0.35);
      return frame().then(function () { return { sMean: sMean, sStd: sStd, cStats: labStats(contentLabCache, contentLabCache.length) }; });
    }).then(function (pk) {
      /* ---- L 通道：明暗均值/标准差对齐（并备份局部细节） ---- */
      var lab = new Float32Array(N * 3);
      for (var t = 0; t < N * 3; t++) lab[t] = contentLabCache[t];
      var smooth = blurL(contentLabCache, w, h);
      var detail = new Float32Array(N);
      for (var p = 0; p < N; p++) detail[p] = contentLabCache[p * 3] - smooth[p];
      transferChannel(lab, lab.length, 0, pk.cStats, { mean: pk.sMean, std: pk.sStd }, toneF);
      log('④ 明暗对齐完成 · L 通道 μ/σ（强度 ' + Math.round(toneF * 100) + '%）', 'ok');
      setBar(0.6);
      return frame().then(function () { pk.lab = lab; pk.detail = detail; return pk; });
    }).then(function (pk) {
      /* ---- a/b 通道：色彩均值/标准差对齐 ---- */
      transferChannel(pk.lab, pk.lab.length, 1, pk.cStats, { mean: pk.sMean, std: pk.sStd }, colorF);
      transferChannel(pk.lab, pk.lab.length, 2, pk.cStats, { mean: pk.sMean, std: pk.sStd }, colorF);
      limitChromaShift(pk.lab, pk.lab.length, contentLabCache, 26);
      // 把原图的局部明暗纹理还回去：只换整体色调，保留细节，避免暗部被压成死板色块
      for (var p = 0; p < N; p++) pk.lab[p * 3] += pk.detail[p] * 0.55;
      clampLab(pk.lab, pk.lab.length);
      var styled = new Uint8ClampedArray(N * 4);
      lab2rgbInto(pk.lab, styled, N * 4);
      log('⑤ 色彩对齐完成 · a/b 通道 μ/σ（强度 ' + Math.round(colorF * 100) + '%）', 'ok');
      setBar(0.8);
      return frame().then(function () { pk.styled = styled; return pk; });
    }).then(function (pk) {
      /* ---- 边缘保持 + 强度混合 ---- */
      var ctx = contentC.getContext('2d');
      var srcRGB = ctx.getImageData(0, 0, w, h).data;
      var out = pk.styled;
      for (var p = 0; p < N; p++) {
        var i = p * 4;
        var k = 1 - 0.10 * edgesCache[p];   // 内容边缘轻微加深，保住轮廓
        out[i] = srcRGB[i] * (1 - strength) + out[i] * k * strength;
        out[i + 1] = srcRGB[i + 1] * (1 - strength) + out[i + 1] * k * strength;
        out[i + 2] = srcRGB[i + 2] * (1 - strength) + out[i + 2] * k * strength;
        out[i + 3] = 255;
      }
      log('⑥ 内容边缘保持 + 整体强度混合（' + Math.round(strength * 100) + '%）', 'ok');
      setBar(0.95);
      return frame().then(function () {
        /* ---- 输出 ---- */
        cvOrig.width = w; cvOrig.height = h;
        cvOrig.getContext('2d').drawImage(contentC, 0, 0);
        cvResult.width = w; cvResult.height = h;
        cvResult.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(out), w, h), 0, 0);
        cvResult.style.display = 'block';
        cvOrig.style.display = 'block';
        compareEmpty.style.display = 'none';
        var dt = ((performance.now() - t0) / 1000).toFixed(2);
        setBar(1);
        log('⑦ 颜色迁移完毕 · 耗时 ' + dt + ' s —— 拖动图片上方滑杆对比原图与结果', 'ok');
        state.running = false;
        runBtn.disabled = false;
      });
    }).catch(function (err) {
      log('✘ 出错了：' + (err && err.message ? err.message : err), '');
      state.running = false;
      runBtn.disabled = false;
    });
  }

  /* ================= 中间产物绘制 ================= */
  function drawEdges(edges, w, h) {
    var scale = Math.min(360 / w, 220 / h, 1);
    var cw = Math.max(2, Math.round(w * scale)), ch = Math.max(2, Math.round(h * scale));
    cvEdges.width = cw; cvEdges.height = ch;
    edgesEmpty.style.display = 'none';
    cvEdges.style.display = 'block';
    var g = cvEdges.getContext('2d');
    var im = g.createImageData(cw, ch);
    for (var y = 0; y < ch; y++) {
      for (var x = 0; x < cw; x++) {
        var sx = Math.min(w - 1, Math.round(x / scale)), sy = Math.min(h - 1, Math.round(y / scale));
        var e = edges[sy * w + sx];
        var i = (y * cw + x) * 4;
        var v = 255 - e * 225;
        im.data[i] = v; im.data[i + 1] = v - e * 12; im.data[i + 2] = 255 - e * 205;
        im.data[i + 3] = 255;
      }
    }
    g.putImageData(im, 0, 0);
  }

  function drawPalette(dataA, dataB, sMean, sStd, contentLab) {
    cvPalette.width = 360; cvPalette.height = 220;
    paletteEmpty.style.display = 'none';
    cvPalette.style.display = 'block';
    var g = cvPalette.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 360, 220);

    function topColors(data, count) {
      var buckets = {};
      var step = Math.max(4, Math.floor(data.length / 4 / 4000) * 4);
      for (var i = 0; i < data.length; i += step) {
        var key = (data[i] >> 4) + ',' + (data[i + 1] >> 4) + ',' + (data[i + 2] >> 4);
        var b = buckets[key] || (buckets[key] = { n: 0, r: 0, g: 0, b: 0 });
        b.n++; b.r += data[i]; b.g += data[i + 1]; b.b += data[i + 2];
      }
      var arr = Object.keys(buckets).map(function (k) { return buckets[k]; });
      arr.sort(function (x, y) { return y.n - x.n; });
      return arr.slice(0, count).map(function (b) {
        return 'rgb(' + Math.round(b.r / b.n) + ',' + Math.round(b.g / b.n) + ',' + Math.round(b.b / b.n) + ')';
      });
    }

    /* ---- 上半：主色板 ---- */
    var hasB = !!dataB;
    var rows = hasB
      ? [{ d: dataA, y: 4, h: 28, tag: '风格A 主色' }, { d: dataB, y: 36, h: 28, tag: '风格B 主色' }]
      : [{ d: dataA, y: 4, h: 52, tag: '风格主色' }];
    rows.forEach(function (row) {
      var cols = topColors(row.d, 4);
      var bw = (360 - 16 - 3 * 6) / 4;
      g.font = '10px Consolas, monospace';
      g.fillStyle = '#5b6275';
      g.fillText(row.tag, 8, row.y + 9);
      cols.forEach(function (c, i) {
        g.fillStyle = c;
        g.fillRect(8 + i * (bw + 6), row.y + 12, bw, row.h);
        g.strokeStyle = 'rgba(0,0,0,.12)';
        g.strokeRect(8 + i * (bw + 6) + .5, row.y + 12.5, bw, row.h);
      });
    });

    /* ---- 下半：明度直方图对比（内容 vs 风格） ---- */
    var bins = 16, histC = new Array(bins).fill(0), histS = new Array(bins).fill(0);
    var nC = contentLab.length / 3;
    for (var j = 0; j < contentLab.length; j += 3) {
      histC[clamp(Math.floor(contentLab[j] / 256 * bins), 0, bins - 1)]++;
    }
    var step = Math.max(4, Math.floor(dataA.length / 4 / 8000) * 4);
    for (var i2 = 0; i2 < dataA.length; i2 += step) {
      var r = dataA[i2] / 255, gg = dataA[i2 + 1] / 255, b2 = dataA[i2 + 2] / 255;
      var yv = 0.2126 * r + 0.7152 * gg + 0.0722 * b2;
      histS[clamp(Math.floor(yv * bins), 0, bins - 1)]++;
    }
    var nS = histS.reduce(function (a, b) { return a + b; }, 0) || 1;
    var px0 = 34, px1 = 354, base = 196, hMax = 62;
    var mC = Math.max.apply(null, histC) / nC, mS = Math.max.apply(null, histS) / nS;
    var mMax = Math.max(mC, mS, 1e-6);
    var bw2 = (px1 - px0) / bins;
    g.font = '9px Consolas, monospace';
    for (var bi = 0; bi < bins; bi++) {
      var hc = histC[bi] / nC / mMax * hMax;
      var hs = histS[bi] / nS / mMax * hMax;
      g.fillStyle = '#d6dbe8';
      g.fillRect(px0 + bi * bw2 + 1, base - hc, bw2 - 2, hc);
      g.fillStyle = 'rgba(84,104,231,.85)';
      g.fillRect(px0 + bi * bw2 + 1, base - hs, bw2 - 2, hs);
    }
    g.strokeStyle = '#c9cfdd';
    g.beginPath();
    g.moveTo(px0, base + .5); g.lineTo(px1, base + .5);
    g.stroke();
    g.fillStyle = '#8a91a5';
    g.fillText('暗', px0 - 12, base + 3);
    g.fillText('亮', px1 + 2, base + 3);
    g.fillStyle = '#5b6275';
    g.fillText('■ 内容明度  ■ 风格明度', 8, 92);

    /* ---- 底部：Lab 统计 ---- */
    g.fillStyle = '#5468e7';
    g.font = '10px Consolas, monospace';
    g.fillText('Lab μ=[L ' + sMean[0].toFixed(0) + ', a ' + sMean[1].toFixed(0) + ', b ' + sMean[2].toFixed(0) + ']  σ=[ ' +
      sStd[0].toFixed(0) + ' / ' + sStd[1].toFixed(0) + ' / ' + sStd[2].toFixed(0) + ' ]', 8, 214);
  }
})();
