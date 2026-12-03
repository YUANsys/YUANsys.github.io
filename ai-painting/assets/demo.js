// assets/demo.js — 浏览器内风格迁移引擎
// 管线：内容/风格分离（Lab 统计 + 直方图 + Sobel）→ 颜色迁移 → Kuwahara 笔触 → 纹理颗粒 → 边缘保持 → 混合输出
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };

  var state = { mode: 'both', running: false };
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
  function lumCDF(lab, n) {
    var hist = new Array(256).fill(0);
    for (var j = 0; j < n; j += 3) {
      var idx = clamp(Math.round(lab[j]), 0, 255);
      hist[idx]++;
    }
    var cdf = new Array(256), acc = 0, total = n / 3;
    for (var i = 0; i < 256; i++) { acc += hist[i]; cdf[i] = acc / total; }
    return cdf;
  }
  function blendCDF(a, b, r) {
    var out = new Array(256);
    for (var i = 0; i < 256; i++) out[i] = a[i] * (1 - r) + b[i] * r;
    return out;
  }
  function matchLcdf(lab, n, cdfTarget) {
    // 对每个像素：按内容 L 的累积概率，映射到目标分布的分位数
    var hist = new Array(256).fill(0), total = n / 3;
    for (var j = 0; j < n; j += 3) hist[clamp(Math.round(lab[j]), 0, 255)]++;
    var cdfC = new Array(256), acc = 0;
    for (var i = 0; i < 256; i++) { acc += hist[i]; cdfC[i] = acc / total; }
    var lut = new Array(256);
    for (i = 0; i < 256; i++) {
      var p = cdfC[i], t = i;
      for (var q = 0; q < 256; q++) { if (cdfTarget[q] >= p) { t = q; break; } t = 255; }
      lut[i] = t;
    }
    for (j = 0; j < n; j += 3) {
      var idx = clamp(Math.round(lab[j]), 0, 255);
      lab[j] = lab[j] * 0.45 + lut[idx] * 0.55; // 保留部分内容明度，色调向风格靠拢且避免色阶断裂
    }
  }
  function reinhardAB(lab, n, sMean, sStd) {
    // 仅迁移 a/b 两通道（色彩倾向）
    var cMean = [0, 0], cStd = [0, 0], cnt = 0;
    for (var j = 0; j < n; j += 3) { cMean[0] += lab[j + 1]; cMean[1] += lab[j + 2]; cnt++; }
    cMean[0] /= cnt; cMean[1] /= cnt;
    var s2 = [0, 0];
    for (j = 0; j < n; j += 3) {
      var da = lab[j + 1] - cMean[0], db = lab[j + 2] - cMean[1];
      s2[0] += da * da; s2[1] += db * db;
    }
    cStd[0] = Math.sqrt(Math.max(1e-4, s2[0] / cnt));
    cStd[1] = Math.sqrt(Math.max(1e-4, s2[1] / cnt));
    for (j = 0; j < n; j += 3) {
      lab[j + 1] = (lab[j + 1] - cMean[0]) / cStd[0] * sStd[1] + sMean[1];
      lab[j + 2] = (lab[j + 2] - cMean[1]) / cStd[1] * sStd[2] + sMean[2];
    }
  }

  /* ================= 高频纹理强度（风格"笔触颗粒"） ================= */
  function styleGrainStd(lab, w, h) {
    var n = w * h, lum = new Float32Array(n);
    for (var p = 0; p < n; p++) lum[p] = lab[p * 3];
    var sum = 0, sum2 = 0, cnt = 0;
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        var blur = (lum[i - w - 1] + lum[i - w] + lum[i - w + 1] + lum[i - 1] + lum[i] + lum[i + 1] + lum[i + w - 1] + lum[i + w] + lum[i + w + 1]) / 9;
        var hf = lum[i] - blur;
        sum += hf; sum2 += hf * hf; cnt++;
      }
    }
    var mean = sum / cnt;
    return Math.sqrt(Math.max(1e-6, sum2 / cnt - mean * mean));
  }

  /* ================= Sobel 边缘 ================= */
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

  /* ================= Kuwahara 笔触合成 ================= */
  function kuwahara(rgb, w, h, R) {
    var out = new Uint8ClampedArray(rgb.length);
    var n = w * h, lum = new Float32Array(n);
    for (var p = 0; p < n; p++) lum[p] = (rgb[p * 4] * 0.299 + rgb[p * 4 + 1] * 0.587 + rgb[p * 4 + 2] * 0.114) / 3;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var bVar = 1e18, br = 0, bg = 0, bb = 0;
        for (var q = 0; q < 4; q++) {
          var x0 = (q & 1) ? x : x - R, y0 = (q & 2) ? y : y - R;
          var sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0, cnt = 0;
          for (var dy = 0; dy <= R; dy++) {
            var yy = clamp(y0 + dy, 0, h - 1);
            for (var dx = 0; dx <= R; dx++) {
              var xx = clamp(x0 + dx, 0, w - 1);
              var i = (yy * w + xx) * 4, pi = yy * w + xx;
              sr += rgb[i]; sg += rgb[i + 1]; sb += rgb[i + 2];
              sl += lum[pi]; sl2 += lum[pi] * lum[pi];
              cnt++;
            }
          }
          if (cnt) {
            var mr = sr / cnt, mg = sg / cnt, mb = sb / cnt, ml = sl / cnt;
            var v = sl2 / cnt - ml * ml;
            if (v < bVar) { bVar = v; br = mr; bg = mg; bb = mb; }
          }
        }
        var o = (y * w + x) * 4;
        out[o] = br; out[o + 1] = bg; out[o + 2] = bb; out[o + 3] = 255;
      }
    }
    return out;
  }

  /* ================= 纹理颗粒 ================= */
  function grainField(w, h) {
    var f = new Float32Array(w * h);
    for (var i = 0; i < w * h; i++) f[i] = Math.random() - 0.5;
    var g = new Float32Array(w * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var s = 0, c = 0;
        for (var dy = -1; dy <= 1; dy++) {
          var yy = clamp(y + dy, 0, h - 1);
          for (var dx = -1; dx <= 1; dx++) {
            var xx = clamp(x + dx, 0, w - 1);
            s += f[yy * w + xx]; c++;
          }
        }
        g[y * w + x] = s / c;
      }
    }
    return g;
  }

  /* ================= UI 引用 ================= */
  var slots = {
    content: $('#slotContent'), styleA: $('#slotStyleA'), styleB: $('#slotStyleB')
  };
  var runBtn = $('#runBtn'), pbar = $('#pbarFill'), plog = $('#plog'), progress = $('#progress');
  var cvResult = $('#cvResult'), cvOrig = $('#cvOrig');
  var cvEdges = $('#cvEdges'), cvPalette = $('#cvPalette');
  var compareEmpty = $('#compareEmpty'), edgesEmpty = $('#edgesEmpty'), paletteEmpty = $('#paletteEmpty');
  var strengthIn = $('#strength'), brushIn = $('#brush'), mixRatioIn = $('#mixRatio'), mixRow = $('#mixRow');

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
  function fillSlot(key, img, slot, thumb, meta, label) {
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
    meta.textContent = { content: '画了什么 · 保留其结构轮廓', styleA: '怎么画的 · 提供颜色与笔触', styleB: '加载后可与风格 A 按比例混合' }[key];
  }

  /* ================= 预设示例 ================= */
  var PRESETS = {
    starry: { content: 'assets/demo_town.jpg', styleA: 'assets/demo_starry.jpg', styleB: null, mix: null, label: '示例：小镇 × 星月夜' },
    scream: { content: 'assets/demo_town.jpg', styleA: 'assets/demo_scream.jpg', styleB: null, mix: null, label: '示例：小镇 × 呐喊' },
    mix: { content: 'assets/demo_town.jpg', styleA: 'assets/demo_starry.jpg', styleB: 'assets/demo_scream.jpg', mix: 50, label: '示例：双风格混合' }
  };
  document.querySelectorAll('.presets button').forEach(function (btn) {
    btn.addEventListener('click', function () { loadPreset(btn.getAttribute('data-preset')); });
  });
  function loadPreset(name) {
    var p = PRESETS[name];
    if (!p) return;
    var jobs = {
      content: loadSrc(p.content).then(function (im) {
        fillSlot('content', im, slots.content, slots.content.querySelector('.thumb'), slots.content.querySelector('.meta span'), '示例内容图');
      }),
      styleA: loadSrc(p.styleA).then(function (im) {
        fillSlot('styleA', im, slots.styleA, slots.styleA.querySelector('.thumb'), slots.styleA.querySelector('.meta span'), '示例风格图 A');
      })
    };
    if (p.styleB) {
      jobs.styleB = loadSrc(p.styleB).then(function (im) {
        fillSlot('styleB', im, slots.styleB, slots.styleB.querySelector('.thumb'), slots.styleB.querySelector('.meta span'), '示例风格图 B');
      });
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
  $('#brushOut').textContent = brushIn.value;
  strengthIn.addEventListener('input', function () { $('#strengthOut').textContent = strengthIn.value + '%'; });
  brushIn.addEventListener('input', function () { $('#brushOut').textContent = brushIn.value; });
  mixRatioIn.addEventListener('input', updateMixROut);
  document.querySelectorAll('#modeSeg button').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('#modeSeg button').forEach(function (x) { x.classList.remove('on'); });
      b.classList.add('on');
      state.mode = b.getAttribute('data-m');
    });
  });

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
      a.download = 'style-transfer-result.png';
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

    var mode = state.mode;
    var strength = (+strengthIn.value) / 100;
    var brushR = +brushIn.value;
    var hasB = !!IMG.styleB;
    var mixR = hasB ? (+mixRatioIn.value) / 100 : 0;

    var contentC = fitCanvas(IMG.content, 560);
    var styleAC = fitCanvas(IMG.styleA, 300);
    var styleBC = hasB ? fitCanvas(IMG.styleB, 300) : null;
    var w = contentC.width, h = contentC.height, N = w * h;

    log('▸ ' + (new Date()).toLocaleTimeString() + ' 开始合成 · ' + w + '×' + h + ' px', 'run');
    log('① 读取内容图与风格图（内容 ≤560px，风格 ≤300px）');

    frame().then(function () {
      /* ---- 内容特征：Sobel ---- */
      var ctxC = contentC.getContext('2d');
      var srcRGB = ctxC.getImageData(0, 0, w, h).data;
      var edges = sobel(srcRGB, w, h);
      drawEdges(edges, w, h);
      log('② 内容特征提取完成：Sobel 边缘图已生成（结构骨架）', 'ok');
      setBar(0.15);
      return frame();
    }).then(function () {
      /* ---- 风格统计 ---- */
      var sa = styleAC.getContext('2d').getImageData(0, 0, styleAC.width, styleAC.height);
      var sb = styleBC ? styleBC.getContext('2d').getImageData(0, 0, styleBC.width, styleBC.height) : null;
      var labA = new Float32Array(sa.width * sa.height * 3);
      rgb2labInto(sa.data, labA, labA.length);
      var stA = labStats(labA, labA.length);
      var cdfA = lumCDF(labA, labA.length);
      var grainA = styleGrainStd(labA, sa.width, sa.height);
      var stB = null, cdfB = null, grainB = 0;
      if (sb) {
        var labB = new Float32Array(sb.width * sb.height * 3);
        rgb2labInto(sb.data, labB, labB.length);
        stB = labStats(labB, labB.length);
        cdfB = lumCDF(labB, labB.length);
        grainB = styleGrainStd(labB, sb.width, sb.height);
      }
      // 混合两种风格（教材：按不同比例混合）
      var sMean = stA.mean.slice(), sStd = stA.std.slice(), cdfT = cdfA, grain = grainA;
      if (sb) {
        for (var k = 0; k < 3; k++) {
          sMean[k] = stA.mean[k] * (1 - mixR) + stB.mean[k] * mixR;
          sStd[k] = stA.std[k] * (1 - mixR) + stB.std[k] * mixR;
        }
        cdfT = blendCDF(cdfA, cdfB, mixR);
        grain = grainA * (1 - mixR) + grainB * mixR;
      }
      drawPalette(sa.data, sb ? sb.data : null, sb ? 1 : 0, sMean, sStd, mixR);
      log('③ 风格统计提取完成：Lab 均值/方差 + 亮度分布 + 笔触颗粒度' + (sb ? '（A:' + Math.round((1 - mixR) * 100) + '% / B:' + Math.round(mixR * 100) + '% 混合）' : ''), 'ok');
      setBar(0.3);
      return frame().then(function () { return { sMean: sMean, sStd: sStd, cdfT: cdfT, grain: grain, srcRGB: sa.data && null }; });
    }).then(function (pk) {
      /* ---- 颜色迁移 ---- */
      var ctx = contentC.getContext('2d');
      var srcRGB = ctx.getImageData(0, 0, w, h).data;
      var lab = new Float32Array(N * 3);
      rgb2labInto(srcRGB, lab, lab.length);
      matchLcdf(lab, lab.length, pk.cdfT);
      reinhardAB(lab, lab.length, pk.sMean, pk.sStd);
      var styled = new Uint8ClampedArray(N * 4);
      lab2rgbInto(lab, styled, N * 4);
      log('④ 颜色迁移完成：亮度直方图匹配 + a/b 通道 Reinhard 统计迁移', 'ok');
      setBar(0.55);
      return frame().then(function () { return { styled: styled, sMean: pk.sMean, sStd: pk.sStd, grain: pk.grain, edgesReady: true }; });
    }).then(function (pk) {
      /* ---- 笔触合成 ---- */
      var styled = pk.styled;
      if (mode !== 'color') {
        var R = mode === 'oil' ? Math.min(8, brushR + 2) : brushR;
        pk.styled = kuwahara(styled, w, h, R);
        log('⑤ Kuwahara 笔触合成完成（半径 ' + R + ' px，' + (mode === 'oil' ? '油画强化' : '色彩+笔触') + '）', 'ok');
      } else {
        log('⑤ 跳过笔触合成（仅色彩模式）', 'ok');
      }
      setBar(0.8);
      return frame().then(function () { return pk; });
    }).then(function (pk) {
      /* ---- 纹理颗粒 + 边缘保持 + 混合 ---- */
      var ctx = contentC.getContext('2d');
      var srcRGB = ctx.getImageData(0, 0, w, h).data;
      var edges = sobel(srcRGB, w, h); // 复用：为边缘保持再取一次（结果一致）
      var grain = grainField(w, h);
      var amp = clamp(pk.grain * 0.045, 0.02, 0.16) * strength;
      var out = pk.styled;
      for (var p = 0; p < N; p++) {
        var i = p * 4;
        var g = 1 + amp * grain[p] * 2;           // 风格颗粒调制
        var e = 1 - 0.30 * edges[p];              // 内容边缘保持（加深轮廓）
        var k = g * e;
        var r = out[i] * k, gg = out[i + 1] * k, b = out[i + 2] * k;
        // 与原图按强度混合
        out[i] = srcRGB[i] * (1 - strength) + r * strength;
        out[i + 1] = srcRGB[i + 1] * (1 - strength) + gg * strength;
        out[i + 2] = srcRGB[i + 2] * (1 - strength) + b * strength;
        out[i + 3] = 255;
      }
      log('⑥ 注入风格纹理颗粒 + 内容边缘保持 + 强度混合（' + Math.round(strength * 100) + '%）', 'ok');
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
        log('⑦ 合成完毕 · 耗时 ' + dt + ' s —— 拖动图片上方滑杆对比原图与结果', 'ok');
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
  function drawPalette(dataA, dataB, hasB, sMean, sStd, mixR) {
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
    var rows = hasB ? [ { d: dataA, y: 6, tag: 'A' }, { d: dataB, y: 114, tag: 'B' } ] : [ { d: dataA, y: 60, tag: 'A' } ];
    rows.forEach(function (row) {
      var cols = topColors(row.d, 4);
      var bw = (360 - 24 - 30 - 3 * 8) / 4;
      g.font = '11px Consolas, monospace';
      g.fillStyle = '#5b6275';
      g.fillText(row.tag === 'A' ? '风格A 主色' : '风格B 主色', 8, row.y + 14);
      cols.forEach(function (c, i) {
        g.fillStyle = c;
        g.fillRect(8 + i * (bw + 8), row.y + 20, bw, 62);
        g.strokeStyle = 'rgba(0,0,0,.12)';
        g.strokeRect(8 + i * (bw + 8) + .5, row.y + 20.5, bw, 62);
      });
    });
    g.fillStyle = '#5468e7';
    g.font = '11px Consolas, monospace';
    g.fillText('Lab μ=[L ' + sMean[0].toFixed(0) + ', a ' + sMean[1].toFixed(0) + ', b ' + sMean[2].toFixed(0) + ']  σ=[ ' +
      sStd[0].toFixed(0) + ' / ' + sStd[1].toFixed(0) + ' / ' + sStd[2].toFixed(0) + ' ]', 8, 208);
  }
})();
