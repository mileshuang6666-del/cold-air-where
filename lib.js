/* 冷氣在哪裡：純邏輯（距離、回報彙總、排序、文字）。瀏覽器與 Node 共用，方便單獨測試。 */
(function (root) {
  'use strict';

  var TTL = 90 * 60 * 1000; // 回報作為「即時資訊」的有效時間：90 分鐘
  var COLD_LABEL = { 3: '很冷', 2: '剛好', 1: '偏熱' };
  var SEAT_LABEL = { 3: '有位子', 2: '位子不多', 1: '客滿' };

  function distance(a, b) {
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function walkMin(meters) { return Math.max(1, Math.round(meters / 75)); }

  function levelOf(avg) { return avg >= 2.5 ? 3 : avg >= 1.75 ? 2 : 1; }

  var FULL_HOLD = 30 * 60 * 1000; // 最新一則空位回報是「客滿」時，30 分鐘內以客滿為準，不被較早的「有位子」平均掉

  /** 彙總一個地點的有效回報；越新的回報權重越高。冷度與空位分開計算（「進不去」只回報空位）。沒有有效回報時回傳 null。 */
  function summarize(reports, now) {
    var cw = 0, cs = 0, sw = 0, ss = 0, count = 0, latest = 0, seatT = -1, seatLast = null;
    reports.forEach(function (r) {
      var age = now - r.t;
      if (age < 0 || age > TTL) return;
      var wt = 1 - 0.5 * (age / TTL);
      var seat = r.seat != null ? r.seat : r.crowd;
      if (r.cold != null) { cw += wt; cs += r.cold * wt; }
      if (seat != null) { sw += wt; ss += seat * wt; if (r.t >= seatT) { seatT = r.t; seatLast = seat; } }
      count++;
      if (r.t > latest) latest = r.t;
    });
    if (!count) return null;
    if (seatLast === 1 && now - seatT <= FULL_HOLD) {
      return { count: count, latest: latest, coldAvg: cw ? cs / cw : null, cold: cw ? levelOf(cs / cw) : null, seatAvg: 1, seat: 1 };
    }
    return {
      count: count, latest: latest,
      coldAvg: cw ? cs / cw : null, cold: cw ? levelOf(cs / cw) : null,
      seatAvg: sw ? ss / sw : null, seat: sw ? levelOf(ss / sw) : null
    };
  }

  /* ---------- 營業時間（OpenStreetMap opening_hours 常見寫法） ---------- */
  var DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  function dayList(spec) {
    var out = [];
    spec.split(',').forEach(function (part) {
      var m = part.trim().match(/^(Mo|Tu|We|Th|Fr|Sa|Su)(?:-(Mo|Tu|We|Th|Fr|Sa|Su))?$/);
      if (!m) { out = null; return; }
      if (out === null) return;
      var a = DAYS.indexOf(m[1]), b = m[2] ? DAYS.indexOf(m[2]) : a;
      for (var i = a; ; i = (i + 1) % 7) { out.push(i); if (i === b) break; }
    });
    return out;
  }
  function mins(t) { var m = t.match(/^(\d{1,2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : null; }

  /** 回傳 true（營業中）、false（未營業）或 null（無資料或看不懂的寫法，一律當「營業時間未知」）。 */
  function openState(hours, date) {
    if (!hours) return null;
    var h = hours.trim();
    if (h === '24/7') return true;
    var day = date.getDay(), prev = (day + 6) % 7, now = date.getHours() * 60 + date.getMinutes();
    var result = null, understood = false;
    var rules = h.split(';');
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i].trim();
      if (!r) continue;
      if (/^PH\b/.test(r)) continue;
      var m = r.match(/^((?:Mo|Tu|We|Th|Fr|Sa|Su)[A-Za-z,\- ]*?)\s+(.+)$/);
      var days = [0, 1, 2, 3, 4, 5, 6], times = r;
      if (m) { days = dayList(m[1].replace(/\s/g, '')); times = m[2].trim(); }
      if (!days) return null;
      if (/^(off|closed)$/i.test(times)) {
        understood = true;
        if (days.indexOf(day) >= 0) result = false;
        continue;
      }
      var ranges = times.split(',');
      var openNow = false;
      for (var j = 0; j < ranges.length; j++) {
        var t = ranges[j].trim().split('-');
        if (t.length !== 2) return null;
        var a = mins(t[0]), b = mins(t[1].replace('+', ''));
        if (a == null || b == null) return null;
        if (b <= a) {
          if ((days.indexOf(day) >= 0 && now >= a) || (days.indexOf(prev) >= 0 && now < b)) openNow = true;
        } else if (days.indexOf(day) >= 0 && now >= a && now < b) openNow = true;
      }
      understood = true;
      if (days.indexOf(day) >= 0 || (days.indexOf(prev) >= 0 && openNow)) result = openNow; // 後面的規則覆蓋前面的
    }
    if (!understood) return null;
    return result === null ? false : result;
  }

  /** 綜合排序的分數（越小越前面）：以距離為主，有近期回報時「很冷、有位子」往前，「偏熱、客滿」往後。 */
  function bestScore(p, s) {
    var v = p.dist;
    if (s) {
      if (s.cold === 3) v -= 300; else if (s.cold === 1) v += 300;
      if (s.seat === 3) v -= 200; else if (s.seat === 1) v += 1500; // 客滿＝進不去，排到最後
      // 剛有人回報、而且不是偏熱或客滿：代表「有人進去過、現在開著」，比沒有任何資訊的地點可靠
      if (s.cold !== 1 && s.seat !== 1) v -= 150;
    } else if (p.open == null) v += 150; // 沒回報、營業時間又未知，稍微往後
    return v;
  }

  /** mode: 'best' 綜合、'near' 最近、'cold' 最冷、'enter' 最可進去。有該項回報的排前面，其餘依距離。 */
  function sortPlaces(places, mode, sums) {
    var arr = places.slice();
    arr.sort(function (a, b) {
      if (mode === 'near') return a.dist - b.dist;
      var sa = sums.get(a.id), sb = sums.get(b.id);
      if (mode === 'best') return bestScore(a, sa) - bestScore(b, sb);
      var key = mode === 'cold' ? 'coldAvg' : 'seatAvg';
      var va = sa ? sa[key] : null, vb = sb ? sb[key] : null;
      if (va == null && vb == null) return a.dist - b.dist;
      if (va == null) return 1;
      if (vb == null) return -1;
      var d = vb - va;
      return Math.abs(d) > 1e-6 ? d : a.dist - b.dist;
    });
    return arr;
  }

  /** 「進不去」時推薦的下一家：綜合排序第一名，排除剛剛那家與已回報客滿的地點。 */
  /** excludeId 可以是一個 id，或一串已經看過、不要再推薦的 id。 */
  function nextBest(places, excludeId, sums) {
    var skip = Array.isArray(excludeId) ? excludeId : [excludeId];
    var list = sortPlaces(places.filter(function (p) {
      var s = sums.get(p.id);
      return skip.indexOf(p.id) < 0 && !(s && s.seat === 1);
    }), 'best', sums);
    return list[0] || null;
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

  /** 外帶飲料店：地圖資料常把它們標成咖啡廳，但多半沒有座位，不適合「找冷氣坐一下」。用店名排除。 */
  var TAKEAWAY = /50嵐|五十嵐|coco(?![a-z])|都可|清心福全|可不可|迷客夏|milk ?sho|大苑子|茶湯會|麻古|macu|comebuy|comebuy|珍煮丹|鶴茶樓|一沐日|萬波|wanpo|得正|烏弄|五桐號|先喝道|老賴茶棧|茶的魔手|橘子工坊|水巷茶弄|天仁茗茶|貢茶|gong ?cha|日出茶太|chatime|龜記|春陽茶事|再睡5分鐘|再睡五分鐘|圓石|truedan|kebuke|comebuy|康青龍|鮮茶道|presotea|清原|茶聚|十杯|樺達|幸福堂|老虎堂|tiger sugar|手搖|茶飲|飲料店|冷飲|紅茶冰|青蛙撞奶|大茗|上宇林|八曜和茶|有飲/i;
  function isTakeaway(name) { return TAKEAWAY.test(name || ''); }

  /** 分店或路名，用來分辨同名的店：先用 branch，沒有就用路名＋門牌。 */
  function branchLabel(t) {
    var b = t['branch:zh'] || t.branch || '';
    if (b) return /[店門市]$/.test(b) ? b : b + '店';
    var s = t['addr:street'] || '';
    return s ? s + (t['addr:housenumber'] ? ' ' + String(t['addr:housenumber']).replace(/號$/, '') + ' 號' : '') : '';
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
      if (kind === 'cafe' && (isTakeaway(t.name) || isTakeaway(t.brand) || isTakeaway(t['name:zh']) || isTakeaway(t['name:en']))) return;
      var p = {
        id: id, kind: kind, typeLabel: TYPE[kind], lat: lat, lon: lon,
        name: t['name:zh-Hant'] || t.name || t['name:zh'] || t.brand || TYPE[kind],
        hours: t.opening_hours || '',
        branch: branchLabel(t)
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


  /** 兩個店名是否像同一家（Cool Map 與 OpenStreetMap 的寫法常不同）。 */
  var BRANDS = [/7-?eleven|7-11|統一超商|小七/i, /全家|familymart/i, /萊爾富|hi-?life/i, /ok ?(mart|超商)|^ok/i, /星巴克|starbucks/i, /路易莎|louisa/i, /cama/i, /85度c|85°c/i];
  function sameBrand(a, b) {
    a = String(a || '').toLowerCase().replace(/\s/g, ''); b = String(b || '').toLowerCase().replace(/\s/g, '');
    if (!a || !b) return false;
    if (a.indexOf(b) >= 0 || b.indexOf(a) >= 0) return true;
    for (var i = 0; i < BRANDS.length; i++) if (BRANDS[i].test(a) && BRANDS[i].test(b)) return true;
    return false;
  }

  var api = {
    TTL: TTL, COLD_LABEL: COLD_LABEL, SEAT_LABEL: SEAT_LABEL, openState: openState, nextBest: nextBest, isTakeaway: isTakeaway, sameBrand: sameBrand,
    distance: distance, walkMin: walkMin, levelOf: levelOf, summarize: summarize,
    sortPlaces: sortPlaces, ageText: ageText, distText: distText, parsePlaces: parsePlaces,
    TILE_STEP: TILE_STEP, tileKey: tileKey, tilesFor: tilesFor, packElement: packElement, unpackRow: unpackRow
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CAL = api;
})(typeof window !== 'undefined' ? window : globalThis);
