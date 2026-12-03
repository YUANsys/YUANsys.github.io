// assets/main.js — 滚动高亮 / 入场动画 / 测验 / 混合风格预览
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

  /* ---- 思考与讨论测验 ---- */
  var score = 0, answered = 0;
  var scoreEl = document.getElementById('quizScore');
  var items = document.querySelectorAll('#quizBox .quiz-item');
  function check(item, btn) {
    if (item.classList.contains('done')) return;
    var right = item.getAttribute('data-ans');
    var pick = btn.getAttribute('data-v');
    var fb = item.querySelector('.fb');
    var ok = pick === right;
    if (ok) {
      btn.classList.add('sel-right');
      fb.className = 'fb ok';
      fb.textContent = right === 'c' ? '✔ 正确——鹿、草原都是"画了什么"，属于内容。'
                                     : '✔ 正确——色彩渐变与光影是"怎么画"，属于风格。';
      score++;
    } else {
      btn.classList.add('sel-wrong');
      fb.className = 'fb no';
      fb.textContent = right === 'c' ? '✘ 再想想：这句说的是"画了什么"（事物本身），所以是内容。'
                                     : '✘ 再想想：这句说的是颜色与光影的"呈现方式"，所以是风格。';
    }
    item.classList.add('done');
    answered++;
    scoreEl.textContent = score;
  }
  items.forEach(function (item) {
    item.querySelectorAll('.qbtn').forEach(function (btn) {
      btn.addEventListener('click', function () { check(item, btn); });
    });
  });
  var resetBtn = document.getElementById('quizReset');
  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      score = 0; answered = 0; scoreEl.textContent = '0';
      items.forEach(function (item) {
        item.classList.remove('done');
        item.querySelectorAll('.qbtn').forEach(function (b) { b.classList.remove('sel-right', 'sel-wrong'); });
      });
    });
  }
})();
