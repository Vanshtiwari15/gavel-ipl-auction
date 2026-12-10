// Looks up a portrait for every player on Wikipedia (freely licensed images on Wikimedia Commons)
// and writes src/photos.json: { "Player Name": "https://upload.wikimedia.org/...jpg" }.
// Re-run after adding players:  node scripts/fetch-photos.mjs
// Add or fix one by hand in src/photos.json if a photo is missing or wrong.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { PLAYERS } = require('../src/data.js');
const OUT = new URL('../src/photos.json', import.meta.url);
const existing = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
const UA = 'GavelAuctionGame/1.0 (photo lookup script)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Wikipedia article titles that differ from the names used in the game
const TITLE_OVERRIDES = {
  'T Natarajan': 'T. Natarajan',
  'KS Bharat': 'K. S. Bharat',
};

// One request looks up to 50 titles (follows redirects), so this needs only a handful of calls.
async function batch(titles) {
  const url =
    'https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&redirects=1' +
    '&prop=pageimages|description&piprop=thumbnail&pithumbsize=400&titles=' +
    encodeURIComponent(titles.join('|'));
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (res.status === 429 || res.status >= 500) {
      await sleep(3000 * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const q = (await res.json()).query || {};
    const follow = new Map();
    for (const n of q.normalized || []) follow.set(n.from, n.to);
    for (const r of q.redirects || []) follow.set(r.from, r.to);
    const pages = new Map((q.pages || []).map((p) => [p.title, p]));
    const out = new Map();
    for (const t of titles) {
      let cur = t;
      for (let i = 0; i < 3 && follow.has(cur); i++) cur = follow.get(cur);
      out.set(t, pages.get(cur));
    }
    return out;
  }
  throw new Error('rate limited');
}

const isCricketer = (p) => p && !p.missing && /cricket/i.test(p.description || '');

const todo = PLAYERS.filter((p) => !existing[p.name]).map((p) => p.name);
const result = { ...existing };
let found = 0;

// Pass 1: "Name (cricketer)" articles; pass 2: plain "Name" for the rest.
for (const suffix of [' (cricketer)', '']) {
  const left = todo.filter((n) => !result[n]);
  for (let i = 0; i < left.length; i += 50) {
    const chunk = left.slice(i, i + 50);
    const titles = chunk.map((n) => (TITLE_OVERRIDES[n] || n) + suffix);
    const pages = await batch(titles);
    chunk.forEach((name, j) => {
      const p = pages.get(titles[j]);
      if (isCricketer(p) && p.thumbnail?.source) {
        result[name] = p.thumbnail.source;
        found++;
      }
    });
    await sleep(1000);
  }
}

// Pass 3: Wikidata's "image" property (Commons file) for players whose Wikipedia article has no lead photo.
async function wikidataImages(titles) {
  const url =
    'https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&sites=enwiki&props=claims|descriptions|sitelinks&languages=en&titles=' +
    encodeURIComponent(titles.join('|'));
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (res.status === 429 || res.status >= 500) {
      await sleep(3000 * (attempt + 1));
      continue;
    }
    const data = await res.json();
    const byTitle = new Map();
    for (const e of Object.values(data.entities || {})) {
      const title = e.sitelinks?.enwiki?.title;
      const file = e.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
      const desc = e.descriptions?.en?.value || '';
      if (title && file && /cricket/i.test(desc)) {
        byTitle.set(title, `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.replace(/ /g, '_'))}?width=400`);
      }
    }
    return byTitle;
  }
  return new Map();
}
for (const suffix of [' (cricketer)', '']) {
  const left = PLAYERS.map((p) => p.name).filter((n) => !result[n]);
  for (let i = 0; i < left.length; i += 50) {
    const chunk = left.slice(i, i + 50);
    const titles = chunk.map((n) => (TITLE_OVERRIDES[n] || n) + suffix);
    const imgs = await wikidataImages(titles);
    chunk.forEach((name, j) => {
      const url = imgs.get(titles[j]);
      if (url) {
        result[name] = url;
        found++;
      }
    });
    await sleep(1000);
  }
}

const missing = PLAYERS.map((p) => p.name).filter((n) => !result[n]);
const sorted = Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(OUT, JSON.stringify(sorted, null, 2) + '\n');
console.log(`Photos: ${Object.keys(sorted).length}/${PLAYERS.length} (${found} new)`);
if (missing.length) console.log('No photo found for:', missing.sort().join(', '));
