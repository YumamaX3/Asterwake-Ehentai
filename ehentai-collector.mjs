#!/usr/bin/env node
// ⚓ Asterwake-Ehentai — gallery harvester for e-hentai.org
// Doctrine source: /opt/data/knowledge/20-arsenal/site-intel/e-hentai.org.md
// Two lanes, both verified live 2026-08-14:
//   1. gdata API  (api.e-hentai.org/api.php) — metadata, covers, torrents, update-chain (≤25/batch)
//   2. HTML search (?f_search=...) — discovery via gid-cursor pagination, f_cats hide-mask
// Zero auth. Proxy-ladder aware (e-hentai needs the fleet proxy; direct is censored).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'ehentai.db');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ─── Proxy ladder ───────────────────────────────────────────────────────────
// e-hentai is censored from LO's region — every fetch rides the fleet.
const PROXY_LADDER = [
  'http://192.168.18.190:1080',   // GOST front door
  'socks5h://192.168.18.190:1081', // USQUE (live 2026-10-30)
  'socks5h://192.168.18.190:11080', // WARP-direct
];
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let activeProxy = null;
function fetchViaCurl(url, { method = 'GET', body = null, headers = {}, timeout = 30 } = {}) {
  const args = ['-sS', '-m', String(timeout), '-w', '\n__HTTP__%{http_code}'];
  const proxy = activeProxy || PROXY_LADDER[0];
  args.push('-x', proxy);
  args.push('-A', BROWSER_UA);
  args.push('-H', 'Referer: https://e-hentai.org/');
  if (body) args.push('-H', 'Content-Type: application/json');
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  if (method === 'POST') args.push('-X', 'POST');
  if (body) args.push('--data', body);
  args.push(url);
  try {
    const out = execFileSync('curl', args, { maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' });
    const idx = out.lastIndexOf('\n__HTTP__');
    const httpCode = idx >= 0 ? parseInt(out.slice(idx + 9), 10) : 0;
    const text = idx >= 0 ? out.slice(0, idx) : out;
    return { text, httpCode };
  } catch (e) {
    return { text: '', httpCode: 0, error: e.message };
  }
}

// Proxy-ladder failover: try each rung until one returns non-zero.
function fetchWithFailover(url, opts) {
  for (const proxy of PROXY_LADDER) {
    activeProxy = proxy;
    const r = fetchViaCurl(url, opts);
    if (r.httpCode && r.httpCode !== 0) return r;
    // 0 = curl-level failure (proxy down) — try next rung
  }
  activeProxy = PROXY_LADDER[0];
  return fetchViaCurl(url, opts);
}

// ─── Category bits (f_cats is a HIDE-mask) ──────────────────────────────────
// Misc=1 Doujinshi=2 Manga=4 ArtistCG=8 GameCG=16 ImageSet=32 Cosplay=64 AsianPorn=128 NonH=256 Western=512. Full=1023.
export const CAT_BITS = { Misc:1, Doujinshi:2, Manga:4, ArtistCG:8, GameCG:16, ImageSet:32, Cosplay:64, AsianPorn:128, NonH:256, Western:512 };
export function hideMask(excludeCategories) {
  let mask = 1023;
  for (const c of excludeCategories) mask &= ~(CAT_BITS[c] ?? 0);
  return mask;
}
// 1017 = 1023 & ~6 → ONLY Doujinshi+Manga (the classic doujin/manga lane)
export const CATS_DOUJIN_MANGA = 1017;

// ─── Database ───────────────────────────────────────────────────────────────
export function openDb(dbPath = DB_PATH) {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 30000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS galleries (
      gid INTEGER PRIMARY KEY,
      token TEXT NOT NULL,
      title TEXT, title_jpn TEXT,
      category TEXT,
      thumb_url TEXT,
      uploader TEXT,
      posted INTEGER,            -- unix UTC
      filecount INTEGER,
      filesize INTEGER,
      rating REAL,
      expunged INTEGER DEFAULT 0,
      torrentcount INTEGER DEFAULT 0,
      tags_json TEXT,            -- ["ns:tag", ...] (namespace:1)
      parent_gid INTEGER,
      current_gid INTEGER,       -- update chain: follow to newest
      first_gid INTEGER,
      raw_json TEXT,             -- full gmetadata entry
      first_seen TEXT DEFAULT (datetime('now')),
      last_seen TEXT DEFAULT (datetime('now')),
      source TEXT                -- 'search' | 'gdata' | 'gtoken'
    );
    CREATE TABLE IF NOT EXISTS torrents (
      gid INTEGER,
      hash TEXT,
      name TEXT,
      tsize INTEGER,
      fsize INTEGER,
      added TEXT,
      PRIMARY KEY (gid, hash)
    );
    CREATE TABLE IF NOT EXISTS search_state (
      query TEXT PRIMARY KEY,
      last_gid INTEGER,          -- gid cursor for resume
      pages_done INTEGER DEFAULT 0,
      complete INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_galleries_posted ON galleries(posted);
    CREATE INDEX IF NOT EXISTS idx_galleries_category ON galleries(category);
    CREATE INDEX IF NOT EXISTS idx_galleries_uploader ON galleries(uploader);
    CREATE INDEX IF NOT EXISTS idx_galleries_current ON galleries(current_gid);
  `);
  // FTS5 over title+tags
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS search_idx USING fts5(title, tags, gid UNINDEXED);`);
  return db;
}

function upsertGallery(db, g, source) {
  const stmt = db.prepare(`
    INSERT INTO galleries (gid, token, title, title_jpn, category, thumb_url, uploader,
      posted, filecount, filesize, rating, expunged, torrentcount, tags_json,
      parent_gid, current_gid, first_gid, raw_json, source, last_seen)
    VALUES (@gid, @token, @title, @title_jpn, @category, @thumb_url, @uploader,
      @posted, @filecount, @filesize, @rating, @expunged, @torrentcount, @tags_json,
      @parent_gid, @current_gid, @first_gid, @raw_json, @source, datetime('now'))
    ON CONFLICT(gid) DO UPDATE SET
      token=excluded.token, title=excluded.title, title_jpn=excluded.title_jpn,
      category=excluded.category, thumb_url=excluded.thumb_url, uploader=excluded.uploader,
      posted=excluded.posted, filecount=excluded.filecount, filesize=excluded.filesize,
      rating=excluded.rating, expunged=excluded.expunged, torrentcount=excluded.torrentcount,
      tags_json=excluded.tags_json, parent_gid=excluded.parent_gid,
      current_gid=excluded.current_gid, first_gid=excluded.first_gid,
      raw_json=excluded.raw_json, last_seen=datetime('now')
  `);
  stmt.run({
    gid: g.gid, token: g.token, title: g.title || null, title_jpn: g.title_jpn || null,
    category: g.category || null, thumb_url: g.thumb || null, uploader: g.uploader || null,
    posted: g.posted ? parseInt(g.posted, 10) : null,
    filecount: g.filecount ? parseInt(g.filecount, 10) : null,
    filesize: g.filesize ? parseInt(g.filesize, 10) : null,
    rating: g.rating ?? null, expunged: g.expunged ? 1 : 0,
    torrentcount: g.torrentcount ?? 0,
    tags_json: JSON.stringify(g.tags || []),
    parent_gid: g.parent_gid ?? null, current_gid: g.current_gid ?? null, first_gid: g.first_gid ?? null,
    raw_json: JSON.stringify(g), source,
  });
  // sync FTS
  const tagsText = (g.tags || []).join(' ');
  db.prepare(`DELETE FROM search_idx WHERE gid=?`).run(g.gid);
  db.prepare(`INSERT INTO search_idx (title, tags, gid) VALUES (?,?,?)`).run(g.title || '', tagsText, g.gid);
}

function upsertTorrents(db, gid, torrents) {
  if (!Array.isArray(torrents)) return;
  const stmt = db.prepare(`INSERT OR IGNORE INTO torrents (gid, hash, name, tsize, fsize, added) VALUES (?,?,?,?,?,?)`);
  for (const t of torrents) stmt.run(gid, t.hash || null, t.name || null, t.tsize ?? null, t.fsize ?? null, t.added || null);
}

// ─── Lane 1: gdata API ──────────────────────────────────────────────────────
// POST https://api.e-hentai.org/api.php  {"method":"gdata","gidlist":[[gid,token],...],"namespace":1}
// ≤25 per request. Returns .gmetadata[]. Invalid token → entry has .error.
export const GDATA_BATCH = 25;
export function gdata(db, gidTokenPairs, { apiBase = 'https://api.e-hentai.org/api.php' } = {}) {
  const results = [];
  for (let i = 0; i < gidTokenPairs.length; i += GDATA_BATCH) {
    const batch = gidTokenPairs.slice(i, i + GDATA_BATCH);
    const body = JSON.stringify({ method: 'gdata', gidlist: batch, namespace: 1 });
    const r = fetchWithFailover(apiBase, { method: 'POST', body });
    if (r.httpCode !== 200) { console.error(`  gdata HTTP ${r.httpCode} on batch ${i / GDATA_BATCH + 1}`); continue; }
    let json;
    try { json = JSON.parse(r.text); } catch { console.error('  gdata bad JSON'); continue; }
    for (const g of json.gmetadata || []) {
      if (g.error) { results.push({ gid: g.gid, error: g.error }); continue; }
      upsertGallery(db, g, 'gdata');
      upsertTorrents(db, g.gid, g.torrents);
      results.push({ gid: g.gid, ok: true });
    }
    // rate limit: ~4-5 rapid OK, then pause (sync — this fn is synchronous)
    if (i + GDATA_BATCH < gidTokenPairs.length) sleepSync(1200);
  }
  return results;
}

// gtoken — resolve gallery token from a page link /s/<pagekey>/<gid>-<pagenum>
export function gtoken(db, pageList) {
  const body = JSON.stringify({ method: 'gtoken', pagelist: pageList });
  const r = fetchWithFailover('https://api.e-hentai.org/api.php', { method: 'POST', body });
  if (r.httpCode !== 200) return [];
  let json; try { json = JSON.parse(r.text); } catch { return []; }
  return json.tokenlist || [];
}

// ─── Lane 2: HTML search ────────────────────────────────────────────────────
// URL: ?f_search=<q>&f_orderby=posted&f_apply=Apply+Filter&f_cats=<mask>&next=<gid>
// 25/page, gid-cursor pagination. Split blocks on <div class="cn ct".
export function buildSearchUrl({ q = '', orderby = 'posted', cats = 0, next = null }) {
  const p = new URLSearchParams();
  if (q) p.set('f_search', q);
  p.set('f_orderby', orderby);
  p.set('f_apply', 'Apply Filter');
  if (cats) p.set('f_cats', String(cats));
  if (next) p.set('next', String(next));
  return `https://e-hentai.org/?${p.toString()}`;
}

// Extract gallery stubs (gid + token) from search HTML. Full metadata comes from gdata.
export function parseSearchPage(html) {
  const stubs = [];
  // blocks open with <div class="cn ct...  anchor /g/GID/TOKEN/
  const re = /\/g\/(\d+)\/([0-9a-f]+)\//g;
  const seen = new Set();
  let m;
  while ((m = re.exec(html)) !== null) {
    const gid = parseInt(m[1], 10), token = m[2];
    const key = `${gid}:${token}`;
    if (!seen.has(key)) { seen.add(key); stubs.push({ gid, token }); }
  }
  // next cursor: last gid in results (results are newest-first → last = oldest = next cursor)
  return stubs;
}

export function searchOnce(db, { q = '', cats = 0, next = null, orderby = 'posted' } = {}) {
  const url = buildSearchUrl({ q, cats, next, orderby });
  const r = fetchWithFailover(url);
  if (r.httpCode !== 200) { console.error(`  search HTTP ${r.httpCode}`); return { stubs: [], nextGid: null }; }
  const stubs = parseSearchPage(r.text);
  // gid cursor = last (oldest) gid on the page
  const nextGid = stubs.length ? Math.min(...stubs.map(s => s.gid)) : null;
  // fetch full metadata via gdata for this page's stubs
  if (stubs.length) {
    const res = gdata(db, stubs.map(s => [s.gid, s.token]));
    for (const g of stubs) {
      // tag the source
      db.prepare(`UPDATE galleries SET source='search' WHERE gid=?`).run(g.gid);
    }
  }
  return { stubs, nextGid };
}

// Deep search: walk gid-cursor pages until N pages or dry.
export async function deepSearch(db, { q = '', cats = 0, pages = 10, orderby = 'posted', startFrom = null } = {}) {
  let cursor = startFrom;
  let total = 0;
  for (let p = 0; p < pages; p++) {
    const { stubs, nextGid } = searchOnce(db, { q, cats, next: cursor, orderby });
    if (!stubs.length) { console.log(`  page ${p + 1}: dry (0 stubs) — stopping`); break; }
    total += stubs.length;
    console.log(`  page ${p + 1}: ${stubs.length} galleries (cursor=${nextGid})`);
    // record state
    db.prepare(`INSERT INTO search_state (query, last_gid, pages_done) VALUES (?,?,?)
      ON CONFLICT(query) DO UPDATE SET last_gid=excluded.last_gid, pages_done=search_state.pages_done+1, updated_at=datetime('now')`)
      .run(q || `cats:${cats}`, nextGid, 1);
    if (!nextGid || nextGid === cursor) break; // no progress
    cursor = nextGid;
    await sleep(3000); // 1 search / 3s hard limit (hard cap per EHWiki)
  }
  return { total, lastCursor: cursor };
}

// ─── Stats ──────────────────────────────────────────────────────────────────
export function stats(db) {
  const g = db.prepare(`SELECT COUNT(*) n FROM galleries`).get().n;
  const cats = db.prepare(`SELECT category, COUNT(*) n FROM galleries GROUP BY category ORDER BY n DESC`).all();
  const t = db.prepare(`SELECT COUNT(*) n FROM torrents`).get().n;
  const pages = db.prepare(`SELECT COUNT(*) n, SUM(pages_done) p FROM search_state`).get();
  return { galleries: g, torrents: t, searches: pages.n, pagesWalked: pages.p || 0, byCategory: cats };
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// ─── CLI ────────────────────────────────────────────────────────────────────
export async function main(argv) {
  const db = openDb();
  const args = argv.slice(2);
  const get = (flag, dflt) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : dflt; };
  const has = (flag) => args.includes(flag);

  if (has('--stats')) {
    const s = stats(db);
    console.log('⚓ Asterwake-Ehentai — archive stats');
    console.log(`  galleries: ${s.galleries}  |  torrents: ${s.torrents}`);
    console.log(`  searches tracked: ${s.searches}  |  pages walked: ${s.pagesWalked}`);
    console.log('  by category:');
    for (const c of s.byCategory) console.log(`    ${String(c.n).padStart(6)}  ${c.category || '(none)'}`);
    db.close(); return 0;
  }

  if (has('--gdata')) {
    // --gdata gid:token gid:token ...  (batch fetch metadata)
    const pairs = get('--gdata', '').split(/\s+/).filter(Boolean).map(s => s.split(':'));
    if (!pairs.length) { console.error('usage: --gdata gid:token [gid:token ...]'); db.close(); return 1; }
    const res = gdata(db, pairs);
    const ok = res.filter(r => r.ok).length;
    console.log(`gdata: ${ok}/${res.length} galleries fetched`);
    db.close(); return 0;
  }

  if (has('--search')) {
    const q = get('--search', '');
    const cats = parseInt(get('--cats', String(CATS_DOUJIN_MANGA)), 10);
    const pages = parseInt(get('--pages', '10'), 10);
    console.log(`⚓ deep search "${q}" cats=${cats} pages=${pages}`);
    const r = await deepSearch(db, { q, cats, pages });
    console.log(`  total galleries: ${r.total}, last cursor: ${r.lastCursor}`);
    db.close(); return 0;
  }

  if (has('--franchises')) {
    // sweep the verified franchise tags
    const tags = ['p:genshin_impact$', 'p:wuthering_waves$', 'p:blue_archive$', 'p:honkai_star_rail$', 'p:zenless_zone_zero$'];
    const pages = parseInt(get('--pages', '5'), 10);
    for (const t of tags) {
      console.log(`\n⚓ franchise ${t}`);
      await deepSearch(db, { q: t, cats: CATS_DOUJIN_MANGA, pages });
    }
    db.close(); return 0;
  }

  if (has('--dump')) {
    // export recent galleries as JSON
    const limit = parseInt(get('--dump', '100'), 10);
    const rows = db.prepare(`SELECT gid, token, title, category, uploader, posted, filecount, thumb_url, tags_json
      FROM galleries ORDER BY posted DESC LIMIT ?`).all(limit);
    for (const row of rows) row.tags = JSON.parse(row.tags_json || '[]');
    console.log(JSON.stringify(rows, null, 2));
    db.close(); return 0;
  }

  console.log(`⚓ Asterwake-Ehentai — e-hentai.org gallery harvester
usage:
  node ehentai-collector.mjs --search "p:genshin_impact$" [--pages 10] [--cats 1017]
  node ehentai-collector.mjs --franchises [--pages 5]      # sweep 5 verified parody tags
  node ehentai-collector.mjs --gdata gid:token [gid:token]  # batch metadata fetch (≤25)
  node ehentai-collector.mjs --stats
  node ehentai-collector.mjs --dump [N]                     # newest N galleries as JSON
notes:
  f_cats is a HIDE-mask. 1017 = only Doujinshi+Manga. Search: 1/3s, ≤5 include terms.
  All fetches ride the fleet proxy ladder (direct is censored).`);
  db.close(); return 0;
}

// ESM entry
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) main(process.argv).catch(e => { console.error(e); process.exit(1); });