// assets/charts.js — 层深 vs 内容/风格保留度 概念曲线
(function () {
  var style = getComputedStyle(document.documentElement);
  var accent = style.getPropertyValue('--accent').trim();
  var accent2 = style.getPropertyValue('--accent2').trim();
  var ink = style.getPropertyValue('--ink').trim();
  var muted = style.getPropertyValue('--muted').trim();
  var rule = style.getPropertyValue('--rule').trim();
  var el = document.getElementById('chart-layers');
  if (!el || typeof echarts === 'undefined') return;

  var chart = echarts.init(el, null, { renderer: 'svg' });
  chart.setOption({
    animation: false,
    grid: { top: 40, left: 50, right: 30, bottom: 42 },
    tooltip: {
      trigger: 'axis', appendToBody: true,
      valueFormatter: function (v) { return v + ' %'; }
    },
    legend: { data: ['内容保留度', '风格捕捉度'], textStyle: { color: muted }, top: 0 },
    xAxis: {
      type: 'category', name: '卷积层（由浅到深）', nameLocation: 'middle', nameGap: 28,
      nameTextStyle: { color: muted },
      data: ['conv1_1', 'conv2_1', 'conv3_1', 'conv4_1', 'conv5_1'],
      axisLine: { lineStyle: { color: rule } },
      axisLabel: { color: muted, fontFamily: 'JetBrains Mono, Consolas, monospace' }
    },
    yAxis: {
      type: 'value', max: 100, name: '相对程度（%）', nameTextStyle: { color: muted },
      axisLine: { show: false }, splitLine: { lineStyle: { color: rule } },
      axisLabel: { color: muted }
    },
    series: [
      {
        name: '内容保留度', type: 'line', smooth: true, symbol: 'circle', symbolSize: 8,
        data: [100, 78, 52, 30, 18],
        lineStyle: { color: accent, width: 3 },
        itemStyle: { color: accent },
        areaStyle: { color: accent, opacity: 0.08 },
        markLine: {
          silent: true, symbol: 'none', label: { color: muted, fontSize: 11 },
          lineStyle: { color: rule, type: 'dashed' }
        }
      },
      {
        name: '风格捕捉度', type: 'line', smooth: true, symbol: 'circle', symbolSize: 8,
        data: [15, 35, 58, 80, 95],
        lineStyle: { color: accent2, width: 3 },
        itemStyle: { color: accent2 },
        areaStyle: { color: accent2, opacity: 0.08 }
      }
    ]
  });
  window.addEventListener('resize', function () { chart.resize(); });
})();
