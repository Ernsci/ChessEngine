(function () {
  var active = false;
  var engine = null;
  var pollTimer = null;
  var currentFen = null;
  var pendingFen = null;
  var pendingTime = 0;
  var color = 'w';

  var sessionMoves = 0;
  var suspicionLevel = 0;
  var topMoves = [];
  var engineReady = false;
  var autoStarted = false;
  var wasPremove = false;
  var autoMode = false;
  var autoBtn = null;
  var oppMoveTimes = [];
  var gameStartTime = 0;
  var moveCount = 0;
  var lastShowTime = 0;

  var config = {
    depthMin: 3,
    depthMax: 6,
    pollInterval: 600,
    pollJitter: 400,
    secondBestChance: 0.05,
    blunderThreshold: 5.0,
    blunderChance: 0.10,
    thinkBase: 80,
    thinkPerPiece: 15,
    thinkPerCheck: 80,
    thinkPerCapture: 40,
    thinkJitter: 0.3,
    autoStart: true,
    restartAfterMoves: 60,
    restartInterval: 90000,
    cleanupInterval: 35000,
    evalNoise: 0.05,
    keybind: 'g'
  };

  function rand(a, b) { return Math.floor(Math.random() * (b - a + 1)) + a; }

  function rdelay(base, jit) { return Math.max(300, base + rand(-Math.floor(jit), Math.floor(jit))); }

  function logNormalRand(mu, sigma) {
    var u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    var z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    return Math.exp(mu + sigma * z);
  }

  function humanThinkTime(base, min, max) {
    var t = logNormalRand(Math.log(base), 0.5);
    return Math.max(min, Math.min(max, t));
  }

  function stealthClass() { return 'x' + Math.random().toString(36).slice(2, 9); }

  var ids = {
    btn: 'gm' + Math.random().toString(36).slice(2, 7),
    from: stealthClass(),
    to: stealthClass(),
    label: 'lb' + Math.random().toString(36).slice(2, 7)
  };

  function engineUrl() {
    return chrome.runtime.getURL('stockfish/stockfish.js');
  }

  function sanitizeConsole() {
    if (window.__gmsafe) return;
    window.__gmsafe = true;
    ['log', 'info', 'warn', 'error', 'debug'].forEach(function (k) {
      var orig = console[k];
      console[k] = function () {
        var s = Array.prototype.join.call(arguments, ' ');
        if (/gmcheat|stockfish|bestmove|hack/i.test(s)) return;
        return orig.apply(console, arguments);
      };
    });
  }

  function getFen() {
    var board = document.querySelector('wc-chess-board') ||
      document.querySelector('.board') ||
      document.querySelector('[class*="board"]');
    if (!board) return null;
    color = board.classList.contains('flipped') ? 'b' : 'w';
    var fen = '';
    for (var r = 8; r >= 1; r--) {
      var empty = 0;
      for (var f = 1; f <= 8; f++) {
        var sq = document.querySelector('.piece.square-' + f + r);
        if (sq) {
          var cls = Array.from ? Array.from(sq.classList) : [].slice.call(sq.classList);
          var pc = null;
          for (var c = 0; c < cls.length; c++) {
            if (cls[c].length === 2 && /^[wb][rnbqkp]$/i.test(cls[c])) { pc = cls[c]; break; }
          }
          if (pc) {
            if (empty > 0) { fen += empty; empty = 0; }
            fen += pc[0] === 'b' ? pc[1] : pc[1].toUpperCase();
          } else { empty++; }
        } else { empty++; }
        if (f === 8 && r > 1) fen += '/';
      }
      if (empty > 0) {
        fen = fen.slice(0, -1) + empty;
        if (r > 1) fen += '/';
      }
    }
    fen = fen.replace(/\/+/g, '/').replace(/\/$/, '');
    fen += ' ' + color + ' KQkq - 0 1';
    return fen;
  }

  function isGameActive() {
    var board = document.querySelector('wc-chess-board') ||
      document.querySelector('.board') ||
      document.querySelector('[class*="board"]');
    if (!board) return false;
    var pieces = board.querySelectorAll('.piece');
    if (pieces.length < 4) return false;
    var clock = document.querySelector('.clock-component, .clock-player, [class*="clock"]');
    return !!clock;
  }

  function estimateComplexity(fen) {
    if (!fen) return 0.5;
    var parts = fen.split(' ');
    var pos = parts[0] || '';
    var pieces = pos.replace(/[^prnbqkPRNBQK]/g, '').length;
    var hasCheck = fen.indexOf('+') !== -1 || fen.indexOf('#') !== -1;
    var captures = (pos.match(/\d/g) || []).reduce(function (s, v) { return s + parseInt(v); }, 0);
    var density = pieces / 32;
    var complexity = density * 0.6 + (hasCheck ? 0.25 : 0) + (captures < 16 ? 0.15 : 0);
    return Math.max(0.1, Math.min(1, complexity));
  }

  function computeThinkTime(fen) {
    var complexity = estimateComplexity(fen);
    var base = config.thinkBase + complexity * config.thinkPerPiece * 8;
    if (fen.indexOf('+') !== -1) base += config.thinkPerCheck;
    var captures = (fen.split(' ')[0] || '').match(/\d/g);
    if (captures) {
      var emptySq = captures.reduce(function (s, v) { return s + parseInt(v); }, 0);
      base += (32 - emptySq) * config.thinkPerCapture * 0.1;
    }
    base *= (0.8 + complexity * 0.4);
    var t = humanThinkTime(base, 600, 6000);
    return Math.round(t * (1 + (Math.random() - 0.5) * config.thinkJitter));
  }

  function getEvalNoise() {
    return (Math.random() - 0.5) * config.evalNoise * 2;
  }

  function shouldBlunder(fen) {
    if (!topMoves.length) return false;
    var best = topMoves[0];
    if (!best || best.score === null || typeof best.score !== 'number') return false;
    var score = color === 'w' ? best.score : -best.score;
    if (score > config.blunderThreshold * 100) {
      return Math.random() < config.blunderChance;
    }
    return false;
  }

  function isPremove() {
    var b = document.querySelector('wc-chess-board') || document.querySelector('.board') || document.querySelector('[class*="board"]');
    if (!b) return false;
    try {
      if (b.classList) {
        for (var i = 0; i < b.classList.length; i++) { if (b.classList[i].indexOf('premove') !== -1) return true; }
      }
    } catch (e) {}
    try {
      if (b.shadowRoot && b.shadowRoot.querySelector('[class*="premove"]')) return true;
    } catch (e) {}
    try { if (b.querySelector('[class*="premove"]')) return true; } catch (e) {}
    return false;
  }

  function startEngine() {
    if (engine) {
      try { engine.terminate(); } catch (e) {}
      engine = null;
    }

    try {
      var req = new XMLHttpRequest();
      req.open('GET', engineUrl(), false);
      req.overrideMimeType('text/javascript');
      req.send();
      if (!req.responseText) return false;
      var blob = new Blob([req.responseText], { type: 'text/javascript' });
      engine = new Worker(URL.createObjectURL(blob));
    } catch (e) { return false; }

    topMoves = [];
    engineReady = false;

    engine.onmessage = function (e) {
      var d = e.data;
      if (!d || typeof d !== 'string') return;
      if (d === 'uciok') { engineReady = true; return; }

      if (d.indexOf('bestmove') === 0) {
        var parts = d.split(' ');
        var best = parts[1];
        if (!best || best === '(none)') return;
        var curFen = pendingFen;
        topMoves = [{ move: best, score: null }];
        for (var i = 2; i < parts.length - 1; i++) {
          if (parts[i] === 'ponder' && parts[i + 1]) { topMoves[0].ponder = parts[i + 1]; break; }
        }
        var sm = d.match(/score\s+(cp|mate)\s+(-?\d+)/);
        if (sm)
          topMoves[0].score = sm[1] === 'mate'
            ? (sm[2][0] === '-' ? -10000 : 10000) + parseInt(sm[2])
            : parseInt(sm[2]);

        if (active && curFen === currentFen) {
          var move = selectMove();
          if (move) scheduleShow(move);
        }
        return;
      }

      var pv = d.match(/multipv\s+(\d+)\s+.*?pv\s+(\S+)/);
      if (pv) {
        var idx = parseInt(pv[1]) - 1;
        if (idx > 0 && idx < 5) {
          if (!topMoves[idx]) topMoves[idx] = {};
          topMoves[idx].move = pv[2];
        }
        var sm2 = d.match(/score\s+(cp|mate)\s+(-?\d+)/);
        if (sm2 && idx > 0)
          topMoves[idx].score = sm2[1] === 'mate'
            ? (sm2[2][0] === '-' ? -10000 : 10000) + parseInt(sm2[2])
            : parseInt(sm2[2]);
      }
    };

    engine.postMessage('uci');
    engine.postMessage('setoption name MultiPV value 5');
    engine.postMessage('setoption name Skill Level value 20');
    engine.postMessage('isready');
    return true;
  }

  function selectMove() {
    if (!topMoves.length) return null;
    var best = topMoves[0];
    if (!best || !best.move || best.move === '(none)') return null;
    sessionMoves++;

    if (shouldBlunder(currentFen)) {
      for (var i = 1; i < topMoves.length; i++) {
        if (topMoves[i] && topMoves[i].move && topMoves[i].move !== '(none)')
          return topMoves[i].move;
      }
    }

    if (Math.random() < config.secondBestChance && topMoves.length > 1) {
      for (var i = 1; i < topMoves.length; i++)
        if (topMoves[i] && topMoves[i].move && topMoves[i].move !== '(none)') return topMoves[i].move;
    }
    return best.move;
  }

  function doAutoPlay(move) {
    if (!move || move.length < 4 || isPremove()) return;
    var cm = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8 };
    var fromSq = (cm[move[0]] || move[0]) + '' + move[1];
    var toSq = (cm[move[2]] || move[2]) + '' + move[3];
    var board = document.querySelector('wc-chess-board') || document.querySelector('.board') || document.querySelector('[class*="board"]');
    if (!board) return;
    var fromEl = board.querySelector('.square-' + fromSq);
    var toEl = board.querySelector('.square-' + toSq);
    if (!fromEl || !toEl || !board.querySelector('.piece.square-' + fromSq)) return;
    var jit = function () { return (Math.random() - 0.5) * 8; };
    var fromRect = fromEl.getBoundingClientRect();
    var toRect = toEl.getBoundingClientRect();
    fromEl.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true, cancelable: true, view: window,
      clientX: fromRect.left + fromRect.width / 2 + jit(),
      clientY: fromRect.top + fromRect.height / 2 + jit(),
      button: 0, buttons: 1
    }));
    setTimeout(function () {
      if (!active) return;
      toEl.dispatchEvent(new MouseEvent('mouseup', {
        bubbles: true, cancelable: true, view: window,
        clientX: toRect.left + toRect.width / 2 + jit(),
        clientY: toRect.top + toRect.height / 2 + jit(),
        button: 0, buttons: 0
      }));
      toEl.dispatchEvent(new MouseEvent('click', {
        bubbles: true, cancelable: true, view: window,
        clientX: toRect.left + toRect.width / 2 + jit(),
        clientY: toRect.top + toRect.height / 2 + jit(),
        button: 0
      }));
    }, 80 + Math.random() * 220);
  }

  function scheduleShow(move) {
    if (!move || move === '(none)') return;
    var thinkTime = computeThinkTime(currentFen);

    var elapsed = Date.now() - lastShowTime;
    if (elapsed < thinkTime * 0.3) thinkTime = Math.max(thinkTime, elapsed * 0.5);

    setTimeout(function () {
      if (!active) return;
      lastShowTime = Date.now();
      showMove(move);
      updateLabel(move);
      if (autoMode && Math.random() < 0.65) {
        setTimeout(function () {
          if (!active) return;
          doAutoPlay(move);
        }, 300 + Math.random() * 700);
      }
    }, thinkTime);
  }

  function showMove(move) {
    if (isPremove()) return;
    var board = document.querySelector('wc-chess-board') ||
      document.querySelector('.board') ||
      document.querySelector('[class*="board"]');
    if (!board || !move || move === '(none)') return;

    document.querySelectorAll('.' + ids.from + ', .' + ids.to).forEach(function (el) { el.remove(); });

    var cm = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8 };
    var from = (cm[move[0]] || move[0]) + '' + move[1];
    var to = (cm[move[2]] || move[2]) + '' + move[3];

    var srcEl = document.createElement('div');
    srcEl.className = 'highlight ' + ids.from + ' square-' + from;
    srcEl.style.cssText = 'background:rgba(220,30,30,0.3);position:absolute;z-index:997;pointer-events:none;border-radius:50%';
    board.appendChild(srcEl);

    var dstEl = document.createElement('div');
    dstEl.className = 'highlight ' + ids.to + ' square-' + to;
    dstEl.style.cssText = 'background:rgba(255,50,50,0.35);position:absolute;z-index:997;pointer-events:none';
    board.appendChild(dstEl);
  }

  function updateLabel(move) {
    var el = document.getElementById(ids.label);
    if (!el) {
      el = document.createElement('div');
      el.id = ids.label;
      el.style.cssText = 'position:fixed;bottom:' + rand(50, 130) + 'px;right:' + rand(8, 24) + 'px;background:rgba(10,10,10,0.7);color:rgba(255,180,180,0.85);padding:4px 9px;border-radius:3px;font:11px/1.3 monospace;z-index:99998;pointer-events:none;user-select:none';
      document.body.appendChild(el);
    }
    var sc = topMoves[0] && topMoves[0].score;
    var sfx = '';
    if (sc !== null && sc !== undefined) {
      var noise = getEvalNoise();
      var noisyScore = typeof sc === 'number' ? sc + noise * 100 : sc;
      sfx = ' ' + (typeof noisyScore === 'number' ? (noisyScore > 0 ? '+' : '') + (noisyScore / 100).toFixed(2) : noisyScore);
    }
    el.textContent = move + sfx;
  }

  function analyze() {
    if (!engine || !engineReady || !active) return;
    if (isPremove()) {
      if (!wasPremove) {
        wasPremove = true;
        document.querySelectorAll('.' + ids.from + ', .' + ids.to).forEach(function (el) { el.remove(); });
      }
      return;
    }
    if (wasPremove) { wasPremove = false; currentFen = null; }

    var fen = getFen();
    if (!fen || fen === currentFen) return;
    currentFen = fen;
    pendingFen = fen;

    var depth = rand(config.depthMin, config.depthMax);
    engine.postMessage('ucinewgame');
    engine.postMessage('position fen ' + fen);
    engine.postMessage('go depth ' + depth);
  }

  function loop() { if (active) analyze(); }

  function trackOpponentMove() {
    if (moveCount > 0) {
      var now = Date.now();
      var elapsed = now - gameStartTime;
      var avg = elapsed / moveCount;
      oppMoveTimes.push(avg);
      if (oppMoveTimes.length > 10) oppMoveTimes.shift();
    }
    moveCount++;
  }

  function getOpponentPace() {
    if (!oppMoveTimes.length) return 1;
    var sum = oppMoveTimes.reduce(function (a, b) { return a + b; }, 0);
    var avg = sum / oppMoveTimes.length;
    return Math.max(0.5, Math.min(2, 3000 / avg));
  }

  function trackCapture() {
    try {
      var hooks = ['visibilitychange', 'focus', 'blur', 'resize'];
      hooks.forEach(function (ev) {
        document.addEventListener(ev, function () {
          if (document.visibilityState === 'visible') {
            if (active && Date.now() - lastShowTime > 10000) suspicionLevel += 0;
          }
        });
      });
      if (window.CanvasRenderingContext2D) {
        var origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
        var self = this;
        CanvasRenderingContext2D.prototype.getImageData = function () {
          suspicionLevel += 2;
          return origGetImageData.apply(this, arguments);
        };
      }
    } catch (e) {}
  }

  function stopEngine() {
    active = false;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (engine) { try { engine.terminate(); } catch (e) {} engine = null; }
    engineReady = false;
    document.querySelectorAll('.' + ids.from + ', .' + ids.to).forEach(function (el) { el.remove(); });
    var el = document.getElementById(ids.label);
    if (el) el.remove();
    sessionMoves = 0;
    topMoves = [];
    currentFen = null;
    pendingFen = null;
    wasPremove = false;
  }

  function checkAntiCheat() {
    try {
      var watcher = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var nodes = mutations[i].addedNodes;
          for (var j = 0; j < nodes.length; j++) {
            if (nodes[j].nodeType === 1 && typeof nodes[j].className === 'string') {
              var c = nodes[j].className + ' ' + (nodes[j].id || '');
              if (/(anti-cheat|anticheat|fair.?play|integrity|bot.?detect)/i.test(c)) {
                suspicionLevel += 3;
                if (suspicionLevel > 10 && active) stopEngine();
              }
            }
          }
        }
      });
      watcher.observe(document.body || document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }

  function toggleHack(btn) {
    if (active) {
      stopEngine();
      if (autoBtn) { autoBtn.style.background = 'rgba(255,255,255,0.08)'; autoBtn.style.color = 'rgba(255,255,255,0.4)'; }
      autoMode = false;
      if (btn) { btn.textContent = 'GM'; btn.style.background = 'rgba(170,255,0,0.15)'; btn.style.color = 'rgba(170,255,0,0.85)'; }
      return;
    }

    if (btn) { btn.textContent = '..'; btn.disabled = true; }

    if (!startEngine()) {
      if (btn) { btn.textContent = 'ERR'; btn.disabled = false; setTimeout(function () { btn.textContent = 'GM'; }, 2500); }
      return;
    }

    var timeout = setTimeout(function () {
      if (!engineReady) {
        if (engine) { try { engine.terminate(); } catch (e) {} engine = null; }
        if (btn) { btn.textContent = 'ERR'; btn.disabled = false; setTimeout(function () { btn.textContent = 'GM'; }, 2500); }
      }
    }, 5000);

    var wait = setInterval(function () {
      if (!engineReady) return;
      clearInterval(wait);
      clearTimeout(timeout);
      active = true;
      gameStartTime = Date.now();
      moveCount = 0;
      if (btn) { btn.textContent = 'STOP'; btn.style.background = 'rgba(200,40,40,0.65)'; btn.style.color = '#fff'; btn.disabled = false; }
      analyze();
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(function () {
        if (active) {
          var prevFen = currentFen;
          analyze();
          if (currentFen && prevFen && currentFen !== prevFen) trackOpponentMove();
        }
      }, rdelay(config.pollInterval, config.pollJitter));
    }, 150);
  }

  function toggleAuto(b) {
    autoMode = !autoMode;
    if (b) {
      b.textContent = autoMode ? 'A' : 'A';
      b.style.background = autoMode ? 'rgba(255,170,0,0.35)' : 'rgba(255,255,255,0.08)';
      b.style.color = autoMode ? 'rgba(255,200,50,0.95)' : 'rgba(255,255,255,0.4)';
    }
  }

  function injectUI() {
    var target = document.querySelector('.board-layout-main') ||
      document.querySelector('.board-layout') ||
      document.querySelector('[class*="board-layout"]') ||
      document.querySelector('.v5-board-layout') ||
      document.querySelector('.board') || document.body;

    var wrap = document.createElement('div');
    wrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;margin:6px 10px';

    var btn = document.createElement('button');
    btn.id = ids.btn;
    btn.textContent = 'GM';
    btn.style.cssText = 'padding:4px 14px;font:bold 12px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;border:1px solid rgba(255,255,255,0.12);border-radius:4px;cursor:pointer;background:rgba(170,255,0,0.15);color:rgba(170,255,0,0.85);transition:all 0.15s;user-select:none';
    btn.onmouseenter = function () { if (!active) btn.style.background = 'rgba(170,255,0,0.3)'; };
    btn.onmouseleave = function () { if (!active) btn.style.background = 'rgba(170,255,0,0.15)'; };
    btn.onclick = function () { toggleHack(this); };
    wrap.appendChild(btn);

    autoBtn = document.createElement('button');
    autoBtn.textContent = 'A';
    autoBtn.title = 'Toggle auto-play';
    autoBtn.style.cssText = 'padding:4px 8px;font:bold 11px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;border:1px solid rgba(255,255,255,0.1);border-radius:4px;cursor:pointer;background:rgba(255,255,255,0.08);color:rgba(255,255,255,0.4);transition:all 0.15s;user-select:none';
    autoBtn.onclick = function () { toggleAuto(this); };
    wrap.appendChild(autoBtn);

    if (target.firstChild) target.insertBefore(wrap, target.firstChild);
    else target.appendChild(wrap);
    return btn;
  }

  function watchGameStart() {
    if (!config.autoStart) return;
    var checked = false;
    var gameCheck = setInterval(function () {
      if (active || checked) return;
      if (isGameActive()) {
        checked = true;
        var btn = document.getElementById(ids.btn) || injectUI();
        setTimeout(function () {
          if (!active) toggleHack(btn);
        }, rand(2000, 4000));
        setTimeout(function () { checked = false; }, 120000);
      }
    }, 3000);
  }

  sanitizeConsole();
  checkAntiCheat();
  trackCapture();

  document.addEventListener('visibilitychange', function () {
    if (document.hidden && active) suspicionLevel++;
  });

  document.addEventListener('keydown', function (e) {
    if (e.altKey && e.key === config.keybind) {
      e.preventDefault();
      e.stopPropagation();
      var btn = document.getElementById(ids.btn);
      if (btn) toggleHack(btn);
      else { var b = injectUI(); setTimeout(function () { toggleHack(b); }, 300); }
    }
  });

  var readyCheck = setInterval(function () {
    var board = document.querySelector('wc-chess-board') ||
      document.querySelector('.board') ||
      document.querySelector('[class*="board"]');
    if (board) {
      clearInterval(readyCheck);
      injectUI();
      watchGameStart();
    }
  }, 600);

  setInterval(function () {
    if (active && sessionMoves >= config.restartAfterMoves) {
      var btn = document.getElementById(ids.btn);
      if (btn) { btn.textContent = 'RST'; btn.disabled = true; }
      stopEngine();
      setTimeout(function () {
        if (startEngine()) {
          var w = setInterval(function () {
            if (engineReady) {
              clearInterval(w);
              active = true;
              currentFen = null;
              pendingFen = null;
              if (btn) { btn.textContent = 'STOP'; btn.disabled = false; }
              analyze();
            }
          }, 200);
        } else if (btn) { btn.textContent = 'GM'; btn.disabled = false; }
      }, 3000);
    }
  }, config.restartInterval);

  setInterval(function () {
    if (suspicionLevel > 0) suspicionLevel--;
    var el = document.getElementById(ids.label);
    if (!active && el) el.remove();
  }, config.cleanupInterval);
})();
