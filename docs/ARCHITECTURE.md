# SafeTravel TW — Architecture

Static, AI-assisted dashboard of Taiwan CDC international travel-health advisories,
deployed on GitHub Pages, refreshed twice a day by GitHub Actions.

```
 ┌──────────────── GitHub Actions (cron 2×/day + manual) ────────────────┐
 │  pipeline/fetch.py   → data/raw/*.csv, data/raw/flights/*             │
 │  pipeline/load.py    → data/safetravel.db  (SQLite, committed)         │
 │  pipeline/enrich.py  → Gemini (gemini-3.5-flash): translate + summarize│
 │                        incremental, cached by content hash in SQLite  │
 │  pipeline/export.py  → web/data/*.json  (contract: DATA_CONTRACT.md)  │
 │  pipeline/published.py → web/data/sources.json/.html + static.html    │
 │  git commit + push (GITHUB_TOKEN)  →  deploy job → GitHub Pages       │
 └────────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
          web/  (vanilla JS + D3 v7 + topojson-client, no build step)
          index.html · app.js · styles.css · i18n · themes · data/*.json
```

## Repository layout

| Path | Owner | Purpose |
|------|-------|---------|
| `pipeline/` | Python 3.11+ | ETL: fetch → sqlite → Gemini enrich → export JSON |
| `data/raw/` | pipeline | Latest downloaded sources (CSV / flight text / html). Committed so dev works offline. |
| `data/manual/` | humans | Hand-maintained dictionaries: disease names zh→en, territory→ISO, level labels |
| `data/safetravel.db` | pipeline | SQLite. Source of truth for history + Gemini cache. Committed. |
| `web/` | frontend | The static site served by GitHub Pages (root = `web/`) |
| `web/data/` | pipeline export | JSON consumed by the browser. Overwritten every run. `epidemics.json` is a slim index; full texts are lazy-loaded from `web/data/epidemics/<ISO2>.json` (+ `_global.json`). `world.json` (50m) and `world-110m.json` (narrow screens) are built by `build_geo.py`. |
| `web/vendor/` | npm (vendored, `npm run vendor`) | `d3.min.js` (only the d3 functions listed in `scripts/d3-entry.mjs`, bundled by esbuild; the Pages deploy runs `scripts/check-d3.mjs` and fails if `web/` calls a d3 function outside that list), `topojson-client.min.js` — no CDN at runtime; `zhuyin.json` (Zhuyin dictionary of the on-screen keyboard `js/osk.js` + `osk.css`, opt-in with `?osk=1`; built by `scripts/build-zhuyin.py` from McBopomofo data, MIT, `zhuyin.LICENSE.txt`, plus the Chinese names in `web/data/countries.json` / `places.json`) `qrcode.js` (qrcode-generator 1.4.4, MIT, copied unchanged from npm with `qrcode.LICENSE.txt`; fetched on first use by `web/js/qr.js`). |
| `web/slides/` | humans + Actions | Health-poster carousel (`slide.html`): `slides.json` playlist, `assets/` artwork, `auto/` auto-publish folder (images dropped there + generated `index.json`), `export/` PNG written by `slides.yml`. Spec: `SLIDES.md` |
| `scripts/slide-sources/` | humans | Original Taiwan CDC posters + seal; `scripts/crop-slide-assets.py` cuts the artwork into `web/slides/assets/` |
| `scripts/mirror/` | humans | Intranet mirror kit (sync script, systemd units, nginx site, installer): copies `web/` of the commit the public site serves + the live `arrivals.json` to an internal nginx host; never contacts the data sources. Spec: `MIRROR.md` |
| `.github/workflows/` | ops | `update-data.yml` (cron) · `deploy-pages.yml` (on every push to main) · `arrivals.yml` (arrivals board, external trigger) · `slides.yml` (poster PNG/PDF export (read-only) → checked commit → dispatch deploy) |
| `docs/` | — | This file + `DATA_CONTRACT.md` + `SLIDES.md` (poster carousel) + `ARRIVALS.md` (arrivals board spec) + `ARRIVALS_SETUP.md` (owner setup, zh-Hant) |

## Self-reload of open pages (kiosks)

Every deploy (deploy-pages, update-data, arrivals publish) runs `.github/scripts/stamp-version.sh`, which writes
`web/version.json` `{"code": <hash of git ls-tree of web/ minus data/, slides/ and itself>, "commit"}` into the Pages
artifact; the intranet mirror computes the same hash. The committed file says `"dev"` (local preview never reloads).
`web/js/autoreload.js` polls it (and, for `trip.html`, `data/meta.json`) every 5 minutes and marks a reload pending;
the page reloads at a harmless moment: `index.html` via `refresh.js` (spotlight boundary or 60 s; activity defers it by at most 2 min),
`slide.html` at the next poster change (paused: 60 s idle), `trip.html` after 5 minutes without input, `arrivals.html`
after 60 s without input. Hidden tabs do
not poll; `?refreshEvery=<s>` shortens the poll for tests. Pages that show data pass `onData` (apply new data in place
instead of reloading) and `onStatus({ok, applied, manual, gen, at})`, and call `checkNow()` from their "更新 / Update"
button (m.html, arrivals.html data line).

