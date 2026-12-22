// assets/charts.js — 示例图"颜色指纹"对比：明度直方图（真实数据，页面加载时计算）
(function () {
  var style = getComputedStyle(document.documentElement);
  var accent = style.getPropertyValue('--accent').trim();
  var accent2 = style.getPropertyValue('--accent2').trim();
  var muted = style.getPropertyValue('--muted').trim();
  var rule = style.getPropertyValue('--rule').trim();
  var el = document.getElementById('chart-colors');
  if (!el || typeof echarts === 'undefined' || !window.PRESET_DATA) return;

  /* --- 最小 Lab 转换（仅统计用） --- */
  function labF(t) { return t > 0.008856 ? Math.cbrt(t) : (7.787 * t + 16 / 116); }
  function labStatsOf(data) {
    var s = [0, 0, 0], s2 = [0, 0, 0], n = data.length / 4;
    for (var i = 0; i < data.length; i += 4) {
      var r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
      r = r > 0.04045 ? Math.pow((r + 0.055) / 1.055, 2.4) : r / 12.92;
      g = g > 0.04045 ? Math.pow((g + 0.055) / 1.055, 2.4) : g / 12.92;
      b = b > 0.04045 ? Math.pow((b + 0.055) / 1.055, 2.4) : b / 12.92;
      var x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
      var y = r * 0.2126 + g * 0.7152 + b * 0.0722;
      var z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
      var fx = labF(x), fy = labF(y), fz = labF(z);
      var L = 116 * fy - 16, a = 500 * (fx - fy), bb = 200 * (fy - fz);
      s[0] += L; s[1] += a; s[2] += bb;
      s2[0] += L * L; s2[1] += a * a; s2[2] += bb * bb;
    }
    var mean = [s[0] / n, s[1] / n, s[2] / n];
    var std = [0, 1, 2].map(function (k) {
      return Math.sqrt(Math.max(1e-4, s2[k] / n - mean[k] * mean[k]));
    });
    return { mean: mean, std: std };
  }

  function loadImg(src) {
    return new Promise(function (res, rej) {
      var im = new Image();
      im.onload = function () { res(im); };
      im.onerror = rej;
      im.src = src;
    });
  }
  function pixelsOf(img, maxSide) {
    var sc = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    var w = Math.max(8, Math.round(img.naturalWidth * sc));
    var h = Math.max(8, Math.round(img.naturalHeight * sc));
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var g = c.getContext('2d');
    g.drawImage(img, 0, 0, w, h);
    return g.getImageData(0, 0, w, h).data;
  }

  Promise.all([
    loadImg(window.PRESET_DATA.town),
    loadImg(window.PRESET_DATA.starry)
  ]).then(function (imgs) {
    var townData = pixelsOf(imgs[0], 220);
    var starryData = pixelsOf(imgs[1], 220);

    /* --- L 通道直方图（16 级，像素占比 %） --- */
    var bins = 16;
    function lumHist(data) {
      var hist = new Array(bins).fill(0);
      var n = data.length / 4;
      for (var i = 0; i < data.length; i += 4) {
        var yv = (data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722) / 255;
        hist[Math.min(bins - 1, Math.floor(yv * bins))]++;
      }
      return hist.map(function (v) { return +(v / n * 100).toFixed(1); });
    }
    var townHist = lumHist(townData);
    var starryHist = lumHist(starryData);

    /* --- Lab 统计说明行 --- */
    var stTown = labStatsOf(townData), stStarry = labStatsOf(starryData);
    function fmt(st) {
      return 'μ=(' + st.mean.map(function (v) { return v.toFixed(0); }).join(', ') + ') σ=(' +
        st.std.map(function (v) { return v.toFixed(0); }).join(', ') + ')';
    }
    var statsEl = document.getElementById('colorStats');
    if (statsEl) {
      statsEl.textContent = '小镇照片  ' + fmt(stTown) + '   |   星月夜  ' + fmt(stStarry) +
        '   （Lab 三通道的均值与标准差）';
    }

    /* --- ECharts 柱状对比 --- */
    var chart = echarts.init(el, null, { renderer: 'svg' });
    chart.setOption({
      animation: false,
      grid: { top: 42, left: 50, right: 24, bottom: 46 },
      tooltip: {
        trigger: 'axis', appendToBody: true,
        valueFormatter: function (v) { return v + ' %'; }
      },
      legend: { data: ['小镇照片（白天）', '星月夜（夜晚）'], textStyle: { color: muted }, top: 0 },
      xAxis: {
        type: 'category', name: '明度 L（暗 → 亮）', nameLocation: 'middle', nameGap: 28,
        nameTextStyle: { color: muted },
        data: ['0', '16', '32', '48', '64', '80', '96', '112', '128', '144', '160', '176', '192', '208', '224', '240'],
        axisLine: { lineStyle: { color: rule } },
        axisLabel: { color: muted, interval: 1 }
      },
      yAxis: {
        type: 'value', name: '像素占比（%）', nameTextStyle: { color: muted },
        axisLine: { show: false }, splitLine: { lineStyle: { color: rule } },
        axisLabel: { color: muted }
      },
      series: [
        {
          name: '小镇照片（白天）', type: 'bar', barGap: 0, barMaxWidth: 18,
          data: townHist,
          itemStyle: { color: accent, opacity: .9 }
        },
        {
          name: '星月夜（夜晚）', type: 'bar', barMaxWidth: 18,
          data: starryHist,
          itemStyle: { color: accent2, opacity: .9 }
        }
      ]
    });
    window.addEventListener('resize', function () { chart.resize(); });
  }).catch(function () {
    var statsEl = document.getElementById('colorStats');
    if (statsEl) statsEl.textContent = '示例图统计计算失败（不影响下方演示）';
  });
})();
