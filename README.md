# 🌊 Asterwake-Ehentai

> *The wake of a star, drawn across dark water.*
> A fleet-grade gallery harvester for **e-hentai.org** — rides the official `gdata`/`gtoken` API for rich metadata and the HTML search lane for discovery, indexing everything into one searchable SQLite+FTS5 archive.

One hull in the **Asterwake** fleet:

| Hull | Target |
|---|---|
| **Asterwake-4Play** | `4play.to` — forum thread unlocker & link harvester |
| **Asterwake-Cosplaytele** | `cosplaytele.com` — gallery harvester (WP REST) |
| **Asterwake-Ehentai** | `e-hentai.org` — doujinshi/manga gallery harvester *(this repo)* |

---

## ⚓ Why e-hentai is easy mode

Unlike the gated sites in this fleet, e-hentai ships an **official anonymous JSON API** — no login, no cookies, no captcha. This collector leans on two verified lanes (doctrine: `/opt/data/knowledge/20-arsenal/site-intel/e-hentai.org.md`):

1. **`gdata` API** — `POST api.e-hentai.org/api.php` with `{"method":"gdata","gidlist":[[gid,token],...],"namespace":1}`. Returns title/title_jpn, category, direct cover URL, uploader, posted (unix), filecount/filesize, rating, tags (`ns:tag`), **official torrents**, and the **update chain** (`parent_gid`→`current_gid`→`first_gid`). ≤25 galleries per request.
2. **HTML search lane** — `?f_search=<q>&f_orderby=posted&f_cats=<mask>&next=<gid>`. 25 results/page, **gid-cursor pagination** (not `page=N`), `f_cats` is a HIDE-mask.

> ⚠️ The method is **`gdata`**, NOT `gmetadata` — `gmetadata` is the *response* key. Posting `gmetadata` returns "Unsupported method provided".

## 🎯 Features

- **Deep search** — walk gid-cursor pages, auto-fetch full metadata for every stub via `gdata`.
- **Franchise sweep** — one command indexes the 5 verified parody tags (Genshin, WuWa, Blue Archive, HSR, ZZZ).
- **Rich archive** — every gallery stores title (romaji+JP), category, uploader, posted, filecount, filesize, rating, full tag tree, cover URL, update-chain gids, and raw JSON.
- **Torrents table** — official ZIP torrents captured (hash/name/size) for galleries that have them.
- **FTS5 search index** — `search_idx` over title+tags for instant lookup.
- **Resumable** — `search_state` records the last gid cursor per query.
- **Proxy-ladder failover** — e-hentai is censored from LO's region; every fetch rides the fleet (`:1080` GOST → `:1081` USQUE → `:11080` WARP-direct), with browser UA + referer.

## 📦 Install

```bash
npm install
```

## 🚀 Usage

```bash
# deep search a tag, 10 pages (default cats = Doujinshi+Manga only)
node ehentai-collector.mjs --search "p:genshin_impact$" --pages 10

# sweep all 5 verified franchise tags
node ehentai-collector.mjs --franchises --pages 5

# batch metadata fetch by gid:token (≤25)
node ehentai-collector.mjs --gdata 4118586:d19d88485a 4000001:aaaa1111bbbb

# archive stats
node ehentai-collector.mjs --stats

# export newest N galleries as JSON
node ehentai-collector.mjs --dump 100
```

### Search syntax (verified operators)
- `p:series$` — exact parody tag (e.g. `p:genshin_impact$`)
- `"exact phrase"` · `_` join · `*` wildcard · `-term` exclude · `~term` OR
- namespaces: `a:` artist, `c:` character, `f:` female, `m:` male, `g:` group, `l:` language, `p:` parody, `r:` reclass
- **Hard limits:** 1 search/3s · ≤5 include terms · ≤10 exclude terms · ≤200 char query

### `f_cats` hide-mask
`Misc=1 Doujinshi=2 Manga=4 ArtistCG=8 GameCG=16 ImageSet=32 Cosplay=64 AsianPorn=128 NonH=256 Western=512`. Full mask = **1023**. `1017` (=1023−6) → **only Doujinshi+Manga** (the default). It's a HIDE-mask — bits set are categories *excluded*.

## 🏗️ Architecture

Aligned with the Asterwake fleet (v1.1) — library/CLI split + canonical path resolution.

```
src/
└── collector.mjs         # library — every function exported
    ├── proxy ladder      #   fleet failover (:1080 → :1081 → :11080)
    ├── CAT_BITS / hideMask / CATS_DOUJIN_MANGA   # f_cats hide-mask math
    ├── openDb()          #   SQLite (WAL) + FTS5 search index
    ├── gdata() / gtoken()#   Lane 1: official API (≤25/batch)
    ├── buildSearchUrl() / parseSearchPage()      # Lane 2: HTML search
    ├── searchOnce() / deepSearch()               # gid-cursor pagination
    └── stats() / main()  #   reporting + CLI orchestration
src/core/paths.js         # ★ canonical ROOT/dir resolution (walks to package.json)
bin/ehentai.mjs           # thin CLI shell — imports main() from the library
tests/smoke.test.mjs      # 9 tests — hide-mask math, parsing, cursor selection
data/ehentai.db           # archive (gitignored)
```

### Path resolution rule
Any module needing the repo root imports from `src/core/paths.js`:
```js
import { ROOT, PATH, DIR, atRoot } from './core/paths.js';
const dbPath = PATH.db;   // <root>/data/ehentai.db
```

## 🗄️ Schema

```
galleries(gid PK, token, title, title_jpn, category, thumb_url, uploader, posted,
          filecount, filesize, rating, expunged, torrentcount, tags_json,
          parent_gid, current_gid, first_gid, raw_json, source, first_seen, last_seen)
torrents(gid, hash, name, tsize, fsize, added)         -- PK(gid,hash)
search_state(query PK, last_gid, pages_done, complete)  -- resume cursor per query
search_idx FTS5(title, tags, gid)                       -- full-text over title+tags
```

## 🧪 Tests

```bash
npm test   # 9/9 — locks hide-mask math, search parsing, gid-cursor selection
```

## ⚠️ Boundaries

**Adults (18+) only.** This tool indexes legal adult doujinshi/manga. No CSAM, no minors, ever. Respect e-hentai's ToS and rate limits (the collector enforces the documented 1-search/3s cap). Gallery *image* downloads are out of scope here — pair with `gallery-dl` or `/opt/data/scripts/eh-pdf.py` for PDF binding.

## 📜 License

MIT
