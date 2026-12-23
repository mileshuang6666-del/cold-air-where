/* 冷氣在哪裡：介面與資料流程。
   三個決策節點：清單與地圖（快速篩選）→ 地點資訊（進入前確認）→ 回報（維持資訊即時性）。
   回報目前存在這台裝置的瀏覽器（localStorage），換成共用後端時只需要改 Store。 */
(function () {
  'use strict';

  var CAL = window.CAL;
  var DEFAULT_CENTER = { lat: 25.0478, lon: 121.517 }; // 台北車站，定位失敗時使用
  var RADIUS = 900;
  var OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  var OVERPASS_TIMEOUT = 50000; // 公開 Overpass 尖峰時要 30～40 秒才回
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

  /** 冷度訊號格：n 格亮（0 到 3）。內容只有數字，沒有外部資料。 */
  function bars(n) {
    var h = [6, 10, 14], s = '<svg viewBox="0 0 18 16" aria-hidden="true" focusable="false">';
    for (var i = 0; i < 3; i++) {
      s += '<rect x="' + (1 + i * 6) + '" y="' + (15 - h[i]) + '" width="4" height="' + h[i] +
        '" rx="1" fill="currentColor"' + (i < n ? '' : ' opacity=".25"') + '/>';
    }
    return s + '</svg>';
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

  /* 圖示：同一套線條（24 格、線寬 1.75、圓角端點） */
  var ICONS = {
    snow: '<path d="M12 2.5v19M3.8 7.25l16.4 9.5M20.2 7.25L3.8 16.75M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5"/>',
    mild: '<path d="M12 2.5v19M3.8 7.25l16.4 9.5M20.2 7.25L3.8 16.75"/>',
    heat: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8"/>',
    full: '<circle cx="12" cy="12" r="8.5"/><path d="M6 18L18 6"/>',
    cafe: '<path d="M5 9h11v5.5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16M8.5 3.5v2.5M12.5 3.5v2.5"/>',
    locate: '<path d="M20.5 3.5L3.6 10.4l6.8 3.2 3.2 6.8z"/>',
    close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    walk: '<circle cx="13" cy="4.5" r="1.75"/><path d="M9.5 21l2-5.5-2.5-2.5 1.5-5 3 3 3 1M10.5 8L7 9.5v3M14 15.5l1.5 5.5"/>',
    shop: '<path d="M4 9.5l1.6-5.5h12.8L20 9.5M5 12.5V20h14v-7.5"/><path d="M4 9.5a2.67 2.67 0 0 0 5.33 0 2.67 2.67 0 0 0 5.34 0 2.67 2.67 0 0 0 5.33 0M10 20v-4.5h4V20"/>'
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
    return { tone: 'c2', icon: 'mild', text: CAL.SEAT_LABEL[s.seat] };
  }

  function renderMarkers() {
    pinLayer.clearLayers();
    var placed = [], W = 78, H = 34;
    var list = CAL.sortPlaces(visiblePlaces(), 'best', state.sums);
    // 選取中的排最前面，保證它拿到標籤；其餘照綜合排序，重疊的退成圓點
    list.sort(function (a, b) { return (b.id === state.selected) - (a.id === state.selected); });
    list.forEach(function (p, rank) {
      var s = state.sums.get(p.id), st = statusOf(s), sel = p.id === state.selected, html, asTag = false;
      if (st || sel) {
        var pt = map.latLngToContainerPoint([p.lat, p.lon]);
        asTag = sel || !placed.some(function (q) { return Math.abs(q.x - pt.x) < W && Math.abs(q.y - pt.y) < H; });
        if (asTag) placed.push(pt);
      }
      if (asTag && st) html = '<span class="mk mk--' + st.tone + (sel ? ' mk--sel' : '') + '">' + icon(st.icon) + '<b>' + st.text + '</b></span>';
      else if (asTag) html = '<span class="mk mk--none mk--sel">' + icon(p.kind === 'cafe' ? 'cafe' : 'shop') + '</span>';
      else html = '<span class="dot' + (st ? ' dot--' + st.tone : '') + '"></span>';
      var title = p.name + '，' + (st ? st.text : '尚無回報');
      L.marker([p.lat, p.lon], {
        icon: L.divIcon({ className: 'mk-wrap', html: html, iconSize: [0, 0] }),
        title: title, alt: title, keyboard: true, zIndexOffset: sel ? 2000 : asTag ? 1000 - rank : st ? 200 : 0
      }).on('click', function () { openInfo(p.id); }).addTo(pinLayer);
    });
  }

  function renderMe() {
    if (meMarker) { meMarker.remove(); meMarker = null; }
    if (!state.user) return;
    meMarker = L.marker([state.user.lat, state.user.lon], {
      icon: L.divIcon({ className: '', html: '<span class="me"></span>', iconSize: [16, 16], iconAnchor: [8, 8] }),
      interactive: false, keyboard: false, title: '你的位置'
    }).addTo(map);
  }

  /* ---------- 面板切換 ---------- */
  var sheet = $('#sheet');
  function setSnap(snap) {
    state.snap = snap;
    sheet.dataset.snap = snap;
    setTimeout(function () { map.invalidateSize({ animate: false }); }, 280);
  }
  var dragged = false;
  $('#grip').addEventListener('click', function () {
    if (dragged) { dragged = false; return; }
    setSnap(state.snap === 'half' ? 'full' : state.snap === 'full' ? 'peek' : 'half');
  });

  /* 面板拖曳：跟著手指 1:1 移動，放開時依速度推算落點再吸附（peek／half／full）。桌機側欄不啟用。 */
  (function () {
    var d = null, SNAPS = ['peek', 'half', 'full'];
    function px(n) { var vh = window.innerHeight; return n === 'peek' ? 96 : n === 'full' ? vh * 0.84 : vh * 0.46; }
    function band(over, dim) { return (over * dim * 0.55) / (dim + 0.55 * Math.abs(over)); }
    sheet.addEventListener('pointerdown', function (e) {
      if (window.innerWidth >= 880 || !e.target.closest('.grip, .head, .info-head')) return;
      if (e.target.closest('.close')) return;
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

  function showView(name) {
    state.view = name;
    ['list', 'info', 'report'].forEach(function (v) { $('#view-' + v).hidden = v !== name; });
    if (name === 'info') setSnap('half');
    if (name === 'report') setSnap('full');
    updateSearchHere();
  }

  function openInfo(id, keepNote, note) {
    state.selected = id;
    if (!keepNote) state.justReported = false;
    state.infoNote = note || '';
    showView('info');
    render();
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
    openInfo(next.id, false, '換成下一家最適合的地點。');
    state.skipped = skipped;
  }
  function backToList() {
    state.skipped = [];
    state.selected = null;
    state.justReported = false;
    state.infoNote = '';
    showView('list');
    render();
  }
  function openReport(arrival) { state.arrival = !!arrival; showView('report'); renderReport(); var f = $('#view-report .place-name'); if (f) f.focus({ preventScroll: true }); }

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
      input.addEventListener('change', function () { state.sort = s[0]; render(); });
      box.appendChild(el('label', { for: 'sort-' + s[0] }, input, el('span', {}, s[1])));
    });
  }

  function reportText(s) {
    var parts = [];
    if (s.cold) parts.push('冷氣' + CAL.COLD_LABEL[s.cold]);
    if (s.seat) parts.push(CAL.SEAT_LABEL[s.seat]);
    return parts.join('，');
  }

  function rowFor(p) {
    var s = state.sums.get(p.id), st = statusOf(s);
    var glyph = el('span', { class: 'glyph' });
    glyph.innerHTML = icon(p.kind === 'cafe' ? 'cafe' : 'shop');
    var side;
    if (st) {
      var chip = el('span', { class: 'st st--' + st.tone });
      chip.innerHTML = icon(st.icon) + '<b>' + st.text + '</b>';
      var extra = (s.seat && s.seat !== 1 && s.cold ? CAL.SEAT_LABEL[s.seat] + '・' : '') + CAL.ageText(Date.now() - s.latest);
      side = el('span', { class: 'side' }, chip, el('span', { class: 'side-note' }, extra));
    } else {
      side = el('span', { class: 'side' }, el('span', { class: 'side-note' }, p.open == null ? '營業時間未知' : '尚無回報'));
    }
    var label = p.name + (p.branch ? ' ' + p.branch : '') + '，' + p.typeLabel + '，步行 ' + CAL.walkMin(p.dist) + ' 分鐘，' + (s ? reportText(s) : '尚無回報') + (p.open == null ? '，營業時間未知' : '');
    return el('li', {},
      el('button', { type: 'button', class: 'row', 'aria-label': label, onclick: function () { openInfo(p.id); } },
        glyph,
        el('span', {}, el('span', { class: 'name' }, p.name), el('br'),
          el('span', { class: 'sub' }, (p.branch || p.typeLabel) + '・步行 ' + CAL.walkMin(p.dist) + ' 分鐘' + (p.open == null && st ? '・營業時間未知' : ''))),
        side));
  }

  function renderList() {
    var rows = $('#rows'), status = $('#status'), notice = $('#notice'), foot = $('#foot');
    rows.replaceChildren();
    notice.hidden = !state.notice;
    notice.textContent = state.notice;
    $('#manual').hidden = !state.askManual;

    if (state.loading) { status.textContent = '正在找附近的咖啡廳和便利商店…'; foot.replaceChildren(); return; }
    if (state.error) {
      status.textContent = '';
      rows.appendChild(el('li', { class: 'empty' },
        el('strong', {}, '地點資料載入失敗'), state.error + ' 請確認網路後重試。',
        el('br'), el('button', { type: 'button', class: 'link', onclick: function () { loadPlaces(state.center); } }, '重新載入')));
      foot.replaceChildren();
      return;
    }

    var shown = visiblePlaces();
    var hidden = state.places.length - shown.length;
    var sorted = CAL.sortPlaces(shown, state.sort, state.sums);
    var reported = shown.filter(function (p) { return state.sums.get(p.id); }).length;
    status.replaceChildren(
      el('span', {}, '附近 '), el('strong', {}, shown.length + ' 個地點'), el('span', {}, '，其中 '),
      el('strong', {}, reported + ' 個'), el('span', {}, '有 90 分鐘內的回報' + (hidden ? '（另有 ' + hidden + ' 個未營業，已隱藏）' : '')));
    if (!shown.length) {
      rows.appendChild(el('li', { class: 'empty' }, el('strong', {}, '這個範圍找不到營業中的咖啡廳或便利商店'), '把地圖移到別的地方，再按「搜尋這個區域」。'));
    }
    sorted.forEach(function (p) { rows.appendChild(rowFor(p)); });

    var demoBtn = Store.hasDemo()
      ? el('button', { type: 'button', class: 'link', onclick: function () { Store.clearDemo(); render(); } }, '清除範例回報')
      : el('button', { type: 'button', class: 'link', onclick: addDemo }, '載入範例回報（僅供展示排序效果）');
    foot.replaceChildren(
      el('p', {}, '地點資料來自 OpenStreetMap' + (coolmap ? '，冷氣與座位資訊來自環境部 Cool Map 開放資料' : '') + '。回報只存在這台裝置的瀏覽器，尚未與其他人共用，也不保證營業時間與冷氣狀況。'),
      shown.length ? demoBtn : null);

    var near = CAL.sortPlaces(shown, 'near', state.sums)[0];
    $('#map-summary').textContent = shown.length
      ? '地圖上有 ' + shown.length + ' 個地點，最近的是' + near.name + '，約 ' + CAL.distText(near.dist) + '。完整清單在地圖下方。'
      : '這個範圍沒有找到營業中的地點。';
  }

  /* ---------- 地點資訊：結論 → 證據 → 細節 ---------- */
  function meter(title, valueText, filled, warm, noteText, na) {
    var head = el('div', { class: 'meter-head' }, el('h3', {}, title), el('b', { class: (warm ? 'hot' : '') + (na ? ' na' : '') }, valueText));
    var box = el('div', {}, head);
    if (filled != null) {
      var bar = el('div', { class: 'bar' + (warm ? ' warm' : ''), role: 'img', 'aria-label': title + '：' + valueText });
      for (var i = 0; i < 3; i++) bar.appendChild(el('i', { class: i < filled ? 'on' : '' }));
      box.appendChild(bar);
    }
    if (noteText) box.appendChild(el('p', { class: 'meter-note' }, noteText));
    return box;
  }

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

  function renderInfo() {
    var box = $('#view-info'), p = placeById(state.selected);
    box.replaceChildren();
    if (!p) { box.appendChild(el('p', { class: 'empty' }, '找不到這個地點，請回到清單。')); return; }
    var s = state.sums.get(p.id);
    var all = Store.list(p.id).sort(function (a, b) { return b.t - a.t; });
    var v = verdict(p, s);
    var age = s ? CAL.ageText(Date.now() - s.latest) + '回報' : null;

    var closeBtn = el('button', { type: 'button', class: 'close', 'aria-label': '回到清單', onclick: backToList });
    closeBtn.innerHTML = icon('close');
    box.appendChild(el('header', { class: 'info-head' },
      el('div', {},
        el('h2', { class: 'place-name', tabindex: '-1' }, p.name),
        el('p', { class: 'place-meta' }, (p.branch ? p.branch + '・' : '') + p.typeLabel + '・步行 ' + CAL.walkMin(p.dist) + ' 分鐘・' + CAL.distText(p.dist) + '・' + (p.open === true ? '營業中' : '營業時間未知'))),
      closeBtn));
    if (state.justReported) box.appendChild(el('p', { class: 'done', role: 'status' }, '已收到你的回報。', el('span', {}, '它會在 90 分鐘內影響這裡的排序。')));
    if (state.infoNote) box.appendChild(el('p', { class: 'done', role: 'status' }, state.infoNote));

    // 結論
    var st0 = statusOf(s), vEl = el('p', { class: 'verdict verdict--' + (st0 ? st0.tone : 'none') });
    vEl.innerHTML = icon(st0 ? st0.icon : (p.kind === 'cafe' ? 'cafe' : 'shop'));
    vEl.appendChild(el('span', {}, v.text));
    box.appendChild(vEl);

    // 證據
    box.appendChild(el('div', { class: 'meters' },
      meter('冷氣強度', s && s.cold ? CAL.COLD_LABEL[s.cold] : '尚無回報', s && s.cold ? s.cold : 0, s && s.cold === 1, s && s.cold ? age : null, !(s && s.cold)),
      meter('空位', s && s.seat ? CAL.SEAT_LABEL[s.seat] : '尚無回報', s && s.seat ? s.seat : 0, s && s.seat === 1, s && s.seat ? age : null, !(s && s.seat)),
      meter('冷氣、座位（官方）', p.coolmap ? (p.ac ? '有冷氣' : '無冷氣') + '，' + (p.seats ? '有座位' : '座位未標示') : '尚無官方資料', null, false, p.coolmap ? '環境部 Cool Map' : null, !p.coolmap)));

    // 決策
    var nav = 'https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=' + p.lat + ',' + p.lon;
    box.appendChild(el('div', { class: 'actions two' },
      (function () { var a = el('a', { class: 'btn', href: nav, target: '_blank', rel: 'noopener', onclick: function () { startTrip(p.id); } }); a.innerHTML = icon('walk'); a.appendChild(el('span', {}, '前往')); return a; })(),
      el('button', { type: 'button', class: 'btn ghost', onclick: function () { another(p); } }, '換一家')));

    // 細節
    box.appendChild(el('p', { class: 'hours' }, '營業時間：' + (p.hours || '地圖資料未提供') + '。' + (s ? '共 ' + s.count + ' 則有效回報。' : '回報 90 分鐘後失效。')));
    var reportList = el('details', { class: 'reports' }, el('summary', {}, '用戶回報列表（' + all.length + '）'));
    if (!all.length) reportList.appendChild(el('p', { class: 'meter-note' }, '還沒有人回報這裡的狀況。'));
    all.slice(0, 12).forEach(function (r) {
      var expired = Date.now() - r.t > CAL.TTL;
      reportList.appendChild(el('div', { class: 'report-item' },
        el('span', {}, reportText({ cold: r.cold, seat: r.seat != null ? r.seat : r.crowd }), r.demo ? el('span', { class: 'tag' }, '範例') : null),
        el('span', {}, CAL.ageText(Date.now() - r.t) + (expired ? '（已過期）' : ''))));
    });
    box.appendChild(reportList);
    box.appendChild(el('button', { type: 'button', class: 'link', onclick: function () { openReport(false); } }, '已經在這裡？回報現況'));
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

  /* ---------- 回報：冷度、空位各點一下 ---------- */
  function choices(name, items) {
    var wrap = el('div', { class: 'choices' });
    items.forEach(function (it) {
      var input = el('input', { type: 'radio', name: name, value: it[0], id: name + '-' + it[0] });
      wrap.appendChild(el('label', { for: name + '-' + it[0] }, input, el('span', {}, it[1])));
    });
    return wrap;
  }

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
    openInfo(next.id, false, '已回報「' + p.name + '」客滿。這是附近最適合的下一家。');
  }

  function renderReport() {
    var box = $('#view-report'), p = placeById(state.selected);
    box.replaceChildren();
    if (!p) { backToList(); return; }
    var err = el('p', { class: 'form-error', role: 'alert' });
    var form = el('form', { novalidate: true },
      el('fieldset', {}, el('legend', {}, '冷氣強度'), choices('cold', [['3', '很冷'], ['2', '剛好'], ['1', '偏熱']])),
      el('fieldset', {}, el('legend', {}, '空位'), choices('seat', [['3', '有位子'], ['2', '位子不多'], ['1', '客滿']])),
      err,
      el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'btn' }, '送出'),
        el('button', { type: 'button', class: 'btn ghost', onclick: function () { state.arrival = false; openInfo(p.id); } }, state.arrival ? '略過' : '取消')),
      el('button', { type: 'button', class: 'link warn', onclick: function () { cannotEnter(p); } }, '進不去？一鍵回報客滿，推薦下一家'));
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
    box.appendChild(el('button', { type: 'button', class: 'back', onclick: function () { state.arrival = false; openInfo(p.id); } }, '‹ 回到地點資訊'));
    if (state.arrival) box.appendChild(el('p', { class: 'arrive', role: 'status' }, el('strong', {}, '你到了'), '那裡冷嗎？冷氣和空位各選一個，再按送出。'));
    box.appendChild(el('h2', { class: 'place-name', tabindex: '-1' }, p.name));
    box.appendChild(el('p', { class: 'place-meta', style: 'margin-bottom:20px' }, '回報只有這台裝置看得到，90 分鐘後失效。'));
    box.appendChild(form);
  }

  /* ---------- 範例回報（展示用，明確標示） ---------- */
  function addDemo() {
    var pats = [[3, 3], [3, 1], [2, 2], [1, 3], [2, 3], [3, 2], [1, 1], [2, 2]];
    var now = Date.now();
    CAL.sortPlaces(visiblePlaces(), 'near', new Map()).slice(0, pats.length).forEach(function (p, i) {
      Store.add({ id: 'demo' + i + now.toString(36), placeId: p.id, cold: pats[i][0], seat: pats[i][1], t: now - (i * 7 + 3) * 60000, demo: true });
    });
    render();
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

  async function fetchRemote(c) {
    try { var hit = sessionStorage.getItem(cacheKey(c)); if (hit) return JSON.parse(hit); } catch (e) { /* 沒有快取 */ }
    var lastErr = null;
    for (var i = 0; i < OVERPASS.length; i++) {
      var ctrl = new AbortController(), timer = setTimeout(function () { ctrl.abort(); }, OVERPASS_TIMEOUT);
      try {
        var res = await fetch(OVERPASS[i], {
          method: 'POST', signal: ctrl.signal,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query(c))
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        var json = await res.json();
        try { sessionStorage.setItem(cacheKey(c), JSON.stringify(json)); } catch (e) { /* 配額已滿 */ }
        return json;
      } catch (e) { lastErr = e; } finally { clearTimeout(timer); }
    }
    throw lastErr || new Error('無法連線');
  }

  async function fetchElements(c) {
    try { var demo = await fetchDemo(c); if (demo) return demo; } catch (e) { /* 改用其他來源 */ }
    try { var local = await fetchLocal(c); if (local) return local; } catch (e) { /* 改問 Overpass */ }
    return fetchRemote(c);
  }

  async function loadPlaces(c) {
    state.center = { lat: c.lat, lon: c.lon };
    state.loading = true; state.error = null;
    if (state.view === 'list') renderList();
    var slow = setTimeout(function () {
      if (state.loading && state.view === 'list') $('#status').textContent = '這一區要即時查詢，地點服務較慢，大約需要 30 秒…';
    }, 6000);
    try {
      var json = await fetchElements(state.center);
      var origin = state.user || state.manual || state.center;
      var now = new Date();
      state.places = CAL.parsePlaces(json, origin).slice(0, 120);
      state.places.forEach(function (p) { p.open = CAL.openState(p.hours, now); });
      await applyCoolMap(state.places);
      state.loadedCenter = state.center;
      state.loading = false;
    } catch (e) {
      state.places = []; state.loading = false; state.error = '地點服務暫時沒有回應。';
    }
    clearTimeout(slow);
    render();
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
    state.askManual = !state.user;
    if (state.user) { state.notice = msg; renderList(); return; }
    if (state.manual) { state.notice = msg + '，目前以「' + state.manual.name + '」為起點。'; renderList(); return; }
    state.notice = msg + '。輸入你在哪裡，或先看台北車站附近。';
    map.setView([DEFAULT_CENTER.lat, DEFAULT_CENTER.lon], 16, { animate: false }); loadPlaces(DEFAULT_CENTER);
  }

  /* 手動輸入地點：先查內建的常用地點，查不到再問 OpenStreetMap 的地名服務。 */
  var SPOTS = [['台北車站', 25.0478, 121.517], ['臺北車站', 25.0478, 121.517], ['北車', 25.0478, 121.517], ['西門', 25.0421, 121.5082], ['中山', 25.0527, 121.5204],
    ['忠孝復興', 25.0416, 121.5437], ['忠孝新生', 25.0423, 121.5329], ['市政府', 25.0411, 121.5652], ['台北101', 25.0336, 121.5648], ['公館', 25.0147, 121.5343],
    ['東門', 25.0338, 121.5288], ['古亭', 25.0263, 121.5229], ['士林', 25.0935, 121.5262], ['板橋', 25.0143, 121.4627], ['南港', 25.0521, 121.6069],
    ['台中車站', 24.1369, 120.6869], ['台南車站', 22.9971, 120.2127], ['高雄車站', 22.6397, 120.3021], ['美麗島', 22.6315, 120.3019]];
  async function geocode(q) {
    var key = q.replace(/\s|捷運|站$/g, '');
    for (var i = 0; i < SPOTS.length; i++) if (key && (SPOTS[i][0].replace(/站$/, '') === key || SPOTS[i][0] === q)) return { name: SPOTS[i][0], lat: SPOTS[i][1], lon: SPOTS[i][2] };
    var ctrl = new AbortController(), timer = setTimeout(function () { ctrl.abort(); }, 8000);
    try {
      var r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=tw&accept-language=zh-TW&q=' + encodeURIComponent(q), { signal: ctrl.signal });
      var j = r.ok ? await r.json() : [];
      if (j[0]) return { name: q, lat: +j[0].lat, lon: +j[0].lon };
    } catch (e) { /* 查不到就當作沒有結果 */ } finally { clearTimeout(timer); }
    return null;
  }
  $('#manual').addEventListener('submit', async function (e) {
    e.preventDefault();
    var input = $('#manual-q'), q = input.value.trim();
    if (!q) { input.focus(); return; }
    state.notice = '正在找「' + q + '」…'; renderList();
    var hit = await geocode(q);
    if (!hit) { state.notice = '找不到「' + q + '」。換個寫法試試，例如捷運站名或路名。'; renderList(); input.focus(); return; }
    state.manual = hit; state.askManual = true;
    state.notice = '以「' + hit.name + '」為起點。按右下角的定位鈕可以改用目前位置。';
    input.value = '';
    map.setView([hit.lat, hit.lon], 16, { animate: false });
    loadPlaces(hit);
  });

  function locate(auto) {
    if (!navigator.geolocation) { useDefault('這個瀏覽器不支援定位'); return; }
    if (auto === true && geoDenied()) { useDefault('上次沒有開啟定位'); return; }
    state.notice = '';
    navigator.geolocation.getCurrentPosition(function (pos) {
      setGeo('');
      state.user = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      state.manual = null; state.askManual = false;
      state.notice = '';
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
  map.on('zoomend', renderMarkers);
  searchBtn.addEventListener('click', function () {
    var c = map.getCenter();
    searchBtn.hidden = true;
    loadPlaces({ lat: c.lat, lon: c.lng });
  });
  $('#btn-locate').innerHTML = icon('locate');
  $('#btn-locate').addEventListener('click', function () { locate(false); });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.view === 'report') openInfo(state.selected);
    else if (e.key === 'Escape' && state.view === 'info') backToList();
  });
  setInterval(function () { if (!document.hidden && state.view !== 'report') render(); }, 60000);

  /* ---------- 啟動 ---------- */
  buildSort();
  render();
  locate(true);
})();
