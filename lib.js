/* 冷氣在哪裡：純邏輯（距離、回報彙總、排序、文字）。瀏覽器與 Node 共用，方便單獨測試。 */
(function (root) {
  'use strict';

  var TTL = 90 * 60 * 1000; // 回報作為「即時資訊」的有效時間：90 分鐘
  var COLD_LABEL = { 3: '很冷', 2: '剛好', 1: '溫暖' };
  var CROWD_LABEL = { 3: '空曠', 2: '正常', 1: '擁擠' };

  function distance(a, b) {
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function walkMin(meters) { return Math.max(1, Math.round(meters / 75)); }

  function levelOf(avg) { return avg >= 2.5 ? 3 : avg >= 1.75 ? 2 : 1; }

  /** 彙總一個地點的有效回報；越新的回報權重越高。沒有有效回報時回傳 null。 */
  function summarize(reports, now) {
    var w = 0, cs = 0, rs = 0, sitYes = 0, sitN = 0, count = 0, latest = 0;
    reports.forEach(function (r) {
      var age = now - r.t;
      if (age < 0 || age > TTL) return;
      var wt = 1 - 0.5 * (age / TTL);
      w += wt; cs += r.cold * wt; rs += r.crowd * wt; count++;
      if (r.t > latest) latest = r.t;
      if (r.sit === true || r.sit === false) { sitN++; if (r.sit) sitYes++; }
    });
    if (!count) return null;
    return {
      count: count, latest: latest,
      coldAvg: cs / w, cold: levelOf(cs / w),
      crowdAvg: rs / w, crowd: levelOf(rs / w),
      sit: sitN ? sitYes / sitN >= 0.5 : null, sitCount: sitN
    };
  }

  /** mode: 'near' 最近、'cold' 最冷、'enter' 最可進去。有回報的排前面，無回報的依距離排後面。 */
  function sortPlaces(places, mode, sums) {
    var arr = places.slice();
    arr.sort(function (a, b) {
      if (mode === 'near') return a.dist - b.dist;
      var sa = sums.get(a.id), sb = sums.get(b.id);
      if (!sa && !sb) return a.dist - b.dist;
      if (!sa) return 1;
      if (!sb) return -1;
      var key = mode === 'cold' ? 'coldAvg' : 'crowdAvg';
      var d = sb[key] - sa[key];
      return Math.abs(d) > 1e-6 ? d : a.dist - b.dist;
    });
    return arr;
  }

  function ageText(ms) {
    var m = Math.floor(ms / 60000);
    if (m < 1) return '剛剛';
    if (m < 60) return m + ' 分鐘前';
    return Math.floor(m / 60) + ' 小時前';
  }

  function distText(meters) {
    return meters < 1000 ? Math.round(meters / 10) * 10 + ' 公尺' : (meters / 1000).toFixed(1) + ' 公里';
  }

  /** 把 Overpass 回傳的元素轉成地點。名稱、營業時間只當純文字使用。 */
  function parsePlaces(json, origin) {
    var TYPE = { cafe: '咖啡廳', convenience: '便利商店' };
    var out = [], seen = {};
    (json.elements || []).forEach(function (e) {
      var t = e.tags || {};
      var kind = t.amenity === 'cafe' ? 'cafe' : t.shop === 'convenience' ? 'convenience' : null;
      var lat = e.lat != null ? e.lat : e.center && e.center.lat;
      var lon = e.lon != null ? e.lon : e.center && e.center.lon;
      if (!kind || lat == null || lon == null) return;
      var id = e.type + '/' + e.id;
      if (seen[id]) return;
      seen[id] = true;
      var p = {
        id: id, kind: kind, typeLabel: TYPE[kind], lat: lat, lon: lon,
        name: t['name:zh-Hant'] || t.name || t['name:zh'] || t.brand || TYPE[kind],
        hours: t.opening_hours || ''
      };
      p.dist = distance(origin, p);
      out.push(p);
    });
    out.sort(function (a, b) { return a.dist - b.dist; });
    return out;
  }


  /* ---------- 預先切好的地點區塊（data/poi） ---------- */
  var TILE_STEP = 0.05;
  function tileKey(lat, lon) { return Math.floor(lat / TILE_STEP) + '_' + Math.floor(lon / TILE_STEP); }

  /** 涵蓋以 c 為圓心、半徑 meters 的所有區塊代號。 */
  function tilesFor(c, meters) {
    var dLat = meters / 111320, dLon = meters / (111320 * Math.cos(c.lat * Math.PI / 180));
    var out = [];
    for (var y = Math.floor((c.lat - dLat) / TILE_STEP); y <= Math.floor((c.lat + dLat) / TILE_STEP); y++)
      for (var x = Math.floor((c.lon - dLon) / TILE_STEP); x <= Math.floor((c.lon + dLon) / TILE_STEP); x++)
        out.push(y + '_' + x);
    return out;
  }

  /** Overpass 元素 → 精簡列 [type, id, lat, lon, kind, name, hours]；不是咖啡廳或便利商店就回傳 null。 */
  function packElement(e) {
    var t = e.tags || {};
    var kind = t.amenity === 'cafe' ? 'cafe' : t.shop === 'convenience' ? 'convenience' : null;
    var lat = e.lat != null ? e.lat : e.center && e.center.lat;
    var lon = e.lon != null ? e.lon : e.center && e.center.lon;
    if (!kind || lat == null || lon == null) return null;
    var name = t['name:zh-Hant'] || t.name || t['name:zh'] || t.brand || '';
    return [e.type, e.id, Math.round(lat * 1e6) / 1e6, Math.round(lon * 1e6) / 1e6, kind, name, t.opening_hours || ''];
  }

  /** 精簡列 → parsePlaces 吃的 Overpass 元素格式。 */
  function unpackRow(r) {
    var tags = { name: r[5], opening_hours: r[6] };
    if (r[4] === 'cafe') tags.amenity = 'cafe'; else tags.shop = 'convenience';
    return { type: r[0], id: r[1], lat: r[2], lon: r[3], tags: tags };
  }

  var api = {
    TTL: TTL, COLD_LABEL: COLD_LABEL, CROWD_LABEL: CROWD_LABEL,
    distance: distance, walkMin: walkMin, levelOf: levelOf, summarize: summarize,
    sortPlaces: sortPlaces, ageText: ageText, distText: distText, parsePlaces: parsePlaces,
    TILE_STEP: TILE_STEP, tileKey: tileKey, tilesFor: tilesFor, packElement: packElement, unpackRow: unpackRow
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CAL = api;
})(typeof window !== 'undefined' ? window : globalThis);
/* 冷氣在哪裡：純邏輯（距離、回報彙總、排序、文字）。瀏覽器與 Node 共用，方便單獨測試。 */
(function (root) {
  'use strict';

  var TTL = 90 * 60 * 1000; // 回報作為「即時資訊」的有效時間：90 分鐘
  var COLD_LABEL = { 3: '很冷', 2: '剛好', 1: '溫暖' };
  var CROWD_LABEL = { 3: '空曠', 2: '正常', 1: '擁擠' };

  function distance(a, b) {
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function walkMin(meters) { return Math.max(1, Math.round(meters / 75)); }

  function levelOf(avg) { return avg >= 2.5 ? 3 : avg >= 1.75 ? 2 : 1; }

  /** 彙總一個地點的有效回報；越新的回報權重越高。沒有有效回報時回傳 null。 */
  function summarize(reports, now) {
    var w = 0, cs = 0, rs = 0, sitYes = 0, sitN = 0, count = 0, latest = 0;
    reports.forEach(function (r) {
      var age = now - r.t;
      if (age < 0 || age > TTL) return;
      var wt = 1 - 0.5 * (age / TTL);
      w += wt; cs += r.cold * wt; rs += r.crowd * wt; count++;
      if (r.t > latest) latest = r.t;
      if (r.sit === true || r.sit === false) { sitN++; if (r.sit) sitYes++; }
    });
    if (!count) return null;
    return {
      count: count, latest: latest,
      coldAvg: cs / w, cold: levelOf(cs / w),
      crowdAvg: rs / w, crowd: levelOf(rs / w),
      sit: sitN ? sitYes / sitN >= 0.5 : null, sitCount: sitN
    };
  }

  /** mode: 'near' 最近、'cold' 最冷、'enter' 最可進去。有回報的排前面，無回報的依距離排後面。 */
  function sortPlaces(places, mode, sums) {
    var arr = places.slice();
    arr.sort(function (a, b) {
      if (mode === 'near') return a.dist - b.dist;
      var sa = sums.get(a.id), sb = sums.get(b.id);
      if (!sa && !sb) return a.dist - b.dist;
      if (!sa) return 1;
      if (!sb) return -1;
      var key = mode === 'cold' ? 'coldAvg' : 'crowdAvg';
      var d = sb[key] - sa[key];
      return Math.abs(d) > 1e-6 ? d : a.dist - b.dist;
    });
    return arr;
  }

  function ageText(ms) {
    var m = Math.floor(ms / 60000);
    if (m < 1) return '剛剛';
    if (m < 60) return m + ' 分鐘前';
    return Math.floor(m / 60) + ' 小時前';
  }

  function distText(meters) {
    return meters < 1000 ? Math.round(meters / 10) * 10 + ' 公尺' : (meters / 1000).toFixed(1) + ' 公里';
  }

  /** 把 Overpass 回傳的元素轉成地點。名稱、營業時間只當純文字使用。 */
  function parsePlaces(json, origin) {
    var TYPE = { cafe: '咖啡廳', convenience: '便利商店' };
    var out = [], seen = {};
    (json.elements || []).forEach(function (e) {
      var t = e.tags || {};
      var kind = t.amenity === 'cafe' ? 'cafe' : t.shop === 'convenience' ? 'convenience' : null;
      var lat = e.lat != null ? e.lat : e.center && e.center.lat;
      var lon = e.lon != null ? e.lon : e.center && e.center.lon;
      if (!kind || lat == null || lon == null) return;
      var id = e.type + '/' + e.id;
      if (seen[id]) return;
      seen[id] = true;
      var p = {
        id: id, kind: kind, typeLabel: TYPE[kind], lat: lat, lon: lon,
        name: t['name:zh-Hant'] || t.name || t['name:zh'] || t.brand || TYPE[kind],
        hours: t.opening_hours || ''
      };
      p.dist = distance(origin, p);
      out.push(p);
    });
    out.sort(function (a, b) { return a.dist - b.dist; });
    return out;
  }

  var api = {
    TTL: TTL, COLD_LABEL: COLD_LABEL, CROWD_LABEL: CROWD_LABEL,
    distance: distance, walkMin: walkMin, levelOf: levelOf, summarize: summarize,
    sortPlaces: sortPlaces, ageText: ageText, distText: distText, parsePlaces: parsePlaces
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CAL = api;
})(typeof window !== 'undefined' ? window : globalThis);
