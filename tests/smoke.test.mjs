// ⚓ Asterwake-Ehentai — smoke tests
// Locks the pure logic: hide-mask math, search-page parsing, gid-cursor selection.
// No network, no DB writes to the real archive (uses :memory:).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAT_BITS, hideMask, parseSearchPage, buildSearchUrl, CATS_DOUJIN_MANGA } from '../ehentai-collector.mjs';

test('CAT_BITS sums to the full 1023 mask', () => {
  const total = Object.values(CAT_BITS).reduce((a, b) => a + b, 0);
  assert.equal(total, 1023);
});

test('hideMask excludes only named categories', () => {
  // exclude Doujinshi(2)+Manga(4)=6 → 1023-6=1017 (the classic doujin/manga lane)
  assert.equal(hideMask(['Doujinshi', 'Manga']), 1017);
});

test('hideMask with no exclusions = full mask', () => {
  assert.equal(hideMask([]), 1023);
});

test('CATS_DOUJIN_MANGA constant is 1017', () => {
  assert.equal(CATS_DOUJIN_MANGA, 1017);
});

test('parseSearchPage extracts unique gid:token stubs', () => {
  const html = `
    <a href="/g/4118586/d19d88485a/">G1</a>
    <a href="/g/4118586/d19d88485a/">G1 dup</a>
    <a href="/g/4000001/aaaa1111bbbb/">G2</a>
    <a href="/s/pagekey/4118586-3/">page link, not gallery</a>
  `;
  const stubs = parseSearchPage(html);
  assert.equal(stubs.length, 2); // dedup drops the G1 repeat
  assert.ok(stubs.find(s => s.gid === 4118586 && s.token === 'd19d88485a'));
  assert.ok(stubs.find(s => s.gid === 4000001 && s.token === 'aaaa1111bbbb'));
});

test('parseSearchPage picks oldest (min) gid as the cursor', () => {
  const html = `<a href="/g/500/a/">a</a> <a href="/g/300/b/">b</a> <a href="/g/900/c/">c</a>`;
  const stubs = parseSearchPage(html);
  const minGid = Math.min(...stubs.map(s => s.gid));
  assert.equal(minGid, 300); // cursor = last/oldest on a newest-first page
});

test('buildSearchUrl sets query, cats mask, and next cursor', () => {
  const u = buildSearchUrl({ q: 'p:genshin_impact$', cats: 1017, next: 4000001 });
  assert.ok(u.startsWith('https://e-hentai.org/?'));
  assert.ok(u.includes('f_search=p%3Agenshin_impact%24'));
  assert.ok(u.includes('f_cats=1017'));
  assert.ok(u.includes('next=4000001'));
  assert.ok(u.includes('f_orderby=posted'));
});

test('buildSearchUrl omits next when null', () => {
  const u = buildSearchUrl({ q: 'test', cats: 0 });
  assert.ok(!u.includes('next='));
  assert.ok(!u.includes('f_cats='));
});

test('parseSearchPage on empty html returns empty array', () => {
  assert.deepEqual(parseSearchPage(''), []);
});