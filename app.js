/* 冷氣在哪裡：介面與資料流程。
   三個決策節點：清單與地圖（快速篩選）→ 地點資訊（進入前確認）→ 回報（維持資訊即時性）。
   回報目前存在這台裝置的瀏覽器（localStorage），換成共用後端時只需要改 Store。 */
(function () {
  'use strict';

  var CAL = window.CAL;
  var DEFAULT_CENTER = { lat: 25.0478, lon: 121.517 }; // 台北車站，定位失敗時使用
  var RADIUS = 900;
  var OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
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
    places: [], sums: new Map(), sort: 'near', selected: null,
    view: 'list', snap: 'half', loading: true, error: null, notice: '', justReported: false
  };

  /* ---------- 地圖 ---------- */
  var map = L.map('map', { zoomControl: false }).setView([DEFAULT_CENTER.lat, DEFAULT_CENTER.lon], 16);
  L.control.zoom({ position: 'topright' }).addTo(map);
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

  function renderMarkers() {
    pinLayer.clearLayers();
    state.places.forEach(function (p) {
      var s = state.sums.get(p.id);
      var cls = 'pin' + (s ? '' : ' pin--none') + (p.id === state.selected ? ' pin--sel' : '');
      var icon = L.divIcon({ className: '', html: '<span class="' + cls + '">' + bars(s ? s.cold : 0) + '</span>', iconSize: [36, 36], iconAnchor: [18, 18] });
      var title = p.name + '，' + (s ? '冷氣' + CAL.COLD_LABEL[s.cold] : '尚無回報');
      L.marker([p.lat, p.lon], { icon: icon, title: title, alt: title, keyboard: true, riseOnHover: true })
        .on('click', function () { openInfo(p.id); })
        .addTo(pinLayer);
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
  $('#grip').addEventListener('click', function () {
    setSnap(state.snap === 'half' ? 'full' : state.snap === 'full' ? 'peek' : 'half');
  });

  function showView(name) {
    state.view = name;
    ['list', 'info', 'report'].forEach(function (v) { $('#view-' + v).hidden = v !== name; });
    if (name === 'info') setSnap('half');
    if (name === 'report') setSnap('full');
    updateSearchHere();
  }

  function openInfo(id, keepNote) {
    state.selected = id;
    if (!keepNote) state.justReported = false;
    showView('info');
    render();
    var p = placeById(id);
    if (p) moveTo(p.lat, p.lon);
    var h = $('#view-info .place-name');
    if (h) h.focus({ preventScroll: true });
  }
  function backToList() {
    state.selected = null;
    state.justReported = false;
    showView('list');
    render();
  }
  function openReport() { showView('report'); renderReport(); var f = $('#view-report .place-name'); if (f) f.focus({ preventScroll: true }); }

  function placeById(id) { return state.places.filter(function (p) { return p.id === id; })[0]; }

  /* ---------- 清單 ---------- */
  var SORTS = [['cold', '最冷'], ['enter', '可進入'], ['near', '最近']];
  function buildSort() {
    var box = $('#sort');
    SORTS.forEach(function (s) {
      var input = el('input', { type: 'radio', name: 'sort', value: s[0], id: 'sort-' + s[0] });
      if (s[0] === state.sort) input.checked = true;
      input.addEventListener('change', function () { state.sort = s[0]; render(); });
      box.appendChild(el('label', { for: 'sort-' + s[0] }, input, el('span', {}, s[1])));
    });
  }

  function rowFor(p) {
    var s = state.sums.get(p.id);
    var glyph = el('span', { class: 'glyph' + (s ? '' : ' none') });
    glyph.innerHTML = bars(s ? s.cold : 0);
    var side = s
      ? el('span', { class: 'side' }, el('b', { class: s.crowd === 1 ? 'hot' : '' }, '人流' + CAL.CROWD_LABEL[s.crowd]), CAL.ageText(Date.now() - s.latest))
      : el('span', { class: 'side' }, '尚無回報');
    var label = p.name + '，' + p.typeLabel + '，步行 ' + CAL.walkMin(p.dist) + ' 分鐘，' +
      (s ? '冷氣' + CAL.COLD_LABEL[s.cold] + '，人流' + CAL.CROWD_LABEL[s.crowd] : '尚無回報');
    return el('li', {},
      el('button', { type: 'button', class: 'row', 'aria-label': label, onclick: function () { openInfo(p.id); } },
        glyph,
        el('span', {}, el('span', { class: 'name' }, p.name), el('br'),
          el('span', { class: 'sub' }, p.typeLabel + '，步行 ' + CAL.walkMin(p.dist) + ' 分鐘（' + CAL.distText(p.dist) + '）')),
        side));
  }

  function renderList() {
    var rows = $('#rows'), status = $('#status'), notice = $('#notice'), foot = $('#foot');
    rows.replaceChildren();
    notice.hidden = !state.notice;
    notice.textContent = state.notice;

    if (state.loading) { status.textContent = '正在找附近的咖啡廳和便利商店…'; foot.replaceChildren(); return; }
    if (state.error) {
      status.textContent = '';
      rows.appendChild(el('li', { class: 'empty' },
        el('strong', {}, '地點資料載入失敗'), state.error + ' 請確認網路後重試。',
        el('br'), el('button', { type: 'button', class: 'link', onclick: function () { loadPlaces(state.center); } }, '重新載入')));
      foot.replaceChildren();
      return;
    }

    var sorted = CAL.sortPlaces(state.places, state.sort, state.sums);
    var reported = state.places.filter(function (p) { return state.sums.get(p.id); }).length;
    status.replaceChildren(
      el('span', {}, '附近 '), el('strong', {}, state.places.length + ' 個地點'), el('span', {}, '，其中 '),
      el('strong', {}, reported + ' 個'), el('span', {}, '有 90 分鐘內的回報'));
    if (!state.places.length) {
      rows.appendChild(el('li', { class: 'empty' }, el('strong', {}, '這個範圍找不到咖啡廳或便利商店'), '把地圖移到別的地方，再按「搜尋這個區域」。'));
    }
    sorted.forEach(function (p) { rows.appendChild(rowFor(p)); });

    var demoBtn = Store.hasDemo()
      ? el('button', { type: 'button', class: 'link', onclick: function () { Store.clearDemo(); render(); } }, '清除範例回報')
      : el('button', { type: 'button', class: 'link', onclick: addDemo }, '載入範例回報（僅供展示排序效果）');
    foot.replaceChildren(
      el('p', {}, '地點資料來自 OpenStreetMap。回報只存在這台裝置的瀏覽器，尚未與其他人共用，也不保證營業時間與冷氣狀況。'),
      state.places.length ? demoBtn : null);

    var near = CAL.sortPlaces(state.places, 'near', state.sums)[0];
    $('#map-summary').textContent = state.places.length
      ? '地圖上有 ' + state.places.length + ' 個地點，最近的是' + near.name + '，約 ' + CAL.distText(near.dist) + '。完整清單在地圖下方。'
      : '這個範圍沒有找到地點。';
  }

  /* ---------- 地點資訊 ---------- */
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

  function renderInfo() {
    var box = $('#view-info'), p = placeById(state.selected);
    box.replaceChildren();
    if (!p) { box.appendChild(el('p', { class: 'empty' }, '找不到這個地點，請回到清單。')); return; }
    var s = state.sums.get(p.id);
    var all = Store.list(p.id).sort(function (a, b) { return b.t - a.t; });

    var sitText = !s || s.sit == null ? '尚無回報' : s.sit ? '可以久坐' : '不適合久坐';
    var meters = el('div', { class: 'meters' },
      meter('冷氣強度', s ? CAL.COLD_LABEL[s.cold] : '尚無回報', s ? s.cold : 0, false, null, !s),
      meter('人流程度', s ? CAL.CROWD_LABEL[s.crowd] : '尚無回報', s ? 4 - s.crowd : 0, s && s.crowd === 1, null, !s),
      meter('適合久坐', sitText, null, s && s.sit === false, s && s.sitCount ? s.sitCount + ' 則回報提到座位' : null, !s || s.sit == null));

    var reportList = el('details', { class: 'reports' }, el('summary', {}, '用戶回報列表（' + all.length + '）'));
    if (!all.length) reportList.appendChild(el('p', { class: 'meter-note' }, '還沒有人回報這裡的狀況。'));
    all.slice(0, 12).forEach(function (r) {
      var sit = r.sit === true ? '，可久坐' : r.sit === false ? '，不適合久坐' : '';
      var expired = Date.now() - r.t > CAL.TTL;
      reportList.appendChild(el('div', { class: 'report-item' },
        el('span', {}, '冷氣' + CAL.COLD_LABEL[r.cold] + '，人流' + CAL.CROWD_LABEL[r.crowd] + sit, r.demo ? el('span', { class: 'tag' }, '範例') : null),
        el('span', {}, CAL.ageText(Date.now() - r.t) + (expired ? '（已過期）' : ''))));
    });

    var nav = 'https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=' + p.lat + ',' + p.lon;
    box.appendChild(el('button', { type: 'button', class: 'back', onclick: backToList }, '‹ 回到清單'));
    box.appendChild(el('h2', { class: 'place-name', tabindex: '-1' }, p.name));
    box.appendChild(el('p', { class: 'place-meta' }, p.typeLabel + '，步行 ' + CAL.walkMin(p.dist) + ' 分鐘（' + CAL.distText(p.dist) + '）'));
    if (state.justReported) box.appendChild(el('p', { class: 'done', role: 'status' }, '已收到你的回報。', el('span', {}, '它會在 90 分鐘內影響這裡的排序。')));
    box.appendChild(meters);
    box.appendChild(el('p', { class: 'hours' }, '營業時間：' + (p.hours || '地圖資料未提供') + '。' + (s ? '共 ' + s.count + ' 則有效回報，最新是' + CAL.ageText(Date.now() - s.latest) + '。' : '回報 90 分鐘後失效。')));
    box.appendChild(el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'btn', onclick: openReport }, '我在這裡，回報現況'),
      el('a', { class: 'btn ghost', href: nav, target: '_blank', rel: 'noopener' }, '用 Google 地圖導航')));
    box.appendChild(reportList);
  }

  /* ---------- 回報 ---------- */
  function choices(name, items, two) {
    var wrap = el('div', { class: 'choices' + (two ? ' two' : '') });
    items.forEach(function (it) {
      var input = el('input', { type: 'radio', name: name, value: it[0], id: name + '-' + it[0], checked: it[2] });
      wrap.appendChild(el('label', { for: name + '-' + it[0] }, input, el('span', {}, it[1])));
    });
    return wrap;
  }

  function renderReport() {
    var box = $('#view-report'), p = placeById(state.selected);
    box.replaceChildren();
    if (!p) { backToList(); return; }
    var err = el('p', { class: 'form-error', role: 'alert' });
    var form = el('form', { novalidate: true },
      el('fieldset', {}, el('legend', {}, '冷氣強度'), choices('cold', [['3', '很冷'], ['2', '剛好'], ['1', '溫暖']])),
      el('fieldset', {}, el('legend', {}, '人流程度'), choices('crowd', [['3', '空曠'], ['2', '正常'], ['1', '擁擠']])),
      el('fieldset', {}, el('legend', {}, '能不能久坐（選填）'), choices('sit', [['u', '不確定', true], ['y', '可以'], ['n', '不適合']])),
      err,
      el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'btn' }, '送出回報'),
        el('button', { type: 'button', class: 'btn ghost', onclick: function () { openInfo(p.id); } }, '取消')));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var d = new FormData(form), cold = d.get('cold'), crowd = d.get('crowd');
      if (!cold || !crowd) {
        err.textContent = '請選冷氣強度和人流程度，兩項都選了才能送出。';
        (form.querySelector(cold ? 'input[name=crowd]' : 'input[name=cold]')).focus();
        return;
      }
      var sit = d.get('sit');
      Store.add({
        id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        placeId: p.id, cold: +cold, crowd: +crowd, sit: sit === 'y' ? true : sit === 'n' ? false : null, t: Date.now()
      });
      state.justReported = true;
      showView('info');
      refreshSums();
      openInfo(p.id, true);
    });
    box.appendChild(el('button', { type: 'button', class: 'back', onclick: function () { openInfo(p.id); } }, '‹ 回到地點資訊'));
    box.appendChild(el('h2', { class: 'place-name', tabindex: '-1' }, p.name));
    box.appendChild(el('p', { class: 'place-meta', style: 'margin-bottom:20px' }, '現在這裡感覺如何？回報只有你看得到，90 分鐘後失效。'));
    box.appendChild(form);
  }

  /* ---------- 範例回報（展示用，明確標示） ---------- */
  function addDemo() {
    var pats = [[3, 3, true], [3, 1, false], [2, 2, true], [1, 3, null], [2, 3, true], [3, 2, false], [1, 1, false], [2, 2, null]];
    var now = Date.now();
    CAL.sortPlaces(state.places, 'near', new Map()).slice(0, pats.length).forEach(function (p, i) {
      Store.add({ id: 'demo' + i + now.toString(36), placeId: p.id, cold: pats[i][0], crowd: pats[i][1], sit: pats[i][2], t: now - (i * 7 + 3) * 60000, demo: true });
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
      var origin = state.user || state.center;
      state.places = CAL.parsePlaces(json, origin).slice(0, 80);
      state.loadedCenter = state.center;
      state.loading = false;
    } catch (e) {
      state.places = []; state.loading = false; state.error = '地點服務暫時沒有回應。';
    }
    clearTimeout(slow);
    render();
    updateSearchHere();
  }

  /* ---------- 定位 ---------- */
  function useDefault(msg) {
    state.notice = msg + (state.user ? '' : '，先顯示台北車站附近。');
    if (!state.user) { map.setView([DEFAULT_CENTER.lat, DEFAULT_CENTER.lon], 16, { animate: false }); loadPlaces(DEFAULT_CENTER); }
    else renderList();
  }
  function locate() {
    if (!navigator.geolocation) { useDefault('這個瀏覽器不支援定位'); return; }
    state.notice = '';
    navigator.geolocation.getCurrentPosition(function (pos) {
      state.user = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      state.notice = '';
      renderMe();
      moveTo(state.user.lat, state.user.lon, 16);
      loadPlaces(state.user);
    }, function (err) {
      useDefault(err && err.code === 1 ? '沒有定位權限，請在瀏覽器網址列開啟' : '取得定位失敗');
    }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
  }

  /* ---------- 搜尋這個區域 ---------- */
  var searchBtn = $('#btn-search-here');
  function updateSearchHere() {
    var c = map.getCenter();
    searchBtn.hidden = !(state.view === 'list' && !state.loading && CAL.distance({ lat: c.lat, lon: c.lng }, state.loadedCenter) > 350);
  }
  map.on('moveend', updateSearchHere);
  searchBtn.addEventListener('click', function () {
    var c = map.getCenter();
    searchBtn.hidden = true;
    loadPlaces({ lat: c.lat, lon: c.lng });
  });
  $('#btn-locate').addEventListener('click', locate);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.view === 'report') openInfo(state.selected);
    else if (e.key === 'Escape' && state.view === 'info') backToList();
  });
  setInterval(function () { if (!document.hidden && state.view !== 'report') render(); }, 60000);

  /* ---------- 啟動 ---------- */
  buildSort();
  render();
  locate();
})();
