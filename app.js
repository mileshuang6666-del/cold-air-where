/* 冷氣在哪裡：介面與資料流程。
   三個決策節點：清單與地圖（快速篩選）→ 地點資訊（進入前確認）→ 回報（維持資訊即時性）。
   回報目前存在這台裝置的瀏覽器（localStorage），換成共用後端時只需要改 Store。 */
(function () {
  'use strict';

  var CAL = window.CAL;
  var DEFAULT_CENTER = { lat: 25.0478, lon: 121.517 }; // 台北車站，定位失敗時使用
  var RADIUS = 900;
  var OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  var REMOTE_DEADLINE = 20000; // 即時查詢最多等 20 秒：三台公開伺服器接力同時問，誰先回用誰
  var HEDGE_MS = 4000;         // 前一台 4 秒還沒回就再問下一台
  var poiIndex = null; // data/poi/index.json：台灣預先抓好的地點區塊
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var $ = function (s) { return document.querySelector(s); };

  /** 建立元素。文字一律用 textContent，地圖資料不會被當成 HTML。 */
  function el(tag, attrs) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return n;
  }

  /* ---------- 回報儲存 ---------- */
  var KEY = 'cal:reports:v1';
  var Store = {
    all: function () { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } },
    save: function (a) { try { localStorage.setItem(KEY, JSON.stringify(a.slice(-300))); } catch (e) { /* 無痕模式等情況 */ } },
    list: function (placeId) { return this.all().filter(function (r) { return r.placeId === placeId; }); },
    add: function (r) {
      var cutoff = Date.now() - 24 * 3600 * 1000;
      var a = this.all().filter(function (x) { return x.t > cutoff; });
      a.push(r);
      this.save(a);
    },
    clearDemo: function () { this.save(this.all().filter(function (r) { return !r.demo; })); },
    hasDemo: function () { return this.all().some(function (r) { return r.demo; }); }
  };

  /* ---------- 狀態 ---------- */
  var state = {
    center: DEFAULT_CENTER, loadedCenter: DEFAULT_CENTER, user: null,
    places: [], sums: new Map(), sort: 'best', selected: null, arrival: false,
    view: 'list', snap: 'half', loading: true, error: null, notice: '', justReported: false
  };

  /* ---------- 地圖 ---------- */
  var map = L.map('map', { zoomControl: false }).setView([DEFAULT_CENTER.lat, DEFAULT_CENTER.lon], 16);
  // 手機用兩指縮放；只有滑鼠才顯示縮放按鈕
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) L.control.zoom({ position: 'topright' }).addTo(map);
  // 圖磚：OpenStreetMap 標準圖磚（依其使用政策標示來源），用 CSS 濾鏡調成淺藍灰底圖
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> 貢獻者'
  }).addTo(map);
  var pinLayer = L.layerGroup().addTo(map);
  var meMarker = null;

  function moveTo(lat, lon, zoom) {
    var z = zoom || map.getZoom();
    if (reduceMotion) map.setView([lat, lon], z, { animate: false });
    else map.flyTo([lat, lon], z, { duration: 0.6 });
  }

  /* 圖示：同一套線條（24 格、圓角端點） */
  var ICONS = {
    snow: '<path d="M12 2.5v19M3.8 7.25l16.4 9.5M20.2 7.25L3.8 16.75M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5"/>',
    mild: '<path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2M9.6 4.6A2 2 0 1 1 11 8H2M12.6 19.4A2 2 0 1 0 14 16H2"/>',
    heat: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8"/>',
    full: '<circle cx="12" cy="12" r="8.5"/><path d="M6 18L18 6"/>',
    cafe: '<path d="M5 9h11v5.5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16M8.5 3.5v2.5M12.5 3.5v2.5"/>',
    shop: '<path d="M4 9.5l1.6-5.5h12.8L20 9.5M5 12.5V20h14v-7.5"/><path d="M4 9.5a2.67 2.67 0 0 0 5.33 0 2.67 2.67 0 0 0 5.34 0 2.67 2.67 0 0 0 5.33 0M10 20v-4.5h4V20"/>',
    seat: '<path d="M20 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v3"/><path d="M2 11v5a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v2H6v-2a2 2 0 0 0-4 0zM4 18v2M20 18v2"/>',
    locate: '<path d="M21 3L3.5 10.2l7.2 3.1 3.1 7.2z"/>',
    pin: '<path d="M20 10c0 5-5.5 10.2-7.4 11.8a1 1 0 0 1-1.2 0C9.5 20.2 4 15 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
    search: '<circle cx="11" cy="11" r="7.5"/><path d="M20.5 20.5l-4.2-4.2"/>',
    arrow: '<path d="M5 12h14M12.5 5.5L19 12l-6.5 6.5"/>',
    back: '<path d="M15 5.5L8.5 12l6.5 6.5"/>',
    next: '<path d="M9 5.5l6.5 6.5L9 18.5"/>',
    check: '<path d="M20 6.5L9.5 17 4 11.5"/>',
    close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    walk: '<circle cx="13" cy="4.5" r="1.75"/><path d="M9.5 21l2-5.5-2.5-2.5 1.5-5 3 3 3 1M10.5 8L7 9.5v3M14 15.5l1.5 5.5"/>'
  };
  function icon(name) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + ICONS[name] + '</svg>';
  }
  /** 一個地點現在的狀態：圖示、文字、色調（c3 很冷、c2 剛好、c1 偏熱、full 客滿） */
  function statusOf(s) {
    if (!s || !(s.cold || s.seat)) return null;
    if (s.seat === 1) return { tone: 'full', icon: 'full', text: '客滿' };
    if (s.cold === 3) return { tone: 'c3', icon: 'snow', text: '很冷' };
    if (s.cold === 2) return { tone: 'c2', icon: 'mild', text: '剛好' };
    if (s.cold === 1) return { tone: 'c1', icon: 'heat', text: '偏熱' };
    return { tone: 'c2', icon: 'seat', text: CAL.SEAT_LABEL[s.seat] };
  }
  function kindIcon(p) { return p.kind === 'cafe' ? 'cafe' : 'shop'; }
  function fracOf(s) { return s && s.cold ? [0, 0.2, 0.55, 0.88][s.cold] : 0; }
  function navUrl(p) { return 'https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=' + p.lat + ',' + p.lon; }

  /** 弧形冷度刻度盤（270°，左下偏熱 → 右下很冷）。frac 0 到 1；big 是地點資訊用的大刻度盤（含外圈刻度）。 */
  var dialN = 0;
  function dial(frac, big) {
    var W = big ? 300 : 128, H = big ? 290 : 128, cx = W / 2, cy = big ? 150 : 64, R = big ? 92 : 50, sw = big ? 18 : 12, id = 'dg' + (++dialN);
    function pt(a, r) { var t = a * Math.PI / 180; return (cx + r * Math.cos(t)).toFixed(1) + ' ' + (cy + r * Math.sin(t)).toFixed(1); }
    function arc(a0, a1) { return 'M' + pt(a0, R) + 'A' + R + ' ' + R + ' 0 ' + (a1 - a0 > 180 ? 1 : 0) + ' 1 ' + pt(a1, R); }
    var s = '<svg class="dial" viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true" focusable="false"><defs><linearGradient id="' + id + '" gradientUnits="userSpaceOnUse" x1="' + (cx - R) + '" x2="' + (cx + R) + '" y1="0" y2="0"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#9be3ff"/></linearGradient></defs>';
    if (big) for (var i = 0; i <= 12; i++) {
      var a = 135 + i * 22.5, major = i % 3 === 0;
      s += '<path d="M' + pt(a, R + 21) + 'L' + pt(a, R + (major ? 33 : 28)) + '" stroke="#fff" stroke-opacity="' + (major ? 0.9 : 0.55) + '" stroke-width="2" stroke-linecap="round"/>';
    }
    s += '<path d="' + arc(135, 405) + '" fill="none" stroke="#fff" stroke-opacity=".3" stroke-width="' + sw + '" stroke-linecap="round"/>';
    if (frac > 0) {
      var end = 135 + 270 * frac, k = pt(end, R).split(' ');
      s += '<path d="' + arc(135, end) + '" fill="none" stroke="url(#' + id + ')" stroke-width="' + sw + '" stroke-linecap="round"/>' +
        '<circle cx="' + k[0] + '" cy="' + k[1] + '" r="' + (big ? 15 : 10) + '" fill="#fff"/><circle cx="' + k[0] + '" cy="' + k[1] + '" r="' + (big ? 6.5 : 4.5) + '" fill="#4880f7"/>';
    }
    return s + '</svg>';
  }

  /** 把一個點推離障礙物（圓）：重疊時沿連線方向移到剛好不重疊的位置。 */
  function pushOut(pt, r, obstacles, gap) {
    for (var k = 0; k < 6; k++) {
      var moved = false;
      for (var i = 0; i < obstacles.length; i++) {
        var o = obstacles[i], dx = pt.x - o.x, dy = pt.y - o.y, d = Math.sqrt(dx * dx + dy * dy), min = o.r + r + gap;
        if (d < min - 0.5) {
          if (d < 0.5) { var a = i * 2.4 + obstacles.length; dx = Math.cos(a); dy = Math.sin(a); d = 1; }
          pt = { x: o.x + dx / d * min, y: o.y + dy / d * min }; moved = true;
        }
      }
      if (!moved) break;
    }
    return pt;
  }
  /* 地圖只畫目前排序的前幾名：主卡那一家（大標記）加清單最前面的幾家。其他地點不畫。 */
  var MAP_MAX = 8, MK_GAP = 8;
  /** 主卡：目前排序下的第一名（不含剛被回報客滿的） */
  function topPlace(shown, sorted) {
    return state.sort === 'best' ? CAL.nextBest(shown, [], state.sums)
      : sorted.filter(function (p) { var x = state.sums.get(p.id); return !(x && x.seat === 1); })[0] || null;
  }
  function mapPicks() {
    var shown = visiblePlaces(), sorted = CAL.sortPlaces(shown, state.sort, state.sums);
    var top = topPlace(shown, sorted), sel = state.selected ? placeById(state.selected) : null;
    var out = [], seen = {};
    function add(p) { if (p && !seen[p.id] && out.length < MAP_MAX) { seen[p.id] = 1; out.push(p); } }
    add(sel);                                                   // 點清單任何一列，那一家一定畫出來
    if (state.view === 'next' && state.nextFrom) add(state.nextFrom); // 剛回報客滿的那家
    add(top);
    sorted.forEach(add);
    return { list: out, featured: sel || top };
  }
  /** 把地圖移到看得到目前這幾家（和起點）的範圍：載入完成、切換排序時用。上方留給起點列。 */
  function fitPicks() {
    if (state.view !== 'list' || state.loading || state.error) return;
    var pts = mapPicks().list.map(function (p) { return [p.lat, p.lon]; }), o = state.user || state.manual;
    if (!pts.length) return;
    if (o && CAL.distance(o, state.loadedCenter) < 700) pts.push([o.lat, o.lon]);
    map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [36, 118], paddingBottomRight: [36, 44], maxZoom: 18, animate: !reduceMotion });
  }
  var groups = [];
  function renderMarkers() {
    pinLayer.clearLayers();
    closePickMenu();
    groups = [];
    if (state.loading || state.error) return;
    var o = state.user || state.manual, mePt = null;
    if (o) { var mp = map.latLngToContainerPoint([o.lat, o.lon]); mePt = { x: mp.x, y: mp.y, r: 12 }; }
    var picks = mapPicks(), feat = picks.featured;
    // 依排名先後擺放；會跟排名較前的標記重疊的，收進那個標記（顯示 +N），不挪位置。
    // 唯一的例外是「我的位置」：標記壓到它時往外挪到剛好不重疊，兩個才都看得到。
    picks.list.forEach(function (p, rank) {
      var big = feat && p.id === feat.id, r = big ? 29 : 20;
      var raw = map.latLngToContainerPoint([p.lat, p.lon]);
      var pt = mePt ? pushOut({ x: raw.x, y: raw.y }, r, [mePt], 3) : { x: raw.x, y: raw.y };
      var home = null;
      for (var i = 0; i < groups.length && !home; i++) {
        var g = groups[i], dx = pt.x - g.x, dy = pt.y - g.y;
        if (Math.sqrt(dx * dx + dy * dy) < r + g.r + MK_GAP) home = g;
        // 大標記下方的店名牌也算它的範圍
        else if (g.label && Math.abs(dx) < g.label / 2 + r + MK_GAP && dy > 0 && dy < g.r + 30 + r + MK_GAP) home = g;
      }
      if (home) { home.members.push(p); return; }
      groups.push({ p: p, x: pt.x, y: pt.y, raw: raw, r: r, big: big, rank: rank, members: [], label: big ? Math.min(180, p.name.length * 13 + 22) : 0 });
    });
    groups.forEach(function (g) {
      var p = g.p, st = statusOf(state.sums.get(p.id)), n = g.members.length;
      var off = ' style="margin-left:' + (g.x - g.raw.x).toFixed(1) + 'px;margin-top:' + (g.y - g.raw.y).toFixed(1) + 'px"';
      var html = '<span class="mk mk--' + (st ? st.tone : 'none') + (g.big ? ' mk--sel' : '') + '"' + off + '>' + icon(st ? st.icon : kindIcon(p)) +
        (n ? '<span class="mk-more">+' + n + '</span>' : '') + (g.big ? '<span class="mk-name"></span>' : '') + '</span>';
      var title = p.name + '，' + (st ? st.text : '尚無回報') + (n ? '，這裡還有 ' + n + ' 家，點一下展開' : '');
      // Leaflet 的疊放順序會加上畫面 y 座標，所以各層之間要拉開夠大的差距
      var m = L.marker([p.lat, p.lon], {
        icon: L.divIcon({ className: 'mk-wrap' + (st ? ' has-report' : ''), html: html, iconSize: [0, 0] }),
        title: title, alt: title, keyboard: true, zIndexOffset: g.big ? 8000 : 4000 - g.rank * 10
      }).on('click', function () { if (g.members.length) expandGroup(g); else openInfo(p.id); }).addTo(pinLayer);
      var e = m.getElement();
      if (e) { e.dataset.id = p.id; e.dataset.members = g.members.map(function (x) { return x.id; }).join(','); }
      if (g.big && e) { var nm = e.querySelector('.mk-name'); if (nm) nm.textContent = p.name; }
    });
  }
  /** 點有 +N 的標記：放大到能分開；已經放到最大還分不開，就列出來讓人選。 */
  function expandGroup(g) {
    var all = [g.p].concat(g.members), z = map.getZoom(), max = map.getMaxZoom();
    if (z >= max) { openPickMenu(all); return; }
    var b = L.latLngBounds(all.map(function (p) { return [p.lat, p.lon]; }));
    var fit = map.getBoundsZoom(b, false, L.point(90, 150));
    var target = Math.min(max, Math.max(isFinite(fit) ? fit : max, z + 1));
    var c = b.getCenter();
    if (reduceMotion) map.setView(c, target, { animate: false }); else map.flyTo(c, target, { duration: 0.5 });
  }
  function closePickMenu() { var m = $('#pick-menu'); if (m) m.remove(); }
  function openPickMenu(list) {
    closePickMenu();
    var box = el('div', { class: 'pick-menu', id: 'pick-menu', role: 'dialog', 'aria-label': '同一個位置的地點' },
      el('div', { class: 'pick-head' }, el('b', {}, '這裡有 ' + list.length + ' 家'),
        el('button', { type: 'button', class: 'pick-close', 'aria-label': '關閉', onclick: closePickMenu }, '關閉')));
    list.forEach(function (p) {
      var st = statusOf(state.sums.get(p.id));
      box.appendChild(el('button', { type: 'button', class: 'pick-row', 'data-id': p.id, onclick: function () { closePickMenu(); openInfo(p.id); } },
        el('span', { class: 'pick-name' }, p.name + (p.branch ? ' ' + p.branch : '')),
        el('span', { class: 'pick-st' + (st ? ' t-' + st.tone : '') }, st ? st.text : '尚無回報')));
    });
    $('.map-wrap').appendChild(box);
    box.querySelector('.pick-row').focus({ preventScroll: true });
  }

  function renderMe() {
    if (meMarker) { meMarker.remove(); meMarker = null; }
    var o = state.user || state.manual;
    if (!o) return;
    meMarker = L.marker([o.lat, o.lon], {
      icon: L.divIcon({ className: 'mk-wrap', html: '<span class="me"></span>', iconSize: [0, 0] }),
      interactive: false, keyboard: false, title: state.user ? '你的位置' : '起點', zIndexOffset: 2000
    }).addTo(map);
  }

  /* ---------- 面板切換 ---------- */
  var sheet = $('#sheet'), app = $('#app');
  function setSnap(snap) {
    state.snap = snap;
    app.dataset.snap = snap;
    setTimeout(function () { map.invalidateSize({ animate: false }); }, 280);
  }
  var dragged = false;
  $('#grip').addEventListener('click', function () {
    if (dragged) { dragged = false; return; }
    if (state.view !== 'list') return;
    setSnap(state.snap === 'half' ? 'full' : state.snap === 'full' ? 'peek' : 'half');
  });

  /* 面板拖曳：跟著手指 1:1 移動，放開時依速度推算落點再吸附（peek／half／full）。桌機側欄不啟用。 */
  (function () {
    var d = null, SNAPS = ['peek', 'half', 'full'];
    function px(n) { var vh = app.clientHeight; return n === 'peek' ? 96 : n === 'full' ? vh * 0.88 : vh * 0.614; }
    function band(over, dim) { return (over * dim * 0.55) / (dim + 0.55 * Math.abs(over)); }
    sheet.addEventListener('pointerdown', function (e) {
      if (state.view !== 'list' || !e.target.closest('.grip, .head')) return;
      d = { id: e.pointerId, y: e.clientY, h: sheet.getBoundingClientRect().height, hist: [[e.timeStamp, e.clientY]], moved: false };
    });
    sheet.addEventListener('pointermove', function (e) {
      if (!d || e.pointerId !== d.id) return;
      var dy = d.y - e.clientY;
      if (!d.moved) {
        if (Math.abs(dy) < 8) return;
        d.moved = true; sheet.classList.add('dragging');
        try { sheet.setPointerCapture(d.id); } catch (err) { /* 指標已釋放 */ }
      }
      var lo = px('peek'), hi = px('full'), h = d.h + dy;
      if (h > hi) h = hi + band(h - hi, window.innerHeight); else if (h < lo) h = lo + band(h - lo, lo);
      sheet.style.height = h + 'px';
      d.hist.push([e.timeStamp, e.clientY]); if (d.hist.length > 5) d.hist.shift();
    });
    function end(e) {
      if (!d || e.pointerId !== d.id) return;
      var moved = d.moved, hist = d.hist; d = null;
      if (!moved) return;
      dragged = true; setTimeout(function () { dragged = false; }, 350);
      var a = hist[0], b = hist[hist.length - 1], dt = b[0] - a[0];
      var v = dt > 0 ? (a[1] - b[1]) / dt * 1000 : 0; // 向上為正，px/s
      var landing = sheet.getBoundingClientRect().height + (v / 1000) * 0.99 / (1 - 0.99);
      var best = SNAPS[0];
      SNAPS.forEach(function (n) { if (Math.abs(px(n) - landing) < Math.abs(px(best) - landing)) best = n; });
      sheet.classList.remove('dragging'); sheet.style.height = '';
      setSnap(best);
    }
    sheet.addEventListener('pointerup', end);
    sheet.addEventListener('pointercancel', end);
  })();

  var VIEWS = ['list', 'next', 'info', 'report', 'where'];
  function showView(name) {
    state.view = name;
    VIEWS.forEach(function (v) { $('#view-' + v).hidden = v !== name; });
    app.dataset.view = name;
    $('#btn-back-map').hidden = name !== 'next';
    if (name === 'list' || name === 'next') setTimeout(function () { map.invalidateSize({ animate: false }); }, 280);
    updateSearchHere();
  }

  function openInfo(id, keepNote, note) {
    state.selected = id;
    if (!keepNote) state.justReported = false;
    state.infoNote = note || '';
    showView('info');
    render();
    $('#view-info').scrollTop = 0;
    var p = placeById(id);
    if (p) moveTo(p.lat, p.lon);
    var h = $('#view-info .place-name');
    if (h) h.focus({ preventScroll: true });
  }
  /** 換一家：直接跳到下一個最適合的地點，看過的不再出現；沒有下一家才回清單。 */
  function another(p) {
    state.skipped = (state.skipped || []).concat(p.id);
    var next = CAL.nextBest(visiblePlaces(), state.skipped, state.sums);
    if (!next) { state.notice = '附近沒有其他適合的地點了，這是全部清單。'; backToList(); return; }
    var skipped = state.skipped;
    if (state.view === 'next') { state.selected = next.id; render(); moveTo(next.lat, next.lon); return; }
    openInfo(next.id, false, '換成下一家最適合的地點。');
    state.skipped = skipped;
  }
  /** 進不去之後：在地圖上直接推薦下一家（換這一家）。 */
  function openNext(id, from) {
    state.selected = id;
    state.nextFrom = from;
    state.justReported = false; state.infoNote = '';
    showView('next');
    render();
    var p = placeById(id);
    if (p) setTimeout(function () { moveTo(p.lat, p.lon); }, 300);
    var h = $('#view-next .next-title');
    if (h) h.focus({ preventScroll: true });
  }
  function backToList() {
    state.skipped = [];
    state.selected = null;
    state.nextFrom = null;
    state.justReported = false;
    state.infoNote = '';
    showView('list');
    render();
  }
  function openReport(arrival) { state.arrival = !!arrival; showView('report'); renderReport(); $('#view-report').scrollTop = 0; var f = $('#view-report .r-title'); if (f) f.focus({ preventScroll: true }); }

  function placeById(id) { return state.places.filter(function (p) { return p.id === id; })[0]; }

  /* ---------- 清單 ---------- */
  /** 地圖層的第一層篩選：未營業、官方資料標示沒有冷氣的地點不顯示；營業時間未知的照樣顯示並標示。 */
  function visiblePlaces() { return state.places.filter(function (p) { return p.open !== false && p.ac !== false; }); }

  var SORTS = [['best', '綜合'], ['cold', '最冷'], ['enter', '最可進去'], ['near', '最近']];
  function buildSort() {
    var box = $('#sort');
    SORTS.forEach(function (s) {
      var input = el('input', { type: 'radio', name: 'sort', value: s[0], id: 'sort-' + s[0] });
      if (s[0] === state.sort) input.checked = true;
      input.addEventListener('change', function () { state.sort = s[0]; render(); fitPicks(); });
      box.appendChild(el('label', { for: 'sort-' + s[0] }, input, el('span', {}, s[1])));
    });
  }

  function reportText(s) {
    var parts = [];
    if (s.cold) parts.push('冷氣' + CAL.COLD_LABEL[s.cold]);
    if (s.seat) parts.push(CAL.SEAT_LABEL[s.seat]);
    return parts.join('，');
  }

  /** 漸層主卡：店名、步行時間、空位、回報時間、前往鈕，右側是冷度刻度盤。點卡片看地點資訊。 */
  function heroCard(p, sub) {
    var s = state.sums.get(p.id), st = statusOf(s);
    var card = el('div', { class: 'hero', 'data-id': p.id });
    var facts = el('div', { class: 'hero-facts' });
    if (s && s.seat) {
      var chip = el('span', { class: 'hero-chip' });
      chip.innerHTML = icon(s.seat === 1 ? 'full' : 'seat');
      chip.appendChild(el('span', {}, CAL.SEAT_LABEL[s.seat]));
      facts.appendChild(chip);
    }
    facts.appendChild(el('span', { class: 'hero-age' }, st ? CAL.ageText(Date.now() - s.latest) + '回報' : (p.open === true ? '營業中' : '營業時間未知')));
    var go = el('a', { class: 'hero-go', href: navUrl(p), target: '_blank', rel: 'noopener', 'aria-label': '前往 ' + p.name, onclick: function () { startTrip(p.id); } }, el('span', {}, '前往'));
    go.insertAdjacentHTML('beforeend', icon('arrow'));
    var dl = el('div', { class: 'hero-dial' });
    dl.innerHTML = dial(fracOf(s), false) + '<div class="dial-mid">' + (st ? icon(st.icon) + '<b></b>' : '<b class="small"></b>') + '</div>';
    dl.querySelector('b').textContent = st ? st.text : '尚無回報';
    card.append(
      el('button', { type: 'button', class: 'hero-open', 'aria-label': p.name + '，看地點資訊', onclick: function () { openInfo(p.id); } }),
      el('p', { class: 'hero-name' }, p.name),
      el('p', { class: 'hero-sub' }, sub || ((p.branch || p.typeLabel) + '・步行 ' + CAL.walkMin(p.dist) + ' 分鐘')),
      facts, go, dl);
    return card;
  }

  /** 只看冷度的狀態（「最冷」排序用，客滿不蓋掉冷度）。 */
  function coldStatus(s) {
    return s.cold === 3 ? { tone: 'c3', icon: 'snow', text: '很冷' } : s.cold === 2 ? { tone: 'c2', icon: 'mild', text: '剛好' } : { tone: 'c1', icon: 'heat', text: '偏熱' };
  }
  function rowFor(p) {
    var s = state.sums.get(p.id), st = statusOf(s), byCold = state.sort === 'cold' && s && s.cold;
    if (byCold) st = coldStatus(s);
    var tile = el('span', { class: 'tile' + (st ? ' t-' + st.tone : '') });
    tile.innerHTML = '<i>' + icon(kindIcon(p)) + '</i>';
    var label = p.name + (p.branch ? ' ' + p.branch : '') + '，' + p.typeLabel + '，步行 ' + CAL.walkMin(p.dist) + ' 分鐘，' + (s ? reportText(s) : '尚無回報') + (p.open == null ? '，營業時間未知' : '');
    // 副標：步行時間一定看得到，放不下時截前面的分店名或地址
    var sub = el('span', { class: 'sub' }, el('span', { class: 'sub-a' }, p.branch || p.typeLabel), el('span', { class: 'sub-b' }, '・步行 ' + CAL.walkMin(p.dist) + ' 分鐘'));
    if (st) {
      // 有回報：店名與狀態同一行，副標整行，回報細節與營業時間標示放第三行
      var seatTxt = byCold ? (s.seat ? CAL.SEAT_LABEL[s.seat] + '・' : '') : (s.seat && s.seat !== 1 && s.cold ? CAL.SEAT_LABEL[s.seat] + '・' : '');
      var extra = seatTxt + CAL.ageText(Date.now() - s.latest) + (p.open == null ? '・營業時間未知' : '');
      return el('li', {},
        el('button', { type: 'button', class: 'row card has-st', 'data-id': p.id, 'aria-label': label, onclick: function () { openInfo(p.id); } },
          tile,
          el('span', { class: 't-' + st.tone },
            el('span', { class: 'line1' }, el('span', { class: 'name' }, p.name), el('b', { class: 'st' }, st.text)),
            sub,
            el('span', { class: 'note side-note' }, extra))));
    }
    return el('li', {},
      el('button', { type: 'button', class: 'row card', 'data-id': p.id, 'aria-label': label, onclick: function () { openInfo(p.id); } },
        tile,
        el('span', {}, el('span', { class: 'name' }, p.name), sub),
        el('span', { class: 'side' }, el('span', { class: 'side-note' }, p.open == null ? '營業時間未知' : '尚無回報'))));
  }

  function renderLoc(count) {
    $('#loc-name').textContent = state.user ? '目前位置' : state.manual ? state.manual.name : '台北車站';
    $('#loc-count').textContent = count == null ? '' : count + ' 個地點';
  }

  function renderList() {
    var rows = $('#rows'), status = $('#status'), notice = $('#notice'), foot = $('#foot'), hero = $('#hero');
    var old = $('#loading');
    if (state.loading && old && old.dataset.remote === String(!!state.remote)) {
      // 載入中每秒只更新倒數文字，不重建進度條（動畫才不會跳）
      var sec = Math.max(1, Math.ceil(REMOTE_DEADLINE / 1000) - Math.floor((Date.now() - state.loadStart) / 1000));
      if (state.remote) old.querySelector('.loading-note').textContent = '這一區沒有預先存好的資料，正在向地圖服務即時查詢。最多再等 ' + sec + ' 秒。';
      return;
    }
    rows.replaceChildren(); hero.replaceChildren();
    notice.hidden = !state.notice;
    notice.textContent = state.notice;

    var where = state.user ? '目前位置' : state.manual ? '「' + state.manual.name + '」' : '這一區';
    status.textContent = '';
    if (state.loading) {
      // 載入中：看得到的進度（即時查詢時說明原因與最多還要等多久）
      var waited = Math.floor((Date.now() - (state.loadStart || Date.now())) / 1000), left = Math.max(1, Math.ceil(REMOTE_DEADLINE / 1000) - waited);
      $('#list-title').textContent = '正在找冷氣…';
      $('#list-note').textContent = '';
      hero.appendChild(el('div', { class: 'loading', id: 'loading', role: 'status', 'data-remote': String(!!state.remote) },
        el('span', { class: 'bar' }, el('i')),
        el('b', {}, '正在找' + where + '附近的咖啡廳和便利商店'),
        el('span', { class: 'loading-note' }, state.remote ? '這一區沒有預先存好的資料，正在向地圖服務即時查詢。最多再等 ' + left + ' 秒。' : '馬上就好。'),
        state.remote ? el('button', { type: 'button', class: 'link', onclick: openWhere }, '不等了，改選其他地點') : null));
      foot.replaceChildren(); renderLoc(null); return;
    }
    if (state.error) {
      $('#list-title').textContent = '找不到地點資料';
      $('#list-note').textContent = '';
      rows.appendChild(el('li', { class: 'empty', id: 'load-error' },
        el('strong', {}, state.error === 'offline' ? '目前沒有網路' : where + '附近的地點查不到'),
        state.error === 'offline' ? '連上網路後再試一次。' : '這一區要向公開的地圖服務即時查詢，它現在沒有回應（不是你的網路問題）。可以再試一次，或先換一個地點。',
        el('div', { class: 'pair' },
          el('button', { type: 'button', class: 'btn md', id: 'btn-retry', onclick: function () { loadPlaces(state.center); } }, '再試一次'),
          el('button', { type: 'button', class: 'btn soft md', id: 'btn-other', onclick: openWhere }, '改選其他地點'))));
      foot.replaceChildren(); renderLoc(null);
      return;
    }

    var shown = visiblePlaces();
    var hidden = state.places.length - shown.length;
    var sorted = CAL.sortPlaces(shown, state.sort, state.sums);
    var reported = shown.filter(function (p) { return state.sums.get(p.id); }).length;
    renderLoc(shown.length);
    if (!shown.length) {
      rows.appendChild(el('li', { class: 'empty' }, el('strong', {}, '這個範圍找不到營業中的咖啡廳或便利商店'), '把地圖移到別的地方，再按「搜尋這個區域」。'));
    }
    // 主卡：目前排序下的第一名（不含剛被回報客滿的）；標題跟著排序走，清單不重複主卡那一家
    var top = topPlace(shown, sorted);
    var topS = top && state.sums.get(top.id), topSt = statusOf(topS);
    var title = !top ? '附近沒有地點' : !topSt ? '離你最近'
      : state.sort === 'cold' ? (topS.cold ? '現在最冷' : '離你最近')
      : state.sort === 'enter' ? (topS.seat ? '最進得去' : '離你最近')
      : state.sort === 'near' ? '離你最近'
      : topSt.tone === 'c3' ? '現在最涼' : '現在最推薦';
    $('#list-title').textContent = title;
    $('#list-note').textContent = !reported ? '附近還沒有人回報' : { best: '冷度・空位・距離', cold: '依冷氣回報', enter: '依空位回報', near: '依步行距離' }[state.sort];
    if (top) hero.appendChild(heroCard(top));
    sorted.forEach(function (p) { if (!(top && p.id === top.id)) rows.appendChild(rowFor(p)); });

    var demoBtn = Store.hasDemo()
      ? el('button', { type: 'button', class: 'link', onclick: function () { Store.clearDemo(); render(); } }, '清除範例回報')
      : el('button', { type: 'button', class: 'link', onclick: addDemo }, '載入範例回報（僅供展示排序效果）');
    foot.replaceChildren(
      el('p', { id: 'summary' }, '附近 ' + shown.length + ' 個地點，其中 ' + reported + ' 個有 90 分鐘內的回報' + (hidden ? '（另有 ' + hidden + ' 個未營業，已隱藏）' : '') + '。'),
      el('p', {}, '地點資料來自 OpenStreetMap' + (coolmap ? '，冷氣與座位資訊來自環境部 Cool Map 開放資料' : '') + '。回報只存在這台裝置的瀏覽器，尚未與其他人共用，也不保證營業時間與冷氣狀況。'),
      shown.length ? demoBtn : null);

    var near = CAL.sortPlaces(shown, 'near', state.sums)[0];
    $('#map-summary').textContent = shown.length
      ? '地圖上有 ' + shown.length + ' 個地點，最近的是' + near.name + '，約 ' + CAL.distText(near.dist) + '。完整清單在地圖下方。'
      : '這個範圍沒有找到營業中的地點。';
  }

  /* ---------- 地點資訊：結論 → 證據 → 細節 ---------- */
  /** 一句話結論：使用者在高溫下只看這一行也能決定要不要去。 */
  function verdict(p, s) {
    if (s && s.seat === 1) return { text: '剛剛有人回報客滿，建議換一家', warm: true };
    if (s && s.cold === 1) return { text: '回報說冷氣偏熱，建議換一家', warm: true };
    if (s && s.cold === 3 && s.seat === 3) return { text: '很冷、有位子，建議前往', warm: false };
    if (s && s.cold === 3) return { text: '很冷，可以前往', warm: false };
    if (s && s.seat === 3) return { text: '有位子，可以前往', warm: false };
    if (s) return { text: '狀況普通，近的話可以去', warm: false };
    if (p.ac === true) return { text: '官方資料標示有冷氣，還沒有人回報現況', warm: false };
    return { text: '還沒有人回報，先看距離與營業時間', warm: false };
  }

  function note(text, extra) {
    var n = el('p', { class: 'done', role: 'status' });
    n.innerHTML = icon('check');
    n.appendChild(el('span', {}, text, extra ? el('span', {}, extra) : null));
    return n;
  }
  function toneOfReport(r) {
    var seat = r.seat != null ? r.seat : r.crowd;
    if (seat === 1) return { tone: 'full', icon: 'full' };
    if (r.cold === 3) return { tone: 'c3', icon: 'snow' };
    if (r.cold === 2) return { tone: 'c2', icon: 'mild' };
    if (r.cold === 1) return { tone: 'c1', icon: 'heat' };
    return { tone: 'c2', icon: 'seat' };
  }
  function ageShort(ms) { var m = Math.round(ms / 60000); return m < 1 ? '剛剛' : m < 60 ? m + ' 分' : (Math.round(m / 6) / 10) + ' 時'; }

  function renderInfo() {
    var box = $('#view-info'), p = placeById(state.selected), keep = box.scrollTop;
    box.replaceChildren();
    if (!p) { box.appendChild(el('p', { class: 'empty' }, '找不到這個地點，請回到清單。')); return; }
    var s = state.sums.get(p.id), st = statusOf(s), v = verdict(p, s), now = Date.now();
    var all = Store.list(p.id).sort(function (a, b) { return b.t - a.t; });
    var live = all.filter(function (r) { return now - r.t <= CAL.TTL; });

    // 結論：上半藍色主視覺，刻度盤中間是現在的狀態，下面一句話
    var hero = el('div', { class: 'i-hero' },
      el('span', { class: 'round', style: 'left:210px;top:-90px;width:300px;height:300px;background:#ffffff14' }),
      el('span', { class: 'round', style: 'left:-110px;top:200px;width:270px;height:270px;background:#ffffff0f' }));
    var backBtn = el('button', { type: 'button', class: 'icon-btn close', 'aria-label': '回到清單', onclick: backToList });
    backBtn.innerHTML = icon('back');
    hero.appendChild(el('header', { class: 'i-top info-head' }, backBtn,
      el('div', { style: 'min-width:0' },
        el('h2', { class: 'place-name', tabindex: '-1' }, p.name),
        el('p', { class: 'place-meta' }, (p.branch ? p.branch + '・' : '') + p.typeLabel + '・' + (p.open === true ? '營業中' : '營業時間未知')))));
    var dl = el('div', { class: 'i-dial', role: 'img', 'aria-label': '冷度：' + (s && s.cold ? CAL.COLD_LABEL[s.cold] : '尚無回報') });
    dl.innerHTML = dial(fracOf(s), true) + '<div class="i-mid">' + icon(st ? st.icon : kindIcon(p)) + '<b></b><span class="verdict"></span></div><div class="i-ends"><span>偏熱</span><span>很冷</span></div>';
    dl.querySelector('b').textContent = st ? st.text : '尚無回報';
    if (!st) dl.querySelector('b').className = 'small';
    dl.querySelector('.verdict').textContent = v.text;
    hero.appendChild(dl);
    box.appendChild(hero);

    var body = el('div', { class: 'i-body' });
    if (state.justReported) body.appendChild(note('已收到你的回報。', '它會在 90 分鐘內影響這裡的排序。'));
    if (state.infoNote) body.appendChild(note(state.infoNote));

    // 證據：空位與距離、最近回報、官方資料
    body.appendChild(el('div', { class: 'stats card' },
      el('div', {}, el('b', { class: s && s.seat === 1 ? 'hot' : '' }, s && s.seat ? CAL.SEAT_LABEL[s.seat] : '尚無回報'), el('span', {}, '空位')),
      el('div', {}, el('b', {}, '步行 ' + CAL.walkMin(p.dist) + ' 分鐘'), el('span', {}, CAL.distText(p.dist)))));
    // 「回報現況」放在最近回報的標題列右側：不用捲動就點得到，不會被底部按鈕列蓋住
    body.appendChild(el('div', { class: 'sec' }, el('h3', {}, '最近回報'),
      el('button', { type: 'button', class: 'link sec-link', id: 'btn-report', onclick: function () { openReport(false); } }, '已經在這裡？回報現況')));
    var slots = el('div', { class: 'slots card', role: 'list' });
    for (var i = 0; i < 5; i++) {
      var r = live[i], t = r && toneOfReport(r);
      var cell = el('div', { class: 'slot ' + (t ? t.tone : 'none'), role: 'listitem', 'aria-label': r ? reportText({ cold: r.cold, seat: r.seat != null ? r.seat : r.crowd }) + '，' + CAL.ageText(now - r.t) : '沒有回報' },
        el('span', {}, r ? ageShort(now - r.t) : ''));
      var pill = el('i'); if (t) pill.innerHTML = icon(t.icon); cell.appendChild(pill); // 沒有回報的格子是空的虛線框，不放圖示
      slots.appendChild(cell);
    }
    body.appendChild(slots);
    var off = el('div', { class: 'official card' + (p.coolmap ? '' : ' na') });
    off.innerHTML = icon('check');
    off.append(el('b', {}, '官方資料：' + (p.coolmap ? (p.ac ? '有冷氣' : '無冷氣') + '、' + (p.seats ? '有座位' : '座位未標示') : '尚無')), el('span', {}, '環境部 Cool Map'));
    body.appendChild(off);

    // 細節
    body.appendChild(el('p', { class: 'hours' }, '營業時間：' + (p.hours || '地圖資料未提供') + '。' +
      (live.length ? '90 分鐘內共 ' + live.length + ' 則回報' + (live.some(function (r) { return r.demo; }) ? '（含範例）' : '') + '。' : '還沒有人回報；回報 90 分鐘後失效。')));
    box.appendChild(body);

    // 決策
    var go = el('a', { class: 'btn', href: navUrl(p), target: '_blank', rel: 'noopener', onclick: function () { startTrip(p.id); } });
    go.innerHTML = icon('walk');
    go.appendChild(el('span', {}, '前往・步行 ' + CAL.walkMin(p.dist) + ' 分鐘'));
    box.appendChild(el('div', { class: 'i-actions actions two' }, go,
      el('button', { type: 'button', class: 'btn soft ghost', onclick: function () { another(p); } }, '換一家')));
    box.scrollTop = keep;
  }

  /* ---------- 換這一家：進不去之後，在地圖上直接推薦下一家 ---------- */
  function renderNext() {
    var box = $('#view-next'), p = placeById(state.selected), from = state.nextFrom;
    box.replaceChildren();
    if (!p) { backToList(); return; }
    if (from) {
      var said = el('p', { class: 'said', role: 'status' });
      said.innerHTML = icon('check');
      said.appendChild(el('span', {}, '已回報「' + from.name + '」客滿'));
      box.appendChild(said);
    }
    box.appendChild(el('h2', { class: 'next-title', tabindex: '-1', style: 'outline:none' }, '換這一家'));
    var more = from ? CAL.walkMin(p.dist) - CAL.walkMin(from.dist) : 0;
    box.appendChild(heroCard(p, '步行 ' + CAL.walkMin(p.dist) + ' 分鐘' + (more > 0 ? '・多走 ' + more + ' 分鐘' : '')));
    box.appendChild(el('div', { class: 'pair' },
      el('button', { type: 'button', class: 'btn soft md', onclick: function () { another(p); } }, '再換一家'),
      el('button', { type: 'button', class: 'btn plain md', onclick: backToList }, '回到清單')));
  }

  /* ---------- 前往與抵達：按下前往後記下目的地，回到這個頁面時主動詢問 ----------
     正式 App 用地理圍欄偵測「抵達並停留約 2 分鐘」；網頁版以「離開後再回到頁面」代替。 */
  var TRIP_KEY = 'cal:trip:v1';
  function startTrip(placeId) {
    try { localStorage.setItem(TRIP_KEY, JSON.stringify({ placeId: placeId, t: Date.now() })); } catch (e) { /* 無痕模式 */ }
  }
  function takeTrip() {
    try { var x = JSON.parse(localStorage.getItem(TRIP_KEY)); localStorage.removeItem(TRIP_KEY); return x; } catch (e) { return null; }
  }
  function checkArrival() {
    var trip; try { trip = JSON.parse(localStorage.getItem(TRIP_KEY)); } catch (e) { trip = null; }
    if (!trip || state.loading) return;
    var age = Date.now() - trip.t;
    if (age < 3000) return;
    takeTrip();
    if (age > 2 * 3600 * 1000 || !placeById(trip.placeId)) return;
    state.selected = trip.placeId;
    openReport(true);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) checkArrival(); });
  window.addEventListener('focus', checkArrival);

  /* ---------- 回報：冷度、空位各選一個再送出 ---------- */
  function saveReport(p, cold, seat) {
    Store.add({ id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), placeId: p.id, cold: cold, seat: seat, t: Date.now() });
    refreshSums();
  }

  function cannotEnter(p) {
    saveReport(p, null, 1);
    state.skipped = (state.skipped || []).concat(p.id);
    var next = CAL.nextBest(visiblePlaces(), state.skipped, state.sums);
    state.arrival = false;
    if (!next) { state.notice = '已回報客滿。附近暫時沒有其他營業中的地點。'; backToList(); return; }
    openNext(next.id, p);
  }

  function renderReport() {
    var box = $('#view-report'), p = placeById(state.selected);
    box.replaceChildren();
    if (!p) { backToList(); return; }
    function leave() { state.arrival = false; openInfo(p.id); }
    var err = el('p', { class: 'form-error', role: 'alert' });

    var tiles = el('fieldset', { class: 'r-tiles' }, el('legend', { class: 'sr-only' }, '冷氣強度'));
    [['1', '偏熱', 'heat', 'c1'], ['2', '剛好', 'mild', 'c2'], ['3', '很冷', 'snow', 'c3']].forEach(function (it) {
      var lab = el('label', { class: 'r-tile t-' + it[3], for: 'cold-' + it[0] });
      lab.innerHTML = '<i>' + icon(it[2]) + '</i><em>' + icon('check') + '</em>';
      lab.insertBefore(document.createTextNode(it[1]), lab.lastChild);
      tiles.appendChild(el('div', {}, el('input', { type: 'radio', name: 'cold', value: it[0], id: 'cold-' + it[0] }), lab));
    });
    var seats = el('fieldset', { class: 'r-seats' }, el('legend', { class: 'sr-only' }, '空位'));
    [['3', '有位子', 'seat'], ['2', '位子不多', 'seat'], ['1', '客滿', 'full']].forEach(function (it) {
      var lab = el('label', { class: 'r-seat', for: 'seat-' + it[0] });
      lab.innerHTML = '<i>' + icon(it[2]) + '</i>';
      lab.appendChild(document.createTextNode(it[1]));
      seats.appendChild(el('div', {}, el('input', { type: 'radio', name: 'seat', value: it[0], id: 'seat-' + it[0] }), lab));
    });
    var submit = el('button', { type: 'submit', class: 'btn r-submit' }, el('span', {}, '送出回報'));
    submit.insertAdjacentHTML('beforeend', icon('arrow'));
    var cant = el('button', { type: 'button', class: 'r-cant card', onclick: function () { cannotEnter(p); } });
    cant.innerHTML = '<span class="tile sm t-full"><i>' + icon('full') + '</i></span><span class="tx"><b>進不去？</b><span>回報客滿，推薦下一家</span></span>' + icon('next');

    var form = el('form', { novalidate: true }, tiles, el('h3', { class: 'r-q' }, '有位子嗎？'), seats, err, submit,
      el('button', { type: 'button', class: 'r-skip', onclick: leave }, state.arrival ? '這次略過' : '取消'), cant);
    form.addEventListener('change', function () {
      if (!err.textContent) return;
      var d = new FormData(form), cold = d.get('cold'), seat = d.get('seat');
      err.textContent = cold && seat ? '' : cold ? '還要選空位才能送出。' : '還要選冷氣強度才能送出。';
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var d = new FormData(form), cold = d.get('cold'), seat = d.get('seat');
      if (!cold || !seat) {
        err.textContent = '冷氣強度和空位各選一個才能送出。';
        (form.querySelector(cold ? 'input[name=seat]' : 'input[name=cold]')).focus();
        return;
      }
      saveReport(p, +cold, +seat);
      state.arrival = false;
      state.justReported = true;
      openInfo(p.id, true);
    });

    var closeBtn = el('button', { type: 'button', class: 'icon-btn white close', 'aria-label': '回到地點資訊', onclick: leave });
    closeBtn.innerHTML = icon('close');
    var orb = el('div', { class: 'r-orb' }); orb.innerHTML = '<i><b>' + icon('snow') + '</b></i>';
    var page = el('div', { class: 'r-page' },
      el('span', { class: 'round', style: 'left:-70px;top:-60px;width:220px;height:220px;background:#ffffff29' }),
      el('span', { class: 'round', style: 'left:270px;top:40px;width:200px;height:200px;background:#ffffff24' }),
      el('div', { class: 'r-top' }, el('h2', {}, '回報現況'), closeBtn),
      orb,
      el('h2', { class: 'r-title', tabindex: '-1' }, '那裡冷嗎？'),
      el('p', { class: 'r-sub' + (state.arrival ? ' arrive' : ''), role: state.arrival ? 'status' : null }, state.arrival ? el('span', {}, '你到了 ') : null, el('span', { class: 'place-name-plain' }, p.name)),
      form,
      el('p', { class: 'foot' }, '回報只有這台裝置看得到，90 分鐘後失效。'));
    box.appendChild(page);
  }

  /* ---------- 範例回報（展示用，明確標示） ---------- */
  function addDemo() {
    var pats = [[3, 3], [3, 1], [2, 2], [1, 3], [2, 3], [3, 2], [1, 1], [2, 2]];
    var now = Date.now();
    CAL.sortPlaces(visiblePlaces(), 'near', new Map()).slice(0, pats.length).forEach(function (p, i) {
      Store.add({ id: 'demo' + i + now.toString(36), placeId: p.id, cold: pats[i][0], seat: pats[i][1], t: now - (i * 7 + 3) * 60000, demo: true });
    });
    render();
    fitPicks();
  }

  /* ---------- 渲染 ---------- */
  function refreshSums() {
    var now = Date.now(), all = Store.all(), by = {};
    all.forEach(function (r) { (by[r.placeId] = by[r.placeId] || []).push(r); });
    state.sums = new Map();
    state.places.forEach(function (p) { state.sums.set(p.id, CAL.summarize(by[p.id] || [], now)); });
  }
  function render() {
    refreshSums();
    renderMarkers();
    if (state.view === 'list') renderList();
    else if (state.view === 'info') renderInfo();
    else if (state.view === 'next') renderNext();
  }

  /* ---------- 載入地點 ---------- */
  function query(c) {
    var a = '(around:' + RADIUS + ',' + c.lat + ',' + c.lon + ')';
    return '[out:json][timeout:20];(nwr["amenity"="cafe"]' + a + ';nwr["shop"="convenience"]' + a + ';);out center tags 200;';
  }
  function cacheKey(c) { return 'cal:poi:' + c.lat.toFixed(3) + ',' + c.lon.toFixed(3); }

  /** 先讀 repo 內預先切好的台灣地點區塊（秒開）；不在範圍內才即時問 Overpass。 */
  var demoArea = null; // data/demo-area.json：Demo 區（台北車站周邊）的固定資料，不依賴即時查詢
  async function fetchDemo(c) {
    if (demoArea === null) {
      try { var r = await fetch('data/demo-area.json', { cache: 'no-cache' }); demoArea = r.ok ? await r.json() : false; } catch (e) { demoArea = false; }
    }
    if (!demoArea) return null;
    var center = { lat: demoArea.center[0], lon: demoArea.center[1] };
    if (CAL.distance(c, center) + RADIUS > demoArea.r) return null;
    var lim = RADIUS + 50, elements = [];
    demoArea.rows.forEach(function (x) {
      if (CAL.distance(c, { lat: x[1], lon: x[2] }) > lim) return;
      var tags = { name: x[4], opening_hours: x[5] };
      if (x[6]) tags.branch = x[6];
      if (x[7]) tags['addr:street'] = x[7]; // 已含門牌
      if (x[3] === 'c') tags.amenity = 'cafe'; else tags.shop = 'convenience';
      elements.push({ type: { n: 'node', w: 'way', r: 'relation' }[x[0][0]], id: x[0].slice(1), lat: x[1], lon: x[2], tags: tags });
    });
    return { elements: elements };
  }

  async function fetchLocal(c) {
    if (!poiIndex) {
      var r = await fetch('data/poi/index.json', { cache: 'no-cache' });
      if (!r.ok) throw new Error('沒有本地資料');
      var idx = await r.json();
      poiIndex = { set: new Set(idx.tiles), updated: idx.updated };
    }
    var keys = CAL.tilesFor(c, RADIUS).filter(function (k) { return poiIndex.set.has(k); });
    if (!keys.length) return null;
    var parts = await Promise.all(keys.map(function (k) {
      return fetch('data/poi/' + k + '.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    }));
    var lim = RADIUS + 50, elements = [];
    parts.forEach(function (rows) {
      rows.forEach(function (row) {
        if (CAL.distance(c, { lat: row[2], lon: row[3] }) <= lim) elements.push(CAL.unpackRow(row));
      });
    });
    return { elements: elements };
  }

  function fetchRemote(c, onStart) {
    try { var hit = sessionStorage.getItem(cacheKey(c)); if (hit) return Promise.resolve(JSON.parse(hit)); } catch (e) { /* 沒有快取 */ }
    if (onStart) onStart();
    var body = 'data=' + encodeURIComponent(query(c));
    return new Promise(function (resolve, reject) {
      var done = false, next = 0, pending = 0, lastErr = null, ctrls = [], timers = [];
      var deadline = setTimeout(function () { finish(new Error('timeout')); }, REMOTE_DEADLINE);
      function finish(err, json) {
        if (done) return;
        done = true; clearTimeout(deadline); timers.forEach(clearTimeout);
        ctrls.forEach(function (x) { try { x.abort(); } catch (e) { /* 已結束 */ } });
        if (err) reject(err); else resolve(json);
      }
      function launch() {
        if (done || next >= OVERPASS.length) return;
        var url = OVERPASS[next++], ctrl = new AbortController();
        pending++; ctrls.push(ctrl);
        var hedge = setTimeout(launch, HEDGE_MS); timers.push(hedge);
        fetch(url, { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body })
          .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
          .then(function (json) {
            if (!json || !Array.isArray(json.elements)) throw new Error('不是地點資料');
            try { sessionStorage.setItem(cacheKey(c), JSON.stringify(json)); } catch (e) { /* 配額已滿 */ }
            finish(null, json);
          })
          .catch(function (e) {
            lastErr = e; pending--; clearTimeout(hedge);
            if (next < OVERPASS.length) launch(); else if (pending <= 0) finish(lastErr || new Error('無法連線'));
          });
      }
      launch();
    });
  }

  async function fetchElements(c) {
    try { var demo = await fetchDemo(c); if (demo) return demo; } catch (e) { /* 改用其他來源 */ }
    try { var local = await fetchLocal(c); if (local) return local; } catch (e) { /* 改問 Overpass */ }
    return fetchRemote(c, function () { state.remote = true; if (state.loading && state.view === 'list') renderList(); });
  }

  async function loadPlaces(c) {
    state.center = { lat: c.lat, lon: c.lon };
    state.loading = true; state.error = null; state.remote = false; state.loadStart = Date.now();
    var token = state.loadToken = (state.loadToken || 0) + 1;
    if (state.view === 'list') renderList();
    var slow = setInterval(function () { if (state.loading && state.view === 'list') renderList(); }, 1000);
    try {
      var json = await fetchElements(state.center);
      if (token !== state.loadToken) { clearInterval(slow); return; } // 使用者已經改選別的地點
      var origin = state.user || state.manual || state.center;
      var now = new Date();
      state.places = CAL.parsePlaces(json, origin).slice(0, 120);
      state.places.forEach(function (p) { p.open = CAL.openState(p.hours, now); });
      await applyCoolMap(state.places);
      state.loadedCenter = state.center;
      state.loading = false;
    } catch (e) {
      if (token !== state.loadToken) { clearInterval(slow); return; }
      state.places = []; state.loading = false; state.error = navigator.onLine === false ? 'offline' : 'remote';
    }
    clearInterval(slow);
    render();
    fitPicks();
    updateSearchHere();
    checkArrival();
  }

  /* ---------- 環境部 Cool Map 涼適點（半固定資訊：有無冷氣、座位） ----------
     data/coolmap.json：[[名稱, 緯度, 經度, 有冷氣 0/1, 有座位 0/1], …]。檔案不存在時略過。 */
  var coolmap = null;
  async function applyCoolMap(places) {
    if (coolmap === null) {
      try { var r = await fetch('data/coolmap.json', { cache: 'no-cache' }); coolmap = r.ok ? await r.json() : false; } catch (e) { coolmap = false; }
    }
    if (coolmap && !coolmap.length) coolmap = false;
    if (!coolmap) return;
    places.forEach(function (p) {
      var best = null, bd = 40;
      coolmap.forEach(function (c) {
        var d = CAL.distance(p, { lat: c[1], lon: c[2] });
        if (d < bd && CAL.sameBrand(p.name, c[0])) { bd = d; best = c; }
      });
      if (best) { p.coolmap = true; p.ac = best[3] === 1; p.seats = best[4] === 1; }
    });
  }

  /* ---------- 定位 ---------- */
  /* 定位只問一次：被拒絕就記下來，之後開啟不再跳權限視窗，改用手動輸入地點；按定位鈕才會再問。 */
  var GEO_KEY = 'cal:geo:v1';
  function geoDenied() { try { return localStorage.getItem(GEO_KEY) === 'denied'; } catch (e) { return false; } }
  function setGeo(v) { try { if (v) localStorage.setItem(GEO_KEY, v); else localStorage.removeItem(GEO_KEY); } catch (e) { /* 無法儲存 */ } }

  function useDefault(msg) {
    state.geoMsg = msg;
    if (state.user) { state.notice = msg; if (state.view === 'list') renderList(); return; }
    if (state.manual) {
      state.notice = msg + '，目前以「' + state.manual.name + '」為起點。';
      if (state.view === 'where') renderWhere(); else if (state.view === 'list') renderList();
      return;
    }
    // 沒有定位也沒有手動起點：先載入台北車站附近，同時請使用者輸入地點
    state.notice = '';
    if (!state.places.length || state.loadedCenter !== DEFAULT_CENTER) { map.setView([DEFAULT_CENTER.lat, DEFAULT_CENTER.lon], 16, { animate: false }); loadPlaces(DEFAULT_CENTER); }
    openWhere();
  }

  /* 手動輸入地點：先查內建的常用地點，查不到再問 OpenStreetMap 的地名服務。 */
  var SPOTS = [['台北車站', 25.0478, 121.517, '捷運站', '中正區'], ['西門', 25.0421, 121.5082, '捷運站', '萬華區'], ['中山', 25.0527, 121.5204, '捷運站', '中山區'],
    ['市政府', 25.0411, 121.5652, '捷運站', '信義區'], ['忠孝復興', 25.0416, 121.5437, '捷運站', '大安區'], ['忠孝新生', 25.0423, 121.5329, '捷運站', '中正區'],
    ['台北101', 25.0336, 121.5648, '捷運站', '信義區'], ['公館', 25.0147, 121.5343, '捷運站', '中正區'], ['東門', 25.0338, 121.5288, '捷運站', '大安區'],
    ['古亭', 25.0263, 121.5229, '捷運站', '中正區'], ['士林', 25.0935, 121.5262, '捷運站', '士林區'], ['板橋', 25.0143, 121.4627, '捷運站', '新北市板橋區'],
    ['南港', 25.0521, 121.6069, '捷運站', '南港區'], ['台中車站', 24.1369, 120.6869, '火車站', '台中市中區'], ['台南車站', 22.9971, 120.2127, '火車站', '台南市東區'],
    ['高雄車站', 22.6397, 120.3021, '火車站', '高雄市三民區'], ['美麗島', 22.6315, 120.3019, '捷運站', '高雄市新興區']];
  var ALIAS = { '臺北車站': '台北車站', '北車': '台北車站', '台北101／世貿': '台北101', '101': '台北101' };
  function spotKey(q) { var k = q.replace(/\s|捷運/g, '').replace(/站$/, ''); return ALIAS[k] || ALIAS[k + '站'] || (k === '台北車' ? '台北車站' : k); }
  function spotLabel(sp) { return /站$/.test(sp[0]) ? sp[0] : sp[0] + '站'; }
  function spotHit(sp) { return { name: sp[0], lat: sp[1], lon: sp[2] }; }
  async function geocode(q) {
    var key = spotKey(q);
    for (var i = 0; i < SPOTS.length; i++) if (key && (SPOTS[i][0].replace(/站$/, '') === key || SPOTS[i][0] === key || SPOTS[i][0] === q)) return spotHit(SPOTS[i]);
    var ctrl = new AbortController(), timer = setTimeout(function () { ctrl.abort(); }, 8000);
    try {
      var r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=tw&accept-language=zh-TW&q=' + encodeURIComponent(q), { signal: ctrl.signal });
      var j = r.ok ? await r.json() : [];
      if (j[0]) return { name: q, lat: +j[0].lat, lon: +j[0].lon };
    } catch (e) { /* 查不到就當作沒有結果 */ } finally { clearTimeout(timer); }
    return null;
  }
  function pickOrigin(hit) {
    state.manual = hit;
    state.notice = '以「' + hit.name + '」為起點。按右上角的定位鈕可以改用目前位置。';
    state.selected = null; state.skipped = [];
    showView('list');
    renderMe();
    map.setView([hit.lat, hit.lon], 16, { animate: false });
    loadPlaces(hit);
  }

  /* 05 定位被拒／更改起點：整頁，輸入地點或從常用地點挑 */
  function openWhere() { showView('where'); renderWhere(); $('#view-where').scrollTop = 0; }
  function whereMatches(q) {
    var k = spotKey(q || '');
    return SPOTS.filter(function (sp) { return !k || sp[0].indexOf(k) >= 0 || k.indexOf(sp[0].replace(/站$/, '')) >= 0 || sp[4].indexOf(k) >= 0; });
  }
  function renderWhereList() {
    var q = ($('#manual-q') || {}).value || '', list = $('#where-list'), hits = whereMatches(q.trim()).slice(0, 8);
    $('#where-h').textContent = q.trim() ? '符合「' + q.trim() + '」' : '所有站點';
    list.replaceChildren();
    hits.forEach(function (sp) {
      var b = el('button', { type: 'button', class: 'w-row card', onclick: function () { pickOrigin(spotHit(sp)); } });
      b.innerHTML = '<span class="tile sm t-c3"><i>' + icon('pin') + '</i></span><span class="tx"><b></b><span></span></span>' + icon('next');
      b.querySelector('b').textContent = spotLabel(sp);
      b.querySelector('.tx span').textContent = sp[3] + '・' + sp[4];
      list.appendChild(el('li', {}, b));
    });
    if (!hits.length) list.appendChild(el('li', { class: 'empty' }, '清單裡沒有這個地點。按上面的「搜尋」找找看。'));
  }
  function renderWhere() {
    var box = $('#view-where');
    box.replaceChildren();
    var closeBtn = el('button', { type: 'button', class: 'icon-btn close', 'aria-label': '關閉，回到清單', onclick: backToList });
    closeBtn.innerHTML = icon('close');
    var st = el('span', { class: 'w-state', id: 'where-state' }); st.innerHTML = icon('locate');
    st.appendChild(el('span', {}, state.user ? '目前使用定位' : (state.geoMsg || '定位沒有開啟')));
    var pinDecor = el('span', { class: 'w-pin' }); pinDecor.innerHTML = '<i>' + icon('pin') + '</i>';
    box.appendChild(el('div', { class: 'w-hero' },
      el('span', { class: 'round', style: 'left:190px;top:-110px;width:320px;height:320px;background:#ffffff12' }),
      el('span', { class: 'round', style: 'left:-120px;top:190px;width:260px;height:260px;background:#ffffff0f' }),
      pinDecor, closeBtn,
      el('h2', { tabindex: '-1' }, '你在哪裡？'),
      el('p', {}, '沒開定位也沒關係，', el('br'), '告訴我地點，一樣找得到冷氣'),
      st));

    var form = el('form', { class: 'w-search manual', id: 'manual', role: 'search' });
    form.innerHTML = icon('search');
    var input = el('input', { id: 'manual-q', name: 'q', type: 'search', inputmode: 'search', enterkeyhint: 'search', autocomplete: 'off', 'aria-label': '輸入地點', placeholder: '輸入地點，例如：西門站' });
    form.appendChild(input);
    form.appendChild(el('button', { type: 'submit', class: 'w-go', id: 'btn-search' }, '搜尋'));
    var msg = el('p', { class: 'w-msg', id: 'where-msg', role: 'status' }, state.manual ? '目前以「' + state.manual.name + '」為起點。' : '');
    input.addEventListener('input', renderWhereList);
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var q = input.value.trim();
      if (!q) { input.focus(); return; }
      msg.textContent = '正在找「' + q + '」…';
      var hit = await geocode(q);
      if (!hit) { msg.textContent = '找不到「' + q + '」。換個寫法試試，例如捷運站名或路名。'; input.focus(); return; }
      pickOrigin(hit);
    });
    var here = el('button', { type: 'button', class: 'w-here', onclick: function () { locate(false); } });
    here.innerHTML = '<i>' + icon('locate') + '</i><span class="tx"><b>使用目前位置</b><span>點一下，再要求一次定位權限</span></span>' + icon('next');
    var pills = el('div', { class: 'pills' });
    ['台北車站', '西門', '中山', '市政府'].forEach(function (name) {
      var sp = SPOTS.filter(function (x) { return x[0] === name; })[0];
      pills.appendChild(el('button', { type: 'button', class: 'pill' + (state.manual && state.manual.name === name ? ' on' : ''), onclick: function () { pickOrigin(spotHit(sp)); } }, spotLabel(sp)));
    });
    box.appendChild(el('div', { class: 'w-body' }, form, msg, here,
      el('h3', { class: 'w-h' }, '常用地點'), pills,
      el('h3', { class: 'w-h', id: 'where-h' }, '所有站點'), el('ul', { class: 'w-list', id: 'where-list' })));
    renderWhereList();
  }

  function locate(auto) {
    if (!navigator.geolocation) { useDefault('這個瀏覽器不支援定位'); return; }
    if (auto === true && geoDenied()) { useDefault('上次沒有開啟定位'); return; }
    state.notice = '';
    var ws = $('#where-state span'); if (ws && state.view === 'where') ws.textContent = '正在取得定位…';
    navigator.geolocation.getCurrentPosition(function (pos) {
      setGeo('');
      state.user = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      state.manual = null; state.geoMsg = '';
      state.notice = '';
      if (state.view === 'where') showView('list');
      renderMe();
      moveTo(state.user.lat, state.user.lon, 16);
      loadPlaces(state.user);
    }, function (err) {
      if (err && err.code === 1) setGeo('denied');
      useDefault(err && err.code === 1 ? '沒有定位權限' : '取得定位失敗');
    }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
  }

  /* ---------- 搜尋這個區域 ---------- */
  var searchBtn = $('#btn-search-here');
  function updateSearchHere() {
    var c = map.getCenter();
    searchBtn.hidden = !(state.view === 'list' && !state.loading && CAL.distance({ lat: c.lat, lon: c.lng }, state.loadedCenter) > 350);
  }
  map.on('moveend', updateSearchHere);
  map.on('moveend', renderMarkers);
  map.on('movestart', closePickMenu);
  searchBtn.addEventListener('click', function () {
    var c = map.getCenter();
    searchBtn.hidden = true;
    loadPlaces({ lat: c.lat, lon: c.lng });
  });
  $('#btn-locate').innerHTML = icon('locate');
  $('#btn-locate').addEventListener('click', function () { locate(false); });
  $('#loc-ic').innerHTML = icon('pin');
  $('#btn-where').addEventListener('click', openWhere);
  $('#btn-back-map').innerHTML = icon('back');
  $('#btn-back-map').addEventListener('click', backToList);

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (state.view === 'report') { state.arrival = false; openInfo(state.selected); }
    else if (state.view !== 'list') backToList();
  });
  setInterval(function () { if (!document.hidden && state.view !== 'report' && state.view !== 'where') render(); }, 60000);

  /* ---------- 啟動 ---------- */
  buildSort();
  render();
  // 展示用：網址加 ?at=緯度,經度,名稱 就直接以那個地點為起點，不問定位（錄 Demo 時不受瀏覽器定位權限影響）
  var at = /[?&]at=(-?[\d.]+),(-?[\d.]+)(?:,([^&]*))?/.exec(location.search);
  if (at) {
    state.manual = { name: at[3] ? decodeURIComponent(at[3]) : '指定地點', lat: +at[1], lon: +at[2] };
    renderMe();
    map.setView([state.manual.lat, state.manual.lon], 16, { animate: false });
    loadPlaces(state.manual);
  } else locate(true);
})();
