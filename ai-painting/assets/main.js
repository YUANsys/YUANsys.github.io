// assets/main.js — 滚动高亮 / 入场动画 / 混合风格预览
(function () {
  'use strict';

  /* ---- 入场动画 ---- */
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    });
  }, { threshold: 0.12 });
  document.querySelectorAll('.reveal').forEach(function (el) { io.observe(el); });

  /* ---- 导航高亮 ---- */
  var links = document.querySelectorAll('.nav-links a');
  var secIO = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) {
        links.forEach(function (a) {
          a.classList.toggle('active', a.getAttribute('href') === '#' + e.target.id);
        });
      }
    });
  }, { rootMargin: '-30% 0px -60% 0px' });
  document.querySelectorAll('section.chapter').forEach(function (s) { secIO.observe(s); });

  /* ---- 混合风格预览（第 4 章） ---- */
  var mixA = document.getElementById('mixA');
  var mixB = document.getElementById('mixB');
  var mixSlider = document.getElementById('mixSlider');
  var mixVal = document.getElementById('mixVal');
  if (mixA && mixSlider) {
    var apply = function () {
      var b = mixSlider.value / 100;
      mixB.style.opacity = b.toFixed(2);
      mixVal.textContent = 'A ' + (100 - mixSlider.value) + '% : B ' + mixSlider.value + '%';
    };
    mixSlider.addEventListener('input', apply);
    apply();
  }
})();