**Polling rule (#60, `js/poll.js`).** Every repeating fetch goes through `poller(fn, ms)`: the normal wait is
`early(ms)` (80–100 % of the interval, drawn anew each time, so screens switched on together drift apart and data is
never asked for later than promised); `fn` returning false or throwing counts as a failure and the next wait is
`backoff(n, ms)` = ms × 2ⁿ, at most 30 min, jittered ±20 % (`jittered`); a success returns to the normal interval;
two calls never overlap; `.now()` runs at once (tab visible again, Update button), `.stop()` ends it. Users:
autoreload.js (5 min), refresh.js, arrivals.js (`POLL_MS` 60 s), m.js, board.js (`retryLevels`, 60 s), slide.js
(`REFRESH_MS`) and source-stamp.js (5 min). A pending code reload also waits a random part of the interval (up to
1 min at 5 min). Tests: `node --test tests/poll.test.mjs` (unit, not in CI), `node tests/backoff-smoke.mjs URL`.

**Half-updated browser cache.** Pages are build-free ES modules with fixed URLs and GitHub Pages lets browsers keep each
file 10 minutes, so right after a deploy a browser can combine a new module with an old cached one; a missing export then
stops the whole module graph (blank page). Two guards: `js/boot-guard.js` (classic script in every page's `<head>`) waits
for `load` + 1.5 s and, if the entry module never set `<html data-booted>` (its first statement after the imports),
re-fetches every same-site script / stylesheet the page used with `cache: 'reload'` and reloads — at most twice per tab
session (`sessionStorage safetravel.recover`). The re-download has an 8 s deadline (`DEADLINE_MS`); a first load that
has neither started nor finished after 20 s (`BOOT_DEADLINE_MS`, one hung request holds back `load`) shows the same
bilingual notice without reloading and removes it if the page starts after all. The notice is a labelled alert dialog
that takes focus (`tests/bootguard-smoke.mjs`). And every code-update reload (`refresh.js`, `autoreload.js`) goes through
the same re-fetch first (`freshReload`), so kiosks never mix versions. New pages: include the guard and set the mark.

**Framed by another website.** GitHub Pages cannot send `X-Frame-Options` or `frame-ancestors`, and a `<meta>` CSP
cannot carry `frame-ancestors` (the intranet mirror's nginx sends both headers). The same `js/boot-guard.js` therefore
checks first whether the page sits in a frame whose top page is another origin; if so it replaces itself with
`framed.html` (static, no script: a bilingual notice and a link that opens the site in a new tab) before any page
code draws. Same-origin frames are allowed, like `frame-ancestors 'self'`; the host name `localhost` is exempt for
development preview panes. The pages' own CSP allows `frame-src 'self'` only, for the no-JavaScript brief
(`data/static-brief.html`) that every page's `<noscript>` shows in an `<iframe>`; the site frames nothing else.

## Data sources

1. **Travel alert levels** (國際旅遊疫情建議等級, all history)
   `https://www.cdc.gov.tw/CountryEpidLevel/ExportCSV?type=0&fileName=TCDCTravelAlertAll.csv`
   Columns: `source,effective,senderName,instruction,web,alert_title,severity_level,alert_disease,areaDesc,areaDesc_EN,circle,ISO3166,areaDetail,ISO3166_2`
   - `severity_level` ∈ {`第一級:注意(Watch)`, `第二級:警示(Alert)`, `第三級:警告(Warning)`, `解除`}
   - Download guard (`fetch.fetch_csv`, both CDC CSVs): a reply that is truncated, has the wrong header or far fewer rows (under 80 %; the epidemics file carries this year and the two before it, so at the turn of the year rows of earlier years are left out of the comparison, `comparable_rows`), or whose newest `effective` is older than the snapshot held (`rollback_problem`, error `rolled_back`, #56) is rejected; the previous file stays and `meta.json` marks the source as reused. The older copy is held (`source_state.hold_since` / `hold_sha256` / `hold_attempts`, `meta.json` `rollback_hold`): the same content served on `ROLLBACK_ACCEPT_ATTEMPTS` = 3 consecutive downloads over `ROLLBACK_ACCEPT_HOURS` = 24 h is accepted as CDC's withdrawal (`accepted_rollback_at`, a WARNING in the log, `pipeline validate` and `alerts-report`); other content resets the hold, a failed download does not. Rows / announcements the accepted file no longer lists stop deciding / leave the exports. Manual override: the Update data workflow's `accept_rollback` input (`SAFETRAVEL_ACCEPT_ROLLBACK=1`, that run only).
   - One row = one announcement. **Current state = latest row per key (alert_disease, ISO3166, areaDetail)**; if that latest row is `解除` the advisory is lifted → drop it.
   - `嚴重特殊傳染性肺炎` (COVID-19, 248 rows of level 3 from 2020-03-21, never individually lifted) was superseded when CDC renamed it `新冠併發重症` and reset everything to level 1 on 2023-11-01 (some 2020 rows, e.g. 巴勒斯坦地區, have no 2023 counterpart). **Drop every `嚴重特殊傳染性肺炎` row entirely**; only `新冠併發重症` rows count.
   - Key for "latest row wins" = (disease, resolved ISO alpha-2 — or `areaDesc` when there is none —, `areaDetail`).
   - Worldwide scope is **declared, never inferred** (#62). A (disease, level) listed for ≥ 150 places is only a candidate in `alerts.json` `global[]` (`status: "unconfirmed"`, with a `basis`); its rows stay ordinary national rows. Only a declaration in `data/manual/global_scope.json` (CDC source URL, quoted text, `verified_by`, `verified_at` not in the future, optional `apply_to_unlisted`, optional `exclude`) makes it `confirmed`, and only then do the listed countries' rows carry `global: true`. There is one now: `新冠併發重症` L1, registered by the maintainer on 2026-12-20 from the CDC level page (`published.CDC_LEVELS_URL`), which lists 國家/區域 「全球」 for it, with `apply_to_unlisted: true`. A declaration is bound to the notice version checked (`effective`, here 2023-11-01): `export.declaration_status` (the one decision every consumer uses) keeps it only while the rows in effect with that effective day still cover ≥ 150 places, and then only those rows get `global: true` and the unlisted items carry that date; a CDC lift, withdrawal, re-issue (new effective day) or collapse makes it stale: ignored entirely, `validate` WARNING, `alerts-report` `stale_declarations`. The trip card shows it in its 「另有全球性建議」 note, and every page that shows the row attributes it to the website (「疾管署官網列為全球」, linked to the CDC level page). The board's three disease chips and the spotlight still leave such a notice out (`state.isBackgroundRow`: a row with `global: true`, or a nationwide row whose disease + level is in `alerts.json` `global[]`, confirmed or candidate): a notice listed for ≥ 150 places is the same for every flight, so it takes no chip. That is display priority, not scope; the row counts towards the country's level everywhere. Without `apply_to_unlisted` it is **never extended to a country CDC does not list**. With it (`export.unlisted_places`), each place of `countries.json` that CDC's file never names for that disease (`export.listed_places`: any level, lifted, sub-national or not yet in effect; withdrawn rows do not count), except `TW` and `exclude`, gets one national item `global: true, unlisted: true`; today 11 places (AQ, AX, BV, GG, HM, IM, JE, PS, SH, SJ, TF). Pages say 「疾管署官網把這項建議列為「全球」；疾管署的逐國清單沒有列出此地。」 on them (map panel, m.html card, trip card, trip CSV `cdc_global_basis`, static.html), and `alerts-report` lists them under `global_unlisted` for the maintainer to forward to Taiwan CDC. A place CDC lists for that disease keeps exactly CDC's rows (never a second level for one disease). The declaration sits on top of a usable CDC file: when the levels are unknown (`state.levelsKnown`), the pages say so as before. Rows CDC prints with a neighbour's code are mapped by name first (`territories.json` `_name_fix`: 法屬聖巴瑟米 → BL, 法屬聖馬丁 → MF, not GP).
   - **Precedence** (`export.resolve_alerts`): a row whose `effective` is in the future waits until that time; then the latest `effective` wins (a date-only stamp ties with timed stamps of the same day); on an equal timestamp the row CDC's latest file still lists wins, then the row listed again most recently (`since_load`; a revoke and restore at one timestamp ends at the restored level), then CDC's CSV order. The level never decides. `load.load_alerts` records each distinct file in `alert_loads` and each row's `last_load` / `since_load` / `seen_count` / `seen_pos` (the same file again changes nothing). Keys only the CSV order separates are logged and printed as WARNING by `pipeline validate` (#62). A maintainer settles such a tie in `data/manual/alert_resolutions.json` (the level the CDC site shows, `source_url`, `source_text`, `verified_by`, `verified_at`): `export.alert_resolutions` / `_apply_resolution` choose that row (`basis: maintainer_resolution`) only while the key's newest row in effect falls on the record's `effective` day, rows at that time differ in level and one has the recorded level; otherwise the record is stale, ignored and printed as a WARNING by `pipeline validate` and in `alerts-report` (`stale_resolutions`). `mofa.cdc_changes` follows the same choice. A malformed record is a validate violation. `python -m pipeline alerts-report [--iso] [--disease] [--conflicts] [--out]` prints the chosen row and its basis per key.
   - `ISO3166` can be `NA` (Namibia) → **never let a CSV reader turn it into null** (`keep_default_na=False`). Empty `ISO3166` = territory without code → map via `data/manual/territories.json`, else list under `unmapped`. `SMLL` = Somaliland → unmapped.
   - `areaDetail`/`ISO3166_2` give sub-national scope (e.g. 中國大陸 / 北京市 / CN-11). A country's level = max over its rows, including sub-national ones.
     A row is national only when both are empty (`export.row_area`, #62): a code with no name (blank, "-", "NA") is a local
     notice of an unnamed area with its own key (disease, place, "", code); a code equal to the country's own code (Namibia `NA`) is no area.

2. **International epidemic digest** (國際重要疫情資訊, ~2 years)
   `https://www.cdc.gov.tw/TravelEpidemic/ExportCSV?type=1&fileName=TCDCIntlEpid.csv`
   Columns: `sent,source,effective,expires,senderName,headline,description,instruction,web,alert_title,severity_level,alert_disease,areaDesc,areaDesc_EN,circle,ISO3166,areaDetail,ISO3166_2`
   - ~2,600 rows, 2024-01 → today. `description` is a Chinese paragraph (median 140 chars, max 3.5k).
   - `ISO3166` is comma-separated (`ET,NE,SN`), may be empty (global / regional).
   - Text contains Kangxi-radical look-alikes (`流⾏性` U+2F8F) → **apply `unicodedata.normalize('NFKC', …)`** to headline/description before storing or hashing. NFKC also makes `，；：（）` half width: `common.zh_width` puts them back in the exported display texts (`export.widen_epidemics`, `mofa.widen`, `watch.build_set`), never in the database.
   - Stable id = `epidemicId` query param of `web` URL.

3. **Taoyuan Airport (TPE) daily flights**
   Primary: **TDX** (Ministry of Transportation open data) `GET https://tdx.transportdata.tw/api/basic/v2/Air/FIDS/Airport/TPE?$format=JSON`
   → `[{AirportID, FIDSDeparture[], FIDSArrival[], UpdateTime}]`, covering yesterday/today/tomorrow (~700 rows each way per day, codeshares included).
   Row keys: FlightDate, FlightNumber, AirlineID, DepartureAirportID, ArrivalAirportID, ScheduleDepartureTime/ScheduleArrivalTime,
   DepartureRemark/ArrivalRemark (`準時ON TIME`, `出發DEPARTED`, `已到ARRIVED`, `時間更改SCHEDULE CHANGE`, `取消CANCELLED`, `延遲DELAY`), Terminal, Gate, IsCargo, AcType (only on the operating carrier's row).
   Works from GitHub runners **without credentials** (small daily anonymous quota); optional `TDX_CLIENT_ID`/`TDX_CLIENT_SECRET` secrets enable OAuth2 client-credentials for a higher quota.
   Rules: today's rows only (Asia/Taipei), drop cargo and cancelled, de-duplicate codeshares by (schedule time, other airport) → physical flights; airlines = operating carriers.
   City names: `GET .../v2/Air/Airport?$format=JSON` gives `AirportName.Zh_tw / En`; fallback `web/data/airports.json` (OpenFlights).
   Fallback when TDX fails: static route list from OpenFlights `data/raw/routes.dat` (103 TPE destinations), flagged `source: openflights-static`, `meta.sources.flights.ok=false`.
   Not usable from Actions: `www.taoyuan-airport.com` (Cloudflare JS challenge) and `odp.taoyuan-airport.com` (TCP timeout, geo-blocked) — verified by `data/raw/flights/probe*/NOTES.txt`.
   Raw responses are saved to `data/raw/flights/<date>/` and `latest/` for offline debugging.

4. **Gemini** — `GEMINI_API_KEY` secret, model `GEMINI_MODEL` (default `gemini-3.5-flash`), REST
   `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` with `response_mime_type: application/json` and a JSON schema.
   Jobs: (a) translate epidemic headline+description → English, plus a one-sentence zh and en summary; batched ~15 items/call;
   (b) per-country 2-year overview (zh + en, ≤ 3 sentences) regenerated when what the model is given changes (#55, see "AI overview freshness");
   (c) disease names not in `data/manual/diseases.json`.
   Everything is cached in SQLite keyed by content hash; without an API key the pipeline still runs and exports with `*_en` falling back to zh and `ai: false`.

5. **Travel medicine** (疾管署國際旅遊處方箋、旅遊醫學門診) — three monthly CSVs on `od.cdc.gov.tw` (uploaded by
   hand to `data/raw/travelmed/`: the host does not answer GitHub runners) plus the per-country prescription pages on
   `www.cdc.gov.tw` (crawled a few per run). `pipeline/travelmed.py`, `pipeline/travelmed_pages.py` →
   `web/data/travelmed.json`, `web/data/travelmed/<ISO>.json`. Details: `docs/TRAVELMED.md`.

## Scheduling

- `update-data.yml`: `workflow_dispatch` only (inputs: `max_calls`, `skip_gemini`), triggered at 11:17 / 21:17 Asia/Taipei by the external scheduler below.
  Steps: checkout → setup-python → `pip install --require-hashes -r pipeline/requirements.lock` → `python -m pipeline run` → commit `data/` + `web/data/` if changed → deploy Pages (second job, needs `pages: write`, `id-token: write`).
- `deploy-pages.yml`: on every push to `main` → job `build` (read-only token: data-commit check, validate, poster index, d3 check, version stamp, artifact) → job `deploy` (Pages rights, no repository code: artifact + live `arrivals.json` → deploy). Uses `actions/configure-pages` with `enablement: true`.
- Commits made with `GITHUB_TOKEN` do not trigger other workflows, hence the deploy job lives inside `update-data.yml` too.
- `arrivals.yml` ("Arrivals board"): publishes `web/data/arrivals.json` (inbound international flights, `docs/ARRIVALS.md`) to Pages every ~10 min without committing anything. A lock-free `guard` job (download the live `arrivals.json` with the quota counters → `python -m pipeline arrivals --check-only`, no TDX call), then a `publish` job holding the `pages` concurrency lock: checkout `main`, or the live commit while `main` has unpublished code (see below) → re-read counters and re-check → `python -m pipeline arrivals` (one TDX call) → `validate` → upload `web/` → deploy. Needs secrets `TDX_CLIENT_ID` / `TDX_CLIENT_SECRET`. Optional variable `ARRIVALS_MONTHLY_CAP` (default 4200 of the 4,500 free calls/month).
- **Site code goes live through `deploy-pages.yml` only.** `arrivals.yml` and the deploy job of `update-data.yml` exist to publish data. Before publishing they run `.github/scripts/deployable-ref.sh`: it takes the *checked version* — the newer of the commit that is live (`version.json` on the site, written by every deploy) and the commit of the last successful `deploy-pages.yml` run (Actions API; two sources because either can lag for a moment after a deploy, and the newer one can never pull the site back) — and compares it with `main`. Same commit, or a difference under `data/` and `web/data/` only → `main` is published. Anything else changed (code `deploy-pages.yml` has not published yet, or refused) → `arrivals.yml` checks out the checked version and publishes it with the fresh `arrivals.json`; `update-data.yml` publishes nothing and the data goes out once the code has passed. Neither source readable → nothing is published that round. `deploy-pages.yml` runs one at a time (workflow-level `concurrency`), so an older commit is never published after a newer one. That is why `deploy-pages.yml` runs on every push, whatever it touched: until it has published a commit, the other paths stay on the version before it. Its data-commit check starts at the live commit, not at the previous push, so a refused `data:` commit stays refused when a later push arrives; it passes once a commit puts the offending files back to what they were. There is no manual override (a run started by hand, or by the scheduler's token, checks exactly like a push); to keep a change a data commit made, revert it, let that deploy, and make the change again in an ordinary commit. The intranet mirror follows the same `version.json`. Tests: `tests/deploy-scripts.test.sh` (CI). This keeps broken or out-of-bounds commits off the site; it is not a barrier against someone who can push arbitrary code to `main`, since the workflows themselves live there.
- Every other Pages deploy (`deploy-pages.yml`, the deploy job of `update-data.yml`) holds the same `pages` lock at job level and first copies the live `arrivals.json` into `web/data/` (no TDX call), so code/data deploys never drop the board.
- **External trigger (primary clock for the two workflows above).** GitHub cron on this repository was measured to start runs **4.5–8.5 h late** (`17 3,13 * * *` ran at 17:52–18:54 and 01:52–05:45 Taipei), while `workflow_dispatch` starts within seconds. cron-job.org therefore POSTs `.../actions/workflows/arrivals.yml/dispatches` every 10 min and `.../update-data.yml/dispatches` at 11:17 / 21:17 Asia/Taipei, authenticated by a fine-grained PAT (this repository only, *Actions: read and write*). Neither workflow has an in-repo `schedule:` any more; the arrivals guard makes duplicate triggers harmless. Setup: `docs/ARRIVALS_SETUP.md`.

## Frontend principles

- No build step; ES modules; D3 v7 + topojson-client vendored.
- All copy through `i18n` (`zh-Hant` default, `en`), persisted in `localStorage`.
- Theme: `dark` default (black `#050a07` → deep green, neon green `#19ff8a` accent, cyan secondary), `light` alternative. Level colours per `DATA_CONTRACT.md`.
- Everything the map needs is loaded from `web/data/*.json` with `fetch()` relative to `index.html` (works under `/safetravel/` sub-path).
- Text size: `js/textsize-boot.js` (classic script in `<head>` of `index.html` and `trip.html`, so no CSP hash) sets
  `data-ts` (s / m / l / xl = 100 / 112 / 125 / 140 %; `?text=` > localStorage `safetravel.textSize` > `xl`, or `s` on
  ≤ 760 px) before first paint; every font size in `trip.css` is `calc(Npx * var(--ts))`, in `styles.css` one of six steps that follow it (below), and the
  panel, legend, spotlight, search and arrivals board widen with it. The header stops at 112 % (100 % below 1500 px);
  the toolbar / panel / zoom / weather bar follow its measured bottom edge (`--hud-top-b`, `--hud-b` from a
  ResizeObserver in `app.js`). `slide.html` posters are fixed canvases and do not scale.
- Menu: every page with a header ends it with a "Menu" button. The map page has its own (`#phone-menu`, `app.js`: other
  pages + the map's switches). The other pages (`m.html`, `trip.html`, `malaria.html`, `arrivals.html`, `help.html`) share
  `js/site-menu.js` + `site-menu.css`: `<button data-site-menu data-page="…" data-testid="menu-toggle">` in the header; the
  module builds the dialog (`#site-menu`, DOM calls only, its own zh / en strings) with the other pages and the display
  settings. The settings press the page's own `lang-toggle` / `textsize-toggle` / `theme-toggle` buttons (each page keeps
  its storage keys); a MutationObserver on `<html lang | data-theme | data-ts>` re-words and re-marks the open menu. On
  phones the page's stylesheet hides the header's text-size / theme buttons (m.css ≤ 420 px, trip.css ≤ 560 px,
  styles.css `.board-head` ≤ 760 px) because they live in the menu. `slide.html` (a poster screen without a header) has none.
- Country kept across pages: the address names the country on screen (`m.html#/c/XX`, `trip.html#XX`,
  `./#/country/XX`). Links between the pages with a country view carry it: the quick-check card's `card-trip`, the trip
  card's `card-quick` (`trip-card.js`), and the menu links, rebuilt each time a menu opens (`site-menu.js` `pageHref`,
  `app.js` `pmRefresh`). The quick check's links to the trip page add `?from=m`; with it `trip.js` turns the header link
  (`a.back`, then `data-testid="back-quick"`) into "Quick check" → `m.html[#/c/<open card>]`, updated when a card opens
  or closes. Without it the link stays the map page (also without JavaScript).
- Search: countries plus airports and cities (`js/places.js`: `data/places.json` + `data/airports.json`, loaded on the
  first use of a search box); a place opens its country.

## Weather (CWA world-city forecast)

`pipeline/weather.py` → `web/data/weather.json` (contract in DATA_CONTRACT.md). Front end:
- `web/js/wx-shared.js`: pure helpers shared by both pages (data normalisation, temperature classes, °C/°F, marker priority and
  keyboard order, the greedy screen-space declutter).
- `trip.html`: `trip-weather.js` (city cards, card block; unit in `localStorage` `safetravel.trip.unit`) and `trip-wxmap.js`
  (third map tab).
- Main site: `web/js/weather.js`, loaded with a dynamic `import()` only when the overlay is switched on — while it is off
  nothing weather-related is fetched or built. State in `localStorage` `safetravel.weather` (`on`/`off`, default off),
  overridden by `?wx=1` / `?wx=0`. Markers are HTML buttons in their own layer (above the map, flights canvas and route watch,
  below the HUD), placed in screen pixels on every zoom/pan frame and kept clear of the HUD cards.

## Travel medicine on `trip.html`

`trip-med.js` (card section "出國前健康準備": vaccines, local diseases and prevention, emergency numbers, traveller-group
notes) and `trip-clinics.js` (section "旅遊醫學門診": city / open-now / M痘 filters, nearest-first, week grid, locator
map). Data and refresh: `docs/TRAVELMED.md`.

## Traveller aids on the map page

- **Brief + QR code** (`js/panel.js` `renderBrief`, `js/qr.js`): the country panel opens with three plain lines built from the
  data already loaded (CDC level, diseases and instruction; MOFA / MAC level incl. a higher regional level; a fixed pre-trip
  line linking to `trip.html#ISO`). The lines type themselves once per country and language (`typeBrief`; hidden full text
  keeps the layout still; a re-render resumes instead of restarting; static with reduced motion). The QR code encodes the absolute address of that trip check on the public site, taken
  from `<meta name="safetravel-public-url">` in `index.html` (so an intranet mirror still hands out a public link; forks
  change the meta). The code is off by default and only rendered with `?qr=1`; never at 760 px and below. Without it
  the generator is not fetched.
- **Kiosk destination buttons** (`js/ask.js`): "要去哪裡？" plus `places.js` `POPULAR_ISO` beside the search
  box, only with `?ask=1` (off by default, also on kiosks). `fit()` measures what is to the right of the
  search box (zoom buttons, panel, board, spotlight) and under it (layer switches, weather day bar) and keeps one or two
  rows of whole buttons.
- **Level patterns** (`js/map.js` `renderPatterns`): a `g.patterns` layer above the countries repeats the paths of the two
  highest levels of the active layer with SVG pattern fills (dots, hatching); `patternTransform` is rescaled on zoom so the
  pattern keeps its size on screen. `state.patterns`, `localStorage` `safetravel.patterns` (`off` to disable), `?pat=0|1`,
  class `pat-on` on `<html>` for the legend swatches. On the dark map the marks are at 55 % (dots) and 75 % (hatching), level 1
  is filled at 21 % and the scan lines run at 40 %, so that the routes stand out; the legend keeps the full strength.
- **Board filter button** (`js/arrivals.js`): the count of listed flights from level 2+ areas is a compact toggle beside the
  checkpoint control (also on a collapsed board); `.arr-stale-bar` appears when the feed is older than twice the refresh interval plus 5 minutes.
- **Board disease chips** (`js/disease-routes.js`): up to three per row, level 3 → 2 → 1 with vector-borne and respiratory
  diseases first inside level 2 and level 1; `fitChips()` hides the third (`.arr-dz-x`) when it wraps, re-run on each
  render and when the list's width changes. Unit test: `tests/disease-routes.test.mjs` (CI, no browser).
- **Data states on the board and the quick check**: `arrivals.arrivalsStale(data, now)` is the single flight-staleness
  rule (age from `tdx_updated || generated_at` > `refresh_minutes.day` (`.night` before `refresh_minutes.night_until`
  o'clock Taipei, default 5; day default 10) × 2 + 5 min, so 25 min by day and 65 at night), used by the board's status / banner and by m.html's home, card and flights tab. `state.levelsKnown()` is
  false when alerts.json failed: the board shows `arr_levels_failed` and ignores the L2+ filter, m.html shows
  `m_levels_failed` with the CDC level page (`state.CDC_LEVELS_URL`) and a retry, never "none" or "no risky flights";
  both retry every minute (board.js through `poller`, backing off up to 30 min). A level file older than 26 h
  (`util.ALERTS_STALE_HOURS`, `state.levelsState()` → `stale`) is shown with its date and every "none" becomes "none in
  the old data of …" (`m_levels_stale`, `arr_levels_stale`, `m_no_risky_stale`…); m.html also marks failed outbreak
  news (`m_news_failed`, with the L2+ filter paused: `m_news_filter_paused`) and failed travel warnings (`m_wl_failed`).
  Flights on m.html (`flightStamp`) show "航班資料時間 HH:MM（N 分鐘前）" on the officer home, card and flights tab, and,
  when late, unknown or failed, the airport's own flight page (`arrivals.OFFICIAL_FIDS` / `officialFlightsUrl`, TPE as
  fallback) and a retry; a failed refresh over kept data adds `m_flights_retry_failed`. `arrivals.isCancelled()` keeps cancelled flights out of arriving / arrived, the L2+ counts
  and the home's six slots (separate "Cancelled" section, still searchable). `state.warnAreasAbove(iso)` lists MOFA
  areas above the national level (all rated areas when the national level is null). m.html and arrivals.html use
  `autoReload({ data: true })`, keyed on `meta.json` `generated_at`, which only update-data.yml changes; with
  `onData` (m.html `applyNewData`, the board's refetch) new data is applied in place, keeping the card, scroll and
  focus, instead of reloading (#48). A file with no parseable time makes `arrivalsStale` return
  `{stale: true, unknown: true}` ("data time unknown", #42). `util.alertsShapeOk()` gates `state.setAlerts()`; a
  malformed alerts.json counts as failed, so `levelsKnown()` is false everywhere (#41). One rule decides whether an
  empty answer ("none" / 0) may be shown (#41 r4, r5): `util.alertsFreshness().trusted` — the download record
  (`meta.json` `sources.alerts`, else `alerts.json` `source`) POSITIVELY says the latest download succeeded
  (`util.cdcRecordCheck`: `ok` the boolean `true`, not reused, readable `fetched_at` / `attempted_at` not later than
  the device clock + `CDC_CLOCK_SKEW_MIN` (5 min), `fetched_at` not more than 5 min after `attempted_at`) and is under
  26 h old. Times are read by `util.isoTime` (#46 r7; DATA_CONTRACT.md Times): a time that is not a real moment (02-30,
  24:00) is unreadable, never rolled over to another one, and the record must describe the file on screen
  (`util.alertsRecord`: a record of a download later than that file's `generated_at` does not vouch for it; the file's own
  `source` is used instead when it fits; when both fit and differ, the one that vouches for less decides, and
  `util.degradedLists` reads meta.json `degraded` so that any shape other than "a list of other sources" marks the
  source reused). CN / HK / MO are rated only by their MAC entry (`util.warningEntry`, `MAC_ISO`): without it the
  quick check, the dashboard panel and trip.html stay under the MAC title with "cannot be determined" (`wl-mac-missing`,
  `panel-wl-mac-missing`, `card-mac-missing`, CSV `mac_entry_missing`), and `pipeline validate` refuses a warnings.json without the three MAC entries. `cdcSourceState` (stamps), trip-csv `cdcFreshness`, `published.record_vouches` (pages without JS, judged at
  the build time) and the mirror's `--check` cdc line apply the same check; `node tests/cdc-trust.test.mjs` (CI) runs one
  table of synthetic records through the browser copies. `util.alertsUsable()` makes an EMPTY file that is not trusted count as failed (`levelsKnown()`
  false, `state.levelsUnvouched()` for the wording); a populated untrusted file is `levelsState()` 'stale' with
  `levelsWhy()` 'old' | 'reused' | 'unverified' | 'future' (#41 r5: a time later than the device clock; the wording
  says so and never blames Taiwan CDC), and every zero goes through `state.noneKey()` (`_stale` / `_unsure`
  / `levels_none_unknown` / `levels_none_future` / `levels_none_unconfirmed`); `state.unvouchedKey()` picks the wording for an empty unvouched file.
  A place WITHOUT a row (#41 r6) follows `alertsFreshness().absence`: `'none'` (trusted: 0), `'dated'` (the record
  still shows a past successful download, `cdcRecordCheck().recorded`: `ok` a boolean, readable consistent times, not
  in the future — "none in the data of …") or `'unknown'` (anything else: "level unknown" / "cannot be determined",
  never 0). `state.levelsFilterable()` (levels known AND absence not unknown) gates every L2+ filter and risky-flight
  count (board, m.html officer home / flights / news); otherwise the filter is paused. trip-data `buildModel` gives a
  place without a row `cdc: null` then (chips "–", never filtered out), and trip-csv writes `cdc_status` `unknown` with
  empty level cells. "No outbreak news" follows `util.cdcDatasetAbsence(meta, 'epidemics')` the same way (m.html card
  and home, trip card). MOFA travel warnings on the m.html card follow `util.mofaAbsence(warnings)` — the same record
  check on warnings.json's own `sources.mofa` (`ok`, `fetched_at`; 26 h): a place without an entry is "no warning
  issued" (`none`), "none in the data of …" (`dated`, `wl-dated`) or "cannot be determined" (`unknown`, `wl-unknown`,
  also an empty file nobody vouches for); a listed place keeps its level. The dashboard (index.html) follows it through
  `state.warnGone(iso)` / `state.warnMac(iso)`: the panel's travel-warning section (`panel-wl-none` / `panel-wl-none-dated` /
  `panel-wl-none-unknown` / `panel-wl-mac-missing`), its level badge (`panel-wl-unknown`, "none (unconfirmed)"), the safety
  line of the summary and the map tooltip ("cannot be determined"). trip.html follows it too: trip-data `buildModel` sets `mofaUnknown` on a place without an entry when the verdict is `unknown` or warnings.json is missing (chips read "cannot be determined" in the table, search and map tooltip, never "not listed"), the card shows `card-mofa-none` / `card-mofa-dated` / `card-mofa-unconfirmed` / `card-mofa-nodata`, and trip-csv writes the verdict in `mofa_status` / `mofa_reason` (`mofaListing`). `arrivalsStale` treats a flight data time more than 5 min later than the device clock as
  `{stale, unknown, future}` (never "no flights"; the L2+ count reads "—"). trip.js uses `alertsUsable` too; `pipeline/published.py` `zero_state()` applies the same
  rule to static.html and static-brief.html (`data-none` / `data-dated` / `data-unknown`, checked by validate; `dated`
  only with `record_shows_download`, #41 r6). `places.placesState()` /
  `followPlaces()` let search boxes say "loading" / "failed" instead of "no results" (#47). The trip card's
  health picks clear on destination change, card close, 「清除勾選」 and the `safetravel:kiosk-reset` event that
  `osk.js` dispatches on its idle reset (#59). slide.js re-checks poster dates every 60 s (`DATE_CHECK_MS`) and at
  Asia/Taipei midnight, playing or paused, also when slides.json cannot be fetched (#63).
- **m.html accessibility**: the bottom nav is a plain `<nav>` with `aria-current="page"`; the role is switched in the shared
  menu's "Role" section (`site-menu.js`: shown when `<html data-role>` is set; a choice dispatches `safetravel:role`,
  `m.js` calls `setRole` and the menu follows the attribute, keeping the focus); the staff view shows
  `[data-testid="role-tag"]` in the header, which opens the menu on that section (`data-site-menu-open="role"`). `rerender()` restores
  focus by the focused control's data key after the minute-by-minute rebuild; choosing a destination focuses the card
  heading; a keyboard tab change focuses the view's `h2.m-view-h` (`focusViewHeading`, #43). `places.loadPlaces()` keeps the shards that loaded and re-requests a failed one at most every 4 s.
- **Language across pages** (`util.langHref`): importing `util.js` installs one capture-phase link handler on `window`
  that, only when the address has `?lang=`, adds `lang` to same-origin `.html` (or folder) links under the site folder
  just before they are followed; scripted navigation calls `langHref()` itself (board.js). The trip card links the
  malaria calculator as `malaria.html?c=XX&from=trip[&lang=]`: `from=trip` points its back links (`a[data-back]`) to
  `trip.html#XX`, `c=` shows the "Fill in your trip" jump button (`.ml-jump`).
- **Refresh without losing focus**: the arrivals board rewrites the checkpoint button / list and the airport / window
  selects only when their generated markup changed, and restores focus by `data-cp` (else the checkpoint button, else
  the airport select) or to the same flight row, only when focus was inside. trip-clinics' 5-minute timer is `tick()`:
  status text and week grid in place; with "in session now" on, clinics keyed by `data-id` are added/removed without
  moving the rest, focus goes to the next clinic or `#cl-h`, and `.cl-count` announces `cl_count_changed`.
- **Map-page Back stack** (`js/backstack.js`, used by app.js and panel.js): a person opening the phone menu or the board
  pushes one entry with the same URL (`{stOverlay, stId, stDepth}`; the country panel's hash entries carry `stDepth`,
  `stPanel`); Back closes overlays above the entry's depth, newest first; closing by hand goes back over its own entry.
  A board opened from `?arr=` or restored from storage pushes nothing. Board URL parameters: `arr`, `win`, `big`, `l2`
  (`l2=1|0`, this visit only); `arrivals.boardPageHref({airport, cps, win, risk})` builds the full-screen link (map board
  and m.html).
- **m.html routing**: each in-page step is a `history.pushState` entry `{ d: depth, y: scrollY, mq: { q, i, kb } }`
  (`history.scrollRestoration = 'manual'`); Back restores the query, results and scroll. Role precedence: a fresh
  `?role=` link > stored role > traveller (not stored on a first visit); on reload / back-forward the stored role wins.
  `?role=` is removed with `replaceState` once a link's role is applied and stored (a copied link carries no role) and
  after a manual change; kiosk sessions (`?osk=1`, `?reset=N`, or their sessionStorage flags) keep it, because
  `osk.js` compares the address with the kiosk's start address. A browser that could not store the role keeps it
  too, so a reload still opens the same view. The officer home follows `safetravel.m.flights.airport` /
  `.cps`.
- **Boot guard** (`js/boot-guard.js`): re-downloading a broken page's code has an 8 s overall deadline; on timeout, after
  two recovery reloads or with session storage blocked it shows a bilingual notice linking the Taiwan CDC site and
  m.html (no automatic reload). A first load still unfinished after 20 s shows the same notice without reloading. The
  notice is a labelled alert dialog and takes focus. `<noscript>` on every page shows `data/static-brief.html` in a
  frame (`frame-src 'self'`), then links `data/static.html` and the CDC site (`tests/nojs-smoke.mjs`).
- **Data line and CDC stamp** (#48, #56): m.js `renderDataBar()` (`#m-data`, top of `#m-main`) and board.js
  (`#board-data`, arrivals.html only, after `.board-disc`) show 「疾管署資料 HH:MM · 查詢 HH:MM · 更新」: the CDC download
  time from `state.levelsTime()` (`meta.json` `sources.alerts.fetched_at`; 「網站資料 HH:MM」 from `alerts.json`
  `generated_at` only when meta has no `sources.alerts`; 「資料時間不明」 otherwise), the last check, and a button that
  calls `checkNow()`. Notices: `m_data_applied`, `m_data_current`, and `m_data_check_failed`, which stays until a check
  succeeds. `js/source-stamp.js` fills every `[data-cdc-stamp]` (top of `#m-main` on m.html, right under the data line;
  arrivals.html header) from `util.cdcSourceState(meta, now, alerts)` (the page hands over its alerts.json with
  `stampAlerts()` in `renderDataBar()`; the map pill, the country panel and trip.html pass theirs as an argument, #56 r9): ok `cdc_stamp_ok`, reused `cdc_stamp_reused` /
  `cdc_stamp_never`, over 26 h `cdc_stamp_stale`, unknown `cdc_stamp_unknown`; non-ok states get `role="status"` and
  the warning colour. Both pages use `data-cdc-stamp="warn"`: the element stays `hidden` while the state is ok,
  because the data line already shows the normal time (one CDC time per page). It re-reads
  meta.json about every 5 min and follows the language toggle; the map panel shows `cdcStampHtml(meta, {always:false, alerts})`
  (only when not ok). Test: `tests/sourceclock-smoke.mjs`.
- **Outbreak route watch standing** (#51, `js/watch.js` `standing()`): a set is drawn only when `status` is confirmed,
  `reviewed_by` is set, `reviewed_on` ≤ today (Taipei) and today ≤ `review_by`; otherwise `unreviewed`, `unconfirmed`
  or `expired`, listed under `watch_past_heading`, switch disabled, never drawn (also not from `?watch=` or
  localStorage; such a link opens the menu). `historical` is the archive of an event that is over (`isArchive`):
  listed under `watch_archive_heading`, drawn only on request (switch or `?watch=`) with `.is-archive` (grey, still)
  and `watch_archive_map` on the hub label and legend; `persist()` never stores it and `load()` drops a remembered
  id, so it is off after every reload. Re-checked every 60 s, at Taipei midnight and on `visibilitychange`.
  `pipeline/common.py` `record_day()` (the Taipei day, or the `SAFETRAVEL_NOW` day when later) bounds `reviewed_on`
  and the slides' `verified_on` in validate.
- **Outbreak route watch: frequency not stated** (`js/watch.js` `known()`): a route's `monthly` is a number or `null`
  (the source lists the destination without a frequency; `pipeline/watch.py` `_monthly()` also converts a weekly
  figure). `null` is never shown as 0: `.is-unknown` arcs (fixed width) and hollow dots,
  `watch_tip_unknown` in the tooltip, `watch_unknown` list + `watch_unknown_note` in the menu, 「—」 for a country
  without any figure, `watch_hint_part` on the closed card and `legend_watch_unknown` in the legend
  (`legendItems()[].unknown`). Used by `urumqi` (mainland transfer points for Taiwan).
- **Outbreak route watch look**: thick translucent lines in `--watch` (amber) on a dark / pale edge (`.wt-case`), so they
  stay readable on the orange of a Level 2 country and do not look like the thin cyan Taiwan flights, which are dimmed
  (`body.watch-on .flights-canvas`). A line to a stop with a TPE link turns to `--cyan` (an SVG gradient per route). The
  light along the lines (`createComets()`) is a separate canvas between the lines and the stops / names: at most 5 at
  once, every route in turn (direction only, not flight counts), 30 fps, none on idle or archived routes, none under
  `prefers-reduced-motion`, no frame loop while nothing is drawn. An archived event stays grey, dotted and still.
- **Look of the map page and the arrivals board** (`styles.css`). Text: six steps `--fs-1` … `--fs-6` (the board's own zoom:
  `--af-*`), never under 12 px. Corners: `--r-s` (labels, fields), `--radius` (cards, buttons), 999px (pills). Bright green
  (`--accent`) is for level 1, the title and the main action; headings, labels and frames are grey-green. One frame per window:
  a box inside it is told apart by `--lift`, not by a border; a box that lies straight on the map gets `--lift` over `--glass`.
  The smoke check "look: …" holds the sizes, the contrast and the gap between the stat tiles and the search box.
- **Country panel head**: badge and kicker = the level of the current layer with its source; the `.rate` line = the other
  agency's. Notices of level 1 are a dot (`.adv-l1`, words for screen readers), levels 2 and 3 a full badge.
- **Chinese type** is set solid: no letter spacing on Chinese labels and a narrower space in the figure font, both only
  under `:root:not(:lang(en))` at the end of `styles.css`. A new label with letter spacing belongs in that list.
- **Focus card** height is fixed (`--spot-h`, taller in English) so it does not jump while touring; a Chinese overview may take
  four lines, three when the chips need two rows (`.is-tight`; on phones the second name goes instead), both texts two lines when that is not enough (`.is-tighter`). The smoke checks "look 2: …" and "look 3: …"
  hold that nothing in it is cut. The phone's quick-check tip (`.m-promo`) sits under the level chips.
- **Country card on hover** (`tooltip.js`): not when the map glides under a pointer that lies still, nor on the header bar.
- **On / off switches** (`.switch`, menu `.pm-state.is-sw`): the word on them (開 / 關, On / Off) is CSS content taken from
  `aria-checked`, or text the menu copies from the button it presses (a `MutationObserver` keeps the open menu in step).
  Give a new switch the same class; never show state by colour alone. A switch must show its effect at once: auto-open
  opens / closes the tour's panel, auto-scroll goes on from the line on screen, airports read “off” while routes are off.
- **Power-saving motion** (`<html data-fx="low">`, set by `applyFx()` in `js/osk.js`): default on kiosk screens (`?osk=1` /
  `?reset=N`), `?fx=low|full` overrides it for the browser session. Without a working GPU a single running CSS loop makes
  the browser composite the full-screen map 60 times a second on the CPU, so slowing the canvases alone saves nothing:
  the decorative loops stop (list in `styles.css`; **add new infinite animations of the map page there**) and the flight
  and outbreak-route canvases and the board / panel auto-scroll run on one shared clock (canvases 15, gliding text 30 steps a second of
  exactly 1 px: uneven steps or gaps are what looks jerky; panels are solid, so the map under them is skipped). `fxFrame()` in `util.js`: use it
  instead of `requestAnimationFrame` for any loop of the map page; asking for every frame and skipping most of them, or a
  CSS transition that is restarted all the time, keeps the browser drawing 60 times a second. `slide.html` is not covered.
  **On its own** (`js/fx-watch.js`, map page): a computer that is late with 10 % of its frames in four 4 s windows in a row
  gets the same mode until the page is loaded again (never back by itself: it would switch to and fro); not with `?fx=full`.
  The frame gap is compared with the screen's own pace, so an even 30 Hz screen is in time.
  `window.__safetravel.fxWatch` shows the last window. Tests: `tests/fx-watch.test.mjs` and the smoke check
  "a computer that cannot keep up". It sees only what the browser is told: frames dropped later by the desktop go unnoticed.
- **Auto-scroll pace**: a glide that is behind its timer runs up to 1.5 times faster (`chasePace()`) and a late frame is made
  up for in one step (`GLIDE_GAP_MS`); double steps now and then are seen as jerking. The tour's clock counts real time.
- **Outbreak route watch fit** (`fitTo()`): on desktop the right padding is the widest of the open menu and the
  spotlight card (`#spotlight`, when it sits in the right half), so a hub in the east is not zoomed to under the card.
- **Multi-country news** (#58, m.html country card only): `excerptOf()` shows `epidemics/<ISO>.json` `excerpt` (verbatim
  passages, `export.add_country_excerpts`) as `m_news_excerpt` above `m_news_sum_label`, with `m_source_full`; without
  one, `m_news_multi_tip`. `threadNews()` puts a newer notice on the same disease directly above the older ones
  (`m_news_update` / `m_news_earlier`); the five-item cut never separates them.
- **Translation labels** (#53, English only): m.html news, the map panel timeline and the trip card mark each
  translation `tr_ai_tag` / `card_epi_tr_ai`, or `tr_pending_tag` / `card_epi_tr_pending` when the Chinese is shown,
  with `tr_source_orig`. A pending AI overview (`ai:false, pending:true`) gets `ov_pending_chip` in the panel and
  `spot_ov_pending` in the spotlight.
- **Trip CSV** (#46, `js/trip-csv.js`, pure functions): language-independent research layout
  `safetravel-trip-csv/3`, see DATA_CONTRACT "Trip CSV"; `node tests/trip-csv.test.mjs` runs before each deploy.

## `trip.html` layout

- `trip-views.js`: the four sections under the map and the card (`#clinics`, `#weather`, `#changes`, `#all`) are tabs of
  one tablist (`#views`); only the selected one is shown (`hidden` on the others). Any click on a link to one of those
  anchors (captured before navigation) and a typed `#weather` select its tab first; `?view=` picks the first tab
  (default clinics). On screens wider than 760 px the tab row is sticky (`--views-h` for what sits under it).
- `trip-more.js`: one helper that shows the first N items of a long list behind a "顯示全部（N）" button — clinics 12 / 6,
  weather cities 24 / 6, destination table 40 / 8 (wider screens / phones; screen only, print keeps every item).
  Filters, search and sorting always run over the whole list; hidden items carry `.is-more`.

Screen widths up to 760 px only:
- `trip-nav.js`: the header sticks with only the section-chip row visible (`--jump-top`, `--jump-h`), the chip of the section
  in view gets `aria-current`, and a back-to-top button appears after the first screen.
- `trip.js`: opening a destination card pushes one history entry, so Back closes the card instead of leaving the page;
  switching destinations replaces that entry.
- `trip-search.js` shares the main site's aliases and ranking (`places.js` `COUNTRY_ALIASES`, `popRank`, `placeRank`).

## Quick check (`m.html`, personal / phone version)

Search-first page without the map, for staff's and travellers' own devices: `m.html` (CSP without inline scripts) +
`js/m-boot.js` (theme follows the device unless chosen here: `safetravel.m.theme`; language) + `js/m.js` + `m.css`
(self-contained tokens, light + dark). Role in `localStorage` `safetravel.role` (`?role=officer|public`): officers get the
arrivals tab, flight-number search and flights from the country on its card (arrivals.json, polled every minute while
visible); travellers get popular destinations and the MOFA warning summary. Hash routes: `#/c/<ISO>` (card),
`#/flights`, `#/news`. Loads alerts.json + countries.json at start; warnings.json, `epidemics-recent.json` (last 60 days,
docs/DATA_CONTRACT.md), arrivals.json and the place index only when a view needs them. Reuses `state.js`, `i18n.js`
(strings `m_*`), `places.js`, `textsize.js`, `autoreload.js` and `bestTime` / `flightKey` from `arrivals.js`. The map page
offers it once on phones (`safetravel.mpromo`).

## Help page (`help.html`)

Static user guide for staff and travellers: `help.html` holds the whole text twice (`<main data-lang="zh">` and
`<main data-lang="en">`), styled by `m.css` + `help.css`; `js/help.js` only switches language (`safetravel.lang`) and theme
(`safetravel.m.theme`, shared with m.html) and maps `#sources`-style anchors to the English ids (`#en-sources`). Linked from
the map page's footer and phone menu, m.html and trip.html. The map page's footer lists sources as one short line of
names (link titles say what each provides) and points to `help.html#sources` for the details.
**Keep it current**: every user-visible change (page, feature, URL parameter, level wording, source) also updates
help.html in both languages (CLAUDE.md ground rule).

## Standalone arrivals board (`arrivals.html`)

The inbound board without the map, for counter tablets and screens: `arrivals.html` (CSP without inline scripts) +
`js/board-boot.js` (theme / language before first paint, same keys as the map page) + `js/board.js` (loads
alerts.json + countries.json, then `createArrivals({ standalone: true })` from `js/arrivals.js`; rows open
`trip.html#<ISO>`; `autoreload.js` for new site code). Styles live in `styles.css` (`.board-page`). Details in
`docs/ARRIVALS.md` (UI).

## Health-poster carousel (slide.html)

Kiosk page for airport quarantine-station screens; maintenance guide in `docs/SLIDES.md` (zh-Hant, English summary).
- `web/slide.html` (same CSP as `trip.html`) + `js/slide-boot.js` (theme / language / orientation before first paint) +
  `js/slide.js` (playlist, timer, settings panel, wake lock, 5-minute manifest refresh) + `js/slide-templates.js`
  (one renderer per template: `alert`, `symptoms`, `report`, `germs`, `image`; DOM built with `createElement` /
  `textContent`, highlights as `{t, hl}` segments, only `https://…cdc.gov.tw` links) + `slide.css` (fixed 1080×1920 /
  1920×1080 canvas scaled with `transform`, layouts per orientation, `@media print` with named `@page`s).
- Entrance animations only animate *from* a start state, so print, `?still=1` (export) and `prefers-reduced-motion`
  show the final state by switching animations off.
- The `alert` map uses the vendored d3 (`geoNaturalEarth1`, `geoPath`) + topojson with `web/data/world-110m.json`.
- `pipeline/published.py` runs last in `export_all` and alone with `python -m pipeline static` (also after `build_geo.py`
  and the `watch`, `warnings` and `weather` commands): `web/data/sources.json` (the single provenance list: per-source
  licence, reuse scope, version, attribution and clocks; per-file bytes, sha256, data time, sources, licences, entry
  rules, degraded sources, and the files offered for download), its readable form `web/data/sources.html` (linked next
  to every download, #57 r4), `web/data/static.html` (the no-JavaScript page) and `web/data/static-brief.html` (the brief
  every `<noscript>` frames, with degraded-source notes). A new data file needs an entry in
  `published.FILES`, or validate fails (#57, #60).
- `pipeline/factcheck.py` (`risk_notes`, `digest_checks`): numbers and months, polarity (陰性/陽性, 無/未, 解除,
  increase/decrease), units (14天, 4週, 6個月, 5歲, %, 倍, 劑, 公里, 毫克), contact details (URLs, e-mail, phone numbers digit
  for digit), obligation / prohibition words (必須/應/須/務必/強制/規定; 禁止/不得/嚴禁/勿/不可/避免) and a count tied to
  the wrong place; numbers the English adds, decimals, qualifiers (逾/至少/近), cases ↔ deaths, 無死亡 ↔ a death count,
  dates and ordinals (`translation_number_notes`, after normalising full-width and Chinese numerals, 萬/億, 成, M/D
  dates); summaries (`summary_notes`) may leave facts out and round but every number must come from the notice, and
  AI overviews (`overview_notes`, against `export.overview_source`) likewise. Shared by `import_translations.py`, `gemini` and the
  exporter. On import a flagged item is blocked (stays pending or keeps its old translation) and the rest of the batch
  is imported; `--accept <key>` imports it after a person checks it. **Held translations**: a stored translation that
  fails the checks and has no row in `translation_reviews` (kind `digest` | `warning`, key, text hash, reviewer, time,
  notes) for that exact text is not published (`export.held_translations`, `mofa.held_translations`): the site shows
  the Chinese (`ai: false`) and `pending` offers it again with a `held` list of reasons.
  `python -m pipeline.import_translations review [--accept KEY --reviewer NAME]` lists and records reviews; an edited
  text needs a new review (#53). A current overview that fails `overview_notes` is held the same way
  (`export.held_overviews`, review kind `overview` keyed by ISO; the export publishes the fallback with `held: true`).
- **AI overview freshness** (#55): `export.overview_fingerprint` ("v3:" + the exact model payload of the newest 80
  notices and their `id:content_hash`); a stale overview is published as the CDC fallback with `pending: true`.
  `pending --only overviews` rewrites only the overview inputs and `overviews/hashes.json`; each input carries its
  fingerprint as `"v"`, which the written overview copies back; `import_translations overviews` refuses to import
  without hashes.json or `v` and skips countries whose `v`, hashes.json entry and current fingerprint differ. Pre-"v3:"
  fingerprints are never current. Too many notices missing at once are kept until the next successful download
  confirms the withdrawal (`load._drop_withdrawn`, `epidemic_missing`). Same-day corrections
  (round 4): `load.load_epidemics` keeps the stored text when only white space changed, picks one of two versions with
  equal `sent` independently of row order, and removes a notice CDC withdrew (`_drop_withdrawn`, guarded against
  broken downloads); `pipeline/tests/test_same_day_corrections.py` runs load + export twice over a modified CSV and
  scans every published file for the old overview and the old number.
- Temporary-measure posters (#63): an active `alert` poster needs `measure {bulletin_url, bulletin_date, verified_by,
  verified_on}` and `until`; `slide-templates.js measureBox()` draws the end date, bulletin date (when filled in) and
  the bulletin link with a QR code, and slide.js never shows a measure without `until` or a valid cdc.gov.tw link.
  Expired posters leave the playlist, `?only=`, `?slide=`, print and the PNG download list (SLIDES.md).
- `pipeline/validate.py` checks `web/slides/slides.json` and `web/slides/auto/index.json` with
  `python -m pipeline.validate web` (stdlib only), run by `deploy-pages.yml` and `slides.yml` — not by the data /
  arrivals deploys, so a poster typo never blocks them.
- `pipeline/slides_auto.py` (stdlib) indexes `web/slides/auto/`: each image becomes an `image` poster, settings parsed
  from the file name (dates, seconds, 直式/橫式 pair, language); `slide.js` appends `auto/index.json` to the playlist.
  `slides.yml` runs it strictly (a bad file name fails the run), `deploy-pages.yml` with `--lenient` (skips the file).
- `.github/workflows/slides.yml`: on poster changes, `scripts/export-slides.mjs` renders PNGs with Playwright in the
  `export` job (`contents: read`), which uploads `web/slides/export/` and `web/slides/auto/index.json` as an artifact.
  The `commit` job (`contents: write`) runs no npm, node or browser: it checks the artifact with shell + system
  python3 (regular files only, names `<id>-portrait.png` / `<id>-landscape.png` / `index.json`, PNG signature and
  size, JSON parses, size and count limits), copies it into a fresh checkout of main, commits with the bot identity
  and pushes. `deploy` then dispatches `deploy-pages.yml` (GITHUB_TOKEN commits do not trigger workflows).

## Tests and drill

- CI (`ci.yml`): `python -m pytest pipeline/tests -q` (including `test_alert_scope`, `test_drill`,
  `test_news_excerpts`, `test_overview_freshness`, `test_source_clocks`, `test_translation_facts`, `test_watch`,
  `test_published`) and `bash tests/deploy-scripts.test.sh`. Before each Pages deploy: `malaria-calc.test.mjs`,
  `disease-routes.test.mjs`, `trip-csv.test.mjs`.
- Browser smoke tests against a local server (Playwright): `smoke.mjs` (including help.html: both languages, every
  contents link has its section), `trip-smoke.mjs`, `malaria-smoke.mjs`, `slide-smoke.mjs`, `nojs-smoke.mjs` (every page
  without JavaScript shows the brief frame and links static.html; a reused CDC snapshot is marked), `backoff-smoke.mjs`,
  `bootguard-smoke.mjs`, `sourceclock-smoke.mjs`. `node --test tests/poll.test.mjs` is a unit test (not in CI).
- Capacity and failure drill: `python3 tests/drill/drill.py [--target URL --allow-host HOST] [--kiosks 50] [--peak 300]
  [--p95-ms 1500] [--quick] [--out DIR]`, scenarios S1–S7 (shared cache, kiosk load, public peak, no stampede, error
  backoff, safe recovery, degraded source). It refuses github.io / github.com / githubusercontent.com and any host not
  named in `--allow-host` / `DRILL_ALLOWED_HOSTS`; the approved mirror test host is to be filled in by the maintainer.
  See [DRILL.md](DRILL.md).
