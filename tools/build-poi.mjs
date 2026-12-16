// 從 OpenStreetMap（Overpass）抓台灣的咖啡廳與便利商店，切成 0.05° 的小檔放在 data/poi/。
// 網頁直接讀這些檔，不用在使用者端等 Overpass。由 .github/workflows/poi.yml 每週執行。
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const CAL = require('../lib.js');

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];
const QUERY = '[out:json][timeout:900];area["ISO3166-1"="TW"][admin_level=2]->.tw;' +
  '(nwr["amenity"="cafe"](area.tw);nwr["shop"="convenience"](area.tw););out center tags;';
const MIN_ELEMENTS = 5000; // 少於這個數量視為抓取不完整，不覆蓋舊資料

async function fetchAll() {
  let last;
  for (let round = 0; round < 3; round++) {
    for (const url of ENDPOINTS) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 15 * 60 * 1000);
        const res = await fetch(url, {
          method: 'POST', signal: ctrl.signal,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'cold-air-where/1.0 (github.com/mileshuang6666-del/cold-air-where)' },
          body: 'data=' + encodeURIComponent(QUERY)
        });
        clearTimeout(timer);
        if (!res.ok) throw new Error(url + ' HTTP ' + res.status);
        const json = await res.json();
        const n = (json.elements || []).length;
        if (n < MIN_ELEMENTS) throw new Error(url + ' 只回傳 ' + n + ' 筆');
        console.log(url, n, '筆');
        return json;
      } catch (e) { last = e; console.warn('失敗：', e.message); }
    }
    await new Promise(r => setTimeout(r, 60000));
  }
  throw last;
}

const json = await fetchAll();
const tiles = new Map();
for (const e of json.elements) {
  const row = CAL.packElement(e);
  if (!row) continue;
  const key = CAL.tileKey(row[2], row[3]);
  if (!tiles.has(key)) tiles.set(key, []);
  tiles.get(key).push(row);
}
await rm('data/poi', { recursive: true, force: true });
await mkdir('data/poi', { recursive: true });
let total = 0;
for (const [key, rows] of tiles) {
  rows.sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
  total += rows.length;
  await writeFile('data/poi/' + key + '.json', JSON.stringify(rows));
}
const keys = [...tiles.keys()].sort();
await writeFile('data/poi/index.json', JSON.stringify({
  source: 'OpenStreetMap contributors (ODbL)', step: CAL.TILE_STEP,
  updated: new Date().toISOString().slice(0, 10), count: total, tiles: keys
}));
console.log('寫入', keys.length, '個區塊，共', total, '筆');
