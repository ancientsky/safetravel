# Data contract: `web/data/*.json`

All files are UTF-8 JSON produced by `pipeline/export.py` and read by `web/app.js`.
Dates are `YYYY-MM-DD` (Asia/Taipei). Timestamps are ISO-8601 with offset.
Country keys are **ISO 3166-1 alpha-2, upper case**.

## Level codes

| level | zh | en | instruction zh | instruction en | colour (dark) | colour (light) |
|-------|----|----|----|----|----|----|
| 3 | 第三級：警告（Warning） | Level 3: Warning | 避免至當地所有非必要旅遊 | Avoid all non-essential travel | `#ff3b5c` | `#b3123a` |
| 2 | 第二級：警示（Alert） | Level 2: Alert | 對當地採取加強防護 | Practice enhanced precautions | `#ffb020` | `#d97a00` |
| 1 | 第一級：注意（Watch） | Level 1: Watch | 提醒遵守當地的一般預防措施 | Practice usual precautions | `#19ff8a` | `#1f8f5a` |
| 0 | 目前無針對性建議 | No specific advisory | — | — | `#0f1f17` | `#ece9d8` |

## `meta.json`

```json
{
  "generated_at": "2026-12-19T20:07:12+08:00",
  "model": "gemini-3.5-flash",
  "sources": {
    "alerts": {"url": "...", "fetched_at": "2026-12-19T16:46:17+08:00", "attempted_at": null, "ok": true,
               "period": {"from": "2016-01-19", "to": "2026-12-19"}, "degraded": false, "rows": 2592},
    "epidemics": {"url": "...", "fetched_at": "2026-12-18T21:17:40+08:00", "attempted_at": "2026-12-19T11:17:02+08:00",
                  "ok": false, "error": "download_failed", "reason": "HTTP 503", "degraded": true, "rows": 2579},
    "flights": {"url": "...", "fetched_at": "...", "attempted_at": null, "ok": true, "period": {"from": "2026-12-19", "to": "2026-12-19"},
                "degraded": false, "date": "2026-12-19"}
  },
  "degraded": ["epidemics"],
  "counts": {"countries_with_alerts": 238, "level3": 1, "level2": 33, "level1": 204, "epidemic_items": 1799, "ai_translated": 1756}
}
```

- `generated_at` is the publish (export) time only. Each `sources.<id>` keeps four clocks apart (`export.source_clock`,
  #56): `attempted_at` the last download attempt, successful or not (`null` when none was recorded); `fetched_at` the
  last **successful** download, or `null` if there never was one — never the export time or a file's time, so a
  re-export after a failed fetch does not look fresh; `changed_at` (optional) the last successful download whose content
  differed; `period {from, to}` (optional) the dates the data itself covers. `ok` is false when the latest attempt
  failed (or no download ever succeeded); `error` (a short code: `crash`, `shrunk`, `rejected`, `rolled_back`,
  `download_failed`, `not_configured`, `never_fetched`, `fallback`, `old_day`, `failed`, `unknown`) and `reason` (full
  text) are then required. `rolled_back` (#56): CDC answered 200 but the CSV's newest `effective` is older than the
  snapshot held (an older copy of the file); it is held back like a failed download, the newer snapshot stays on disk
  and every output marks it as reused. While held, the source adds `rollback_hold {since, sha256, attempts}` (when
  the hold began, the sha256 of the held-back file, consecutive downloads that served exactly it). A stale cache copy
  is transient, a withdrawal keeps being served: when the same content has been served on at least
  `fetch.ROLLBACK_ACCEPT_ATTEMPTS` (3) consecutive downloads spanning at least `fetch.ROLLBACK_ACCEPT_HOURS` (24 h),
  it is accepted as CDC's current file (`ok: true`, the snapshot replaced) and `accepted_rollback_at` records when
  (kept until the next acceptance; `pipeline validate` and `alerts-report` print a WARNING while the published
  snapshot is that file). A failed download neither counts nor resets the hold; any other content (a different older
  copy, or a normal file) resets it. A manual run of the Update data workflow with `accept_rollback` ticked
  (`SAFETRAVEL_ACCEPT_ROLLBACK=1`) accepts it at once. A successful download of unchanged content is current CDC data: `fetched_at` moves,
  `changed_at` stays. `degraded` is true whenever the published snapshot is not a successful download of the latest attempt;
  the top-level `degraded` lists those source ids. `alerts` / `epidemics` add `rows`, `flights` adds `date`.
- The validator keeps `ok` optional so an older `meta.json` still validates. Pages (`util.cdcSourceState`: hud.js
  freshness pill, trip.js "CDC data" stamp, `js/source-stamp.js`, the quick-check and board data line) use the older of
  the two CDC `fetched_at` and treat the CDC data as stale when `ok` is false or it is 26 h old or more
  (`util.ALERTS_STALE_HOURS`), and as reused ("沿用 M/D HH:MM 的疾管署資料（最近一次更新失敗）") when `ok` is false or
  `degraded` is true. An unknown time stays unknown: the stamp never falls back to `generated_at`. The levels are judged
  by the record that describes the `alerts.json` on screen (`util.alertsRecord`: `sources.alerts` or the file's own
  `source`, whichever vouches for less when they differ), so a stamp never shows a plain time for levels the same page
  calls unconfirmed (#56 r9). Every record is
  judged by `util.cdcRecordCheck` (#41 r5): only `ok` = the boolean `true` confirms a download (missing, `null`,
  `"true"`, `1` do not); `degraded`, when present, must be a boolean; `fetched_at` / `attempted_at` must be full ISO
  times with an offset (a date alone, a number or anything before 2016 is no download time), not later than the
  reader's clock + 5 min (`util.CDC_CLOCK_SKEW_MIN`), and `fetched_at` not more than 5 min after `attempted_at`. A
  record that fails is not current: "time later than this device's clock" (`future`) or "cannot confirm the download"
  (`unverified`), never "Taiwan CDC update failed" unless `ok` is false / `degraded` is true / the source is listed in
  the top-level `degraded`. validate rejects a non-boolean `ok` / `degraded`, a source time later than `generated_at`,
  and a `fetched_at` more than 5 min after its `attempted_at`. The quick-check and
  board data line fall back to `alerts.json` `generated_at` ("網站資料 HH:MM" / "Site data HH:MM") only when `meta.json`
  has no `sources.alerts` block at all.

## Times

Every time in the published data is a real moment written as `YYYY-MM-DDTHH:MM[:SS[.fraction]]` followed by `Z` or
`±HH:MM` (`arrivals.json` flight times have no seconds; the other files always have them). Readers do not use the
platform's lenient date parsers (`Date.parse`, `datetime.fromisoformat`): those roll an impossible date over to a real
one — 02-30 becomes 03-02, 11-31 becomes 12-01, 24:00 the next day — so a damaged download time could land on "a moment
ago" and vouch for data nobody downloaded (#46 r7). One rule, in three places that must agree:
`web/js/util.js isoTime()`, `pipeline/isotime.py` and `iso_time()` in `scripts/mirror/safetravel-sync.sh`; the cases
they are checked against are `tests/fixtures/iso-times.json`. Refused (the value is then unknown, never another
moment): a month outside 01–12, a day the month does not have (02-29 outside a leap year), an hour above 23, a minute
or second above 59, an offset outside −12:00…+14:00 or written −00:00, the year 0000, anything that is not a string or
has other characters (a space, a trailing newline, full-width digits). `python -m pipeline validate` reports such a
time in any file as a violation. Dates without a time (`YYYY-MM-DD`) follow the same calendar rule on the pages
(`util.parseDay`).

A download record vouches only for a file published at or after the download it records: a page reading `alerts.json`
with a record whose `fetched_at` is more than 5 min later than that file's `generated_at` (a cached or half-copied older
file next to a newer `meta.json`, or a damaged publish time) uses the file's own `source` record instead, and trusts
nothing when that does not fit either (`util.alertsRecord`; the same check for `epidemics-recent.json` /
`epidemics.json` against `sources.epidemics`, and for `warnings.json` against its own `sources.mofa`).

Every sign of a degraded Taiwan CDC source counts (round 8). One publish writes the same record into `meta.json`
`sources.alerts` (and the `degraded` list) and into `alerts.json` `source`; a reader that finds them different goes by
the one that vouches for less (`util.alertsRecord`: no download on record < an older or reused download < trusted; of
two alike, the older download). `alerts.json` `source`, when present, must itself be a record that fits the file: one
that is not an object, or tells of a download later than the file's `generated_at`, leaves the file with nothing to
vouch for it. `degraded` marks a source as reused whenever it cannot be read as "this source is fine"
(`util.degradedLists`): the source's key in the list, but also a value that is not a list, an entry that is not a
string, a key in another letter case, or a name that is not a key of `sources`; it counts with or without a record of
that source in `sources`. A top-level `degraded` on `alerts.json` (not a field of this contract) marks the file as
reused too. The mirror's `--check` cdc line applies the same reading and also judges `alerts.json` `source`.

## `alerts.json`

```json
{
  "generated_at": "...",
  "levels": { "1": {"zh": "...", "en": "...", "instruction_zh": "...", "instruction_en": "..."}, "2": {}, "3": {} },
  "diseases": { "伊波拉病毒感染": {"zh": "伊波拉病毒感染", "en": "Ebola virus disease"} },
  "global": [
    { "disease": "新冠併發重症", "level": 1, "effective": "2023-11-01", "countries": 244, "applied_to_all": true,
      "status": "confirmed", "source_url": "https://www.cdc.gov.tw/InternationalEpidemicLevel/Index/NlUwZUNvckRWQ09CbDJkRVFjaExjUT09",
      "source_text": "第一級:注意(Watch)|新冠併發重症|全球", "verified_by": "OASIS", "verified_at": "2026-12-20",
      "excluded": [], "unlisted": ["AQ", "AX", "BV", "GG", "HM", "IM", "JE", "PS", "SH", "SJ", "TF"] }
  ],
  "country_count": 249,
  "countries": {
    "CD": {
      "name_zh": "剛果民主共和國",
      "name_en": "Democratic Republic of the Congo",
      "max_level": 3,
      "alerts": [
        { "disease": "伊波拉病毒感染", "level": 3, "effective": "2026-05-27", "area_zh": "", "area_en": "", "iso_sub": "" },
        { "disease": "新型A型流感", "level": 2, "effective": "2026-09-01", "area_zh": "北京市", "area_en": "Beijing", "iso_sub": "CN-11" }
      ]
    },
    "PS": {
      "name_zh": "巴勒斯坦地區", "name_en": "Palestinian Territories", "max_level": 1,
      "alerts": [
        { "disease": "新冠併發重症", "level": 1, "effective": "2023-11-01", "area_zh": "", "area_en": "", "iso_sub": "",
          "global": true, "unlisted": true }
      ]
    }
  },
  "unmapped": [
    { "name_zh": "索馬利蘭共和國", "name_en": "Republic of Somaliland", "max_level": 1, "alerts": [ ] }
  ]
}
```

Rules:
- `alerts` sorted by level desc, then effective desc. Only **active** advisories (see ARCHITECTURE.md).
- **Worldwide scope is declared, never inferred (#62).** `global[]` lists every (disease, level) that CDC lists for 150
  or more places, with `countries` (how many) and `status`:
  - `"unconfirmed"`: a candidate only, with a required `basis` (the evidence it was listed on). Nothing is applied:
    the rows stay ordinary national rows of the countries CDC lists, without `global`.
    Pages may use the entry for display priority only (the board's disease chips and the spotlight skip a
    nationwide row whose disease + level is listed here), never to label a row global or to add it to a country.
  - `"confirmed"`: only from a declaration in `data/manual/global_scope.json` (`declarations[]`: `disease`, `level`,
    `scope: "global"`, `source_url` (https on cdc.gov.tw), `source_text` (CDC's words), `verified_by`, `verified_at`
    (YYYY-MM-DD, not in the future), `effective` (YYYY-MM-DD: the effective day of CDC's rows the check covers, the
    notice version), optional `apply_to_unlisted` (true / false, default false), optional `exclude` [ISO2]; a
    malformed declaration, or one without a valid `effective`, is ignored and `pipeline validate` fails on it). A
    valid declaration applies only while it is **current** (`export.declaration_status`): the rows in effect of that
    disease + level with that effective day still cover at least 150 places. If CDC lifts or withdraws the notice,
    re-issues it with another effective day, or the list collapses below 150 places, the declaration is stale and
    ignored entirely (the entry falls back to what the data alone says: `unconfirmed` when >= 150 places, else no
    entry; no `global`, no `unlisted` items); `pipeline validate` prints a WARNING and `alerts-report` lists it under
    `stale_declarations` (never a violation). The entry then carries
    `source_url`, `source_text`, `verified_by`, `verified_at` and `excluded`, its `effective` is the declared notice
    version (a candidate's `effective` is its newest row), and every row of that version (same effective day) of a
    listed, not excluded country carries `"global": true` (and still counts toward `max_level`); a row of the same
    disease + level with another effective day (a re-issue for that place) is an ordinary row without `global`. A sub-national row is never the worldwide notice, even with the same effective day (a local notice): no `global`, not counted toward the 150 places, and `pipeline validate` rejects one that carries `global`. A row is sub-national when it has an area name or an area code (`export.row_area`): a CSV row with `ISO3166_2` but no `areaDetail` (blank, "-", "NA") gives an item with `area_zh` "" and the code in `iso_sub` (an area CDC did not name; pages show 「未具名地區 CN-GD」 / "Unnamed area CN-GD", never nationwide); `iso_sub` is "" for a national row and never repeats the country's own code (Namibia `NA` stays national). `warnings.json` `changes.cdc[]` adds `iso_sub` for such a row. Currently one: 新冠併發重症 L1,
    registered by the maintainer on 2026-12-20 from the CDC level page, which lists 國家/區域 「全球」 for it.
  - `applied_to_all`: `false` unless the declaration has `apply_to_unlisted: true`. Then it is `true` and the entry
    adds `unlisted`: the sorted ISO codes of the places in `web/data/countries.json` that CDC's file never names for
    that disease (no row at any level, lifted, sub-national or not yet in effect; rows CDC withdrew do not count),
    except `TW` and `excluded`. Each of them gets exactly one national item of that disease + level with
    `"global": true, "unlisted": true` (= not in CDC's country-by-country list; shown because CDC's website lists the
    notice as worldwide; example `PS` above), `effective` = the declared notice version (`global[].effective`). A place CDC lists for the same disease at another level, as lifted,
    or for some areas only keeps exactly CDC's rows. `countries` stays the number of places CDC lists. Validate checks
    both ways: an `unlisted` item needs a confirmed entry with `applied_to_all: true` that names the place in
    `unlisted` and must be the place's only row of that disease; every place in `unlisted` needs such an item. Without
    the flag a country CDC does not list has no entry. `python -m pipeline alerts-report` lists the places under
    `global_unlisted` (ISO, Chinese and English name, with the declaration's source) for the maintainer to report to
    Taiwan CDC. Pages attribute a `global` row to the website (「疾管署官網列為全球」 / "listed as worldwide on Taiwan
    CDC's website") and add, for an `unlisted` one, 「疾管署官網把這項建議列為「全球」；疾管署的逐國清單沒有列出此地。」 /
    "Taiwan CDC's website lists this notice as worldwide; this place is not in CDC's country-by-country list."
- `country_count` is the number of keys in `countries`; validate fails when it differs, and pages use it to catch a
  cut-off file.
- `source` (#41 r4, added by every export): `{fetched_at, attempted_at, ok, degraded}`, the same values as
  `meta.json` `sources.alerts` (validate fails when they differ). Pages that could not read `meta.json` use it to tell
  a reused or never-downloaded snapshot from a fresh one. An empty `countries` map counts as "no notices" only when
  this record (or `meta.json`'s) positively says the latest download succeeded (`ok` the boolean `true`), is not
  reused, has times not later than the reader's clock (+ 5 min) and is under 26 h old (`util.alertsFreshness().trusted`
  = `util.cdcRecordCheck`, #41 r5); otherwise the levels are unknown. A populated untrusted file is shown with its
  date, never as a plain "none". validate rejects a `source` time later than this file's `generated_at`, a non-boolean
  `ok` / `degraded`, and a `fetched_at` more than 5 min after `attempted_at`.
- Resolution (`export.resolve_alerts`), per (disease, ISO or area, areaDetail, area code of an unnamed area; `alerts-report` `area_code`): a row whose `effective` is still in the
  future (Asia/Taipei) is not current yet and takes over on the first export at or after that time; among the others
  the latest `effective` wins (a date-only stamp ties with every timed stamp of the same Taipei day); on an equal
  `effective`: (1) a row CDC's latest file still lists beats one it no longer lists, so a lift that CDC withdraws
  restores the level; (2) then the row listed again most recently (`alerts_raw.since_load`: first listed, back after a
  gap, or printed once more than before; rows stored before download tracking use `first_seen`); (3) then CDC's CSV
  order in the latest file (`seen_pos`, top = newer; else the lower `alerts_raw.id`). **The level never decides.** A
  latest row of 解除 (lifted) drops the key. A row an earlier tracked file listed and the latest file no longer lists
  was withdrawn by CDC: it stays in `alerts_raw` and in `alerts-report` (`withdrawn`) but never decides (#56);
  an `epidemics` notice whose id the latest file no longer lists (inside the file's date range) is removed at load
  and leaves every export (#55; more than 20 notices, or 5 %, missing at once is treated as a broken file and nothing
  is removed). Each distinct CSV loaded is one `alert_loads` row; loading the same file
  again changes nothing (#62). The reason (`later_effective`, `same_effective_still_listed`,
  `same_effective_later_download`, `same_effective_csv_order`, `same_effective_csv_order_conflict` when those rows
  differ in level, `only_row`) and `ambiguous` (two levels that only the CSV order or a date-only stamp separates; the
  export logs them and `pipeline validate` prints a WARNING, never a violation) are not in this file; see them with
  `python -m pipeline alerts-report [--iso ISO] [--disease DISEASE] [--conflicts] [--out FILE]`. The `warnings.json`
  `changes.cdc` list uses the same order, one change per key and day.
- Maintainer resolution (#62): when CDC lists two or more levels for one key at the same time, the file order cannot
  be trusted; a maintainer checks the CDC level page and records the level it shows in
  `data/manual/alert_resolutions.json` (`resolutions[]`: `disease` exactly as in the CSV, `iso` alpha-2, optional
  `area_detail` for a sub-national key, `effective` YYYY-MM-DD Taipei day of the tied rows, `level` 0–3, `source_url`
  https on a cdc.gov.tw host, `source_text`, `verified_by`, `verified_at` YYYY-MM-DD not after `common.record_day()`).
  It applies only while it still describes the tie: the key's newest row in effect falls on `effective`, two or more
  rows at that time differ in level, and one has `level`; that row is chosen (`basis: "maintainer_resolution"`,
  `ambiguous: false`; alerts-report shows the record). A newer row, a tie that no longer exists (a withdrawn row) or no
  row with that level makes it stale: ignored, a WARNING in `pipeline validate` and `stale_resolutions` in
  alerts-report, never a violation. A malformed or duplicate entry is a validate violation and is ignored. Current
  records: M痘 DE and ES, 2025-03-05, level 1 (checked 2026-12-20).
- `name_en` is the CSV `areaDesc_EN` cleaned (e.g. `Congo,Democratic Republic of the` → `Democratic Republic of the Congo` via `data/manual/country_names.json` override when present).
- `area_en` for sub-national rows comes from Gemini or `data/manual/areas.json`; fall back to `area_zh`.
- `diseases` contains every disease name appearing in `alerts.json` **and** `epidemics.json`.
- Client validity (#41): pages accept the file only when `util.alertsShapeOk()` passes — a `generated_at` that is a real
  time ([Times](#times)),
  `levels` 1–3, `countries` with two-letter keys, each with an `alerts` array of levels 1–3 and a `max_level` equal to
  its top level (null or 0 when empty), and, when present, `country_count` equal to the number of keys. There is no
  minimum number of countries: a complete file with few or no countries is a real "no notices". Anything else is treated like a failed
  fetch: levels render as "—" / 等級不明 with the CDC level page link, never 0 or "no advisory".
- CDC data time on trip.html (#46/#56): the download time of the CDC source in `meta.json` `sources`; `generated_at` is
  not used as a fallback, and a missing one reads 未知 / unknown (the CSV leaves `cdc_fetched_at` empty and sets
  `cdc_freshness` to `unknown`; see [Trip CSV](#trip-csv)).

## `epidemics.json`

```json
{
  "generated_at": "...",
  "window_start": "2024-10-08",
  "details_dir": "epidemics/",
  "items": [
    {
      "id": "tBYXtWARDQm_4vJR_H_4Hw",
      "date": "2026-10-07",
      "disease_zh": "流行性腮腺炎",
      "disease_en": "Mumps",
      "headline_zh": "美國-流行性腮腺炎",
      "headline_en": "United States – Mumps",
      "summary_zh": "加州聖地牙哥州立大學 9 月累計 14 例，校方提供免費追加劑。",
      "summary_en": "San Diego State University reported 14 cases in September; boosters are being offered.",
      "countries": ["US"],
      "area_zh": "美國",
      "area_en": "USA",
      "url": "https://www.cdc.gov.tw/TravelEpidemic/Detail/...",
      "ai": true,
      "has_full": true
    }
  ],
  "overviews": {
    "CD": { "zh": "近兩年剛果民主共和國…（≤3 句）", "en": "Over the past two years…", "items": 23, "updated": "2026-10-08" }
  }
}
```

Rules:
- `items` sorted by `date` desc, limited to the last **2 years** from run date.
- Same-id corrections (#55, `load.load_epidemics`): a notice CDC republishes under its id replaces the stored one
  (new `content_hash`, so its old translation and the country overviews are no longer used). A change of white space
  only keeps the stored text and hash (not a correction). Two versions of one id in a file: the later `sent` wins, on
  equal times the later `effective`, then the larger content hash, so the choice never depends on row order. A
  stored notice dated inside the file's date range whose id the file no longer has is removed (withdrawn), unless more
  than 20 (or 5 % of that range) are missing at once, which may be a broken download: those are kept and remembered
  (`epidemic_missing`, with the download they were first missed in) and removed once a later successful download
  (another `source_state.fetched_at`; re-loading the same file confirms nothing) still lacks them. Both steps are
  logged and, on GitHub Actions, shown as a warning annotation on the run.
- The full text (`description_zh` / `description_en`) is **not** part of this file (it was 61 % of its size and is only needed when an entry is expanded). `has_full` (boolean) is true when either description is non-empty; the text is lazy-loaded from `<details_dir><KEY>.json` (see below). `details_dir` is always `"epidemics/"`, relative to `epidemics.json`.
- `countries` = split of `ISO3166` by comma, trimmed, upper-cased; empty list for global/regional items. Items whose `areaDesc` starts with `全球` get `countries: []` and `global: true`.
- Chinese punctuation in `summary_zh`, the overviews' `zh`, the full texts and the excerpts is full width (`common.zh_width`, widths only; an English field that repeats the Chinese is written the same way). `headline_zh`, `disease_zh` and `area_zh` stay NFKC: they are names and comma-separated lists.
- When Gemini is unavailable: `headline_en`/`summary_en` (and `description_en` in the details files) = zh text, `summary_zh` = first sentence of description, `ai: false`.
- `overviews` only for countries with ≥ 1 item; generated by Gemini from that country's items (title + summary list), zh & en.
  Its stored `items_hash` is `"v3:" + sha1` over the exact payload the model receives (`export.overview_payload`:
  country names, the number of notices in the two-year window and the newest `OVERVIEW_MAX_NOTICES` (80) notices in
  order, each with date, disease and one-line Chinese summary) plus `id:content_hash` of each of those notices
  (`export.overview_fingerprint`). A notice CDC adds, removes or corrects under the same id, a revised Chinese summary
  or a notice ageing out of the window makes the overview pending again (`gemini.overviews_pending`,
  `import_translations.import_overviews`); English translations of the notices, which the model never sees, do not.
  Older `"v2:"` and `id:content_hash` fingerprints never recorded what the model was given, so such an overview is
  never current (#55 round 5): the country is pending until a new overview is written.
- An overview that is not current is never published: the entry is the fallback built from the CDC notices, with
  `"ai": false, "pending": true`, and its text starts with 「AI 概況更新中…請以下方疾管署公告為準」 / "AI overview being
  updated… rely on the CDC notices below". `pending` appears only with `ai: false`. `pipeline pending` writes
  `overviews/hashes.json` (`{ISO2: {hash, at}}`; `pending --only overviews` rewrites only these inputs), and each
  input entry carries `"v"` (that same fingerprint), which the written overview must copy back (`{ISO2: {zh, en, v}}`).
  `import_overviews` reads hashes.json from `<out>/../hashes.json` (or `--hashes`), refuses to import without it, and
  skips ("changed since pending: ISO …") an overview without `v`, or whose `v`, hashes.json entry and current
  fingerprint are not one and the same (so an overview written from an earlier `pending` input is refused even after a
  later `pending` rewrote hashes.json). An imported overview is dated with the day of `at`: importing the same output
  again changes nothing.
- Held translations (#53): a stored digest translation that fails the fact checks (`factcheck.digest_checks`:
  numbers, months, units, contact details, polarity, obligation / prohibition words, number-to-place attribution) and
  has no review for that exact text in the database table `translation_reviews` is not published: the item shows
  CDC's Chinese with `ai: false`, and the overview payload uses the Chinese (`export.held_translations`). Travel-warning
  translations are held the same way (`mofa.held_translations`). The number rules (`factcheck.translation_number_notes`)
  also cover numbers the English adds, decimals, qualifiers (逾 / 至少 / 近 ↔ more than / at least / nearly), cases ↔
  deaths, 無死亡 ↔ a death count, dates and ordinals; digest summaries (`summary_zh`, `summary_en`) may leave facts out
  and round (逾13萬 for 130,355), but every number they give must come from the notice (`factcheck.summary_notes`).
- Held overviews (#53): a current AI overview whose Chinese or English gives a number that is not in what it was
  written from (`export.overview_source`: the notices' dates, diseases, summaries and CDC text, and the notice count;
  `factcheck.overview_notes`) and has no review (`translation_reviews`, kind `overview`, for that exact zh + en) is
  not published: the entry is the fallback with `"ai": false, "pending": true, "held": true`, its text starting with
  「AI 概況待人工確認…」 / "AI overview held for review…". `held` appears only with `pending: true`. The Gemini job does
  not store such an overview (`ai_failures`, "high-risk check: …"); the routine's import stores it and
  `import_translations review --accept ISO` records the review.

## `sources.json` (per-file sources and licences, #57)

Written last by `export_all` (`pipeline/published.py`; also `python -m pipeline static`) from the data files only, with
the time from `meta.json`, so it is the same on every run. Keys: `generated_at`, `about_zh`, `about_en`,
`degraded` (source ids whose published snapshot is reused), `licences{id: {name_zh, name_en, url}}` (`ogdl`,
`odbl-1.0`, `public-domain`, `apache-2.0`, `unknown`), `sources{id: {name_zh, name_en, url, licence,
redistribution{zh, en}, version{zh, en}, attribution{zh, en}, fetched_at}}` (plus `attempted_at`, `ok`, `degraded` for
cdc, mofa, mac, cwa and tdx) and `files[]`. It is the single provenance list of the site: the mirror's `status.json`
points to it (`"provenance": "data/sources.json"`, and `"provenance_page": "data/sources.html"` for the readable page). Each file entry has `path`, `sources`, `licences`, plus `bytes`,
`sha256`, `data_time`, `entries{rule_zh, rule_en, by_source}` (how each entry maps to a source) and, only when one of
its sources is degraded, `degraded` (those source ids);
directories (`epidemics/`, `travelmed/`) carry `files{name: {bytes, sha256}}` instead, and `arrivals.json` (not in git)
carries `note_zh` / `note_en` and no hash. Licences are only those stated in README / NOTICE; an unknown one is
`"unknown"` (「待查核（見來源網站）」 / "To be confirmed (see source)"): currently mac, flightconnections and who, to
be confirmed by the maintainer. The site's own additions (translations, summaries, names) are a separate source;
the repository's Apache-2.0 licence is never applied to third-party data. `validate.check_published` fails when a data
file is missing from the list, its size or sha256 differs, or it has no source or licence — a new kind of data file
needs an entry in `published.FILES`.

`downloads[]` (#57 r4) lists the files people download from the pages, each `{id, page, file, sources, licences,
note_zh, note_en}`: `trip-csv` (trip.html Export CSV), `poster-png` (slide.html PNGs), `malaria-ics` (malaria.html
calendar file). `sources.html` is the same document as a readable page (both languages, no script), generated from
it by `published.build_sources_page` with every export; validate fails when it differs from sources.json. Every
download control on the site, help.html, README and the no-JavaScript pages link `data/sources.html`
(`pipeline/tests/test_published.py` `test_every_download_control_links_the_sources_list`).

## `static.html` (no-JavaScript page, #60)

Also written by `published.py`, in `web/data/` (so the data-commit guard and the version hash treat it as data). Both
languages, `../m.css` + `../help.css`, a CSP without `script-src`, no script, inline style or event handler. It lists
the data time and CDC / MOFA fetch times, CDC level 3 and 2 destinations with diseases (and area), worldwide entries of
level 2+, MOFA red and orange (marked "some areas" or "MAC"), links to each notice, the official sources, the full site
and the sources list (`sources.html`). `<meta name="safetravel-data-time">` must equal `meta.json` `generated_at` (checked by validate).
The `<noscript>` of index, trip, arrivals, m and help link it.

## `static-brief.html` (no-JavaScript brief, #60)

Also written by `published.py` (`build_brief`) with every export and listed in `sources.json`. Every page's
`<noscript>` shows it in place in an `<iframe class="noscript-brief" src="data/static-brief.html">` (the pages' CSP
allows `frame-src 'self'`), above the link to `static.html`. Both languages, no script (CSP without `script-src`),
`<base target="_top">` so its links open in the whole window. It shows the publish time, the CDC download time and
latest effective date (`meta.json` `sources.alerts.period.to`), the MOFA time (未知 / unknown when not known), one
`role="status"` note per degraded CDC or MOFA source ("疾管署：沿用 M/D HH:MM 的資料（最近一次更新失敗）" /
"Taiwan CDC: showing data from M/D HH:MM (the latest update failed)"), an empty list worded by `published.zero_state`
(#60 r4, the rule of `util.alertsFreshness().trusted`, applied at the build time = `meta.json` `generated_at` by
`published.record_vouches`, #41 r5: `ok` the boolean `true`, times not after the build time + 5 min): `data-none` "目前沒有 / None at present" only for trusted
data, `data-dated` "M/D HH:MM 的資料中沒有…" for reused data with a known time, `data-unknown` "無法判定…" plus the
official link for missing data or an empty unvouched snapshot (counts read "—"); validate rejects a page whose
wording the data cannot support, the CDC level 3 list, the number of level 2
places, the MOFA red list and links to the official pages, `static.html` and `sources.json`. The drill keeps it under
40 KB.

## `epidemics/<KEY>.json`

One file per country key in `web/data/epidemics/`: `<ISO2>.json` for every alpha-2 that appears in any item's `countries`, plus `_global.json` for items whose `countries` is empty (global/regional). Compact JSON, UTF-8, keyed by `epidemics.json` item id:

```json
{
  "tBYXtWARDQm_4vJR_H_4Hw": { "zh": "原文…", "en": "Full translation…",
                              "excerpt": { "zh": ["…剛果民主共和國…"], "en": ["…DR Congo…"] } }
}
```

Rules:
- A file contains **every** item that lists that country (an item with `countries: ["US","AU"]` appears in both `US.json` and `AU.json`; the duplication is intended so the UI fetches one small file per selected country).
- Items with empty `countries` appear only in `_global.json`.
- No file contains an id that is not in `epidemics.json` `items`; every item with `has_full: true` is present in each of its countries' files (or in `_global.json`).
- `zh`/`en` are strings; `en` falls back to the zh text when Gemini is unavailable.
- `excerpt` (optional, only in `<ISO2>.json` files, only for items that list several countries, #58): the passages
  about that country, `{"zh": [segments], "en": [segments]}`. Every segment is a verbatim, non-empty slice of the
  entry's own `zh` / `en` text (never rewritten); `zh` is never empty, `en` may be `[]` when the translation does not
  line up. Checked by `validate.check_excerpt`. m.html shows it on the country card above the whole-notice summary; no
  excerpt → the card shows the multi-country reminder.
- The exporter rewrites the directory every run and deletes any other `*.json` file in it, so countries that drop out of the 2-year window disappear.


## `epidemics-recent.json` (phone page news list)

Written by `pipeline/export.py` (`recent_epidemics`) next to `epidemics.json`: the items of the last 60 days, newest first, **the same objects as in `epidemics.json`** (full text still lazy-loaded from `epidemics/<KEY>.json`). Used by `m.html` so a phone does not download the two-year index.

```json
{ "generated_at": "2026-11-04T12:00:00+08:00", "days": 60, "since": "2026-09-05", "details_dir": "epidemics/",
  "items": [ { "id": "…", "date": "2026-11-03", "…": "same keys as epidemics.json items" } ] }
```

- `since` = run date − `days`; every item's `date` ≥ `since`. Checked by `python -m pipeline validate` (`check_epidemics_recent`): each item must equal the `epidemics.json` item with that id.

## `flights.json`

```json
{
  "date": "2026-10-08",
  "fetched_at": "...",
  "source": "https://www.taoyuan-airport.com/flight_timetable?lang=en",
  "hub": { "iata": "TPE", "name_en": "Taiwan Taoyuan International Airport", "name_zh": "臺灣桃園國際機場", "lat": 25.0777, "lon": 121.233 },
  "routes": [
    { "iata": "NRT", "city_en": "Tokyo (Narita)", "city_zh": "東京(成田)", "country": "JP", "lat": 35.7647, "lon": 140.386,
      "departures": 14, "arrivals": 13, "airlines": ["CI", "BR", "JL"] }
  ],
  "totals": { "departures": 420, "arrivals": 415, "destinations": 98 },
  "hubs": {
    "KHH": {
      "hub": { "iata": "KHH", "name_zh": "高雄國際機場", "name_en": "Kaohsiung International Airport", "short_zh": "高雄",
               "short_en": "Kaohsiung", "lat": 22.5771, "lon": 120.35, "site": "https://www.kia.gov.tw/FLIPLAN.html" },
      "date": "2026-10-08", "fetched_at": "...", "source": "https://tdx.transportdata.tw/api/basic/v2/Air/FIDS/Airport",
      "routes": [ { "iata": "NRT", "...": "same fields as above" } ],
      "totals": { "departures": 40, "arrivals": 41, "destinations": 18, "unmatched": 0 }
    }
  }
}
```

Rules:
- One entry per airport (IATA). `country` from `airports.json`. Entries lacking coordinates are dropped but counted in `totals.unmatched`.
- `hubs` (optional): the international routes of the other Taiwan airports with international flights — `TSA` 松山, `RMQ` 臺中,
  `TNN` 臺南, `KHH` 高雄 (`pipeline/flights.py` `HUBS`), in that order. Same route fields as Taoyuan; domestic routes (to other
  Taiwan airports) are left out. Source: TDX FIDS — one all-airports call (`/FIDS/Airport`) per update, and a per-airport call
  only for a hub missing from it; the airports' own schedule pages are given as `hub.site`. Stored per hub in
  `hub_flights_daily` (same 60 % shrink guard as Taoyuan). A hub without data, or whose latest day is more than 2 days older
  than Taoyuan's, is left out. A hub failure never affects Taoyuan. When TDX answers with no international flights for a
  hub that day (Tainan flies some weekdays only; recorded in `source_state` `flights_<HUB>`), the hub is exported for that
  day with `routes: []` instead of an older day's routes; the menu shows 「今日沒有國際航班」.
- The map draws Taoyuan by default; the menu's 「機場航線」 switches add or remove airports (`?hubs=TPE,KHH` pins them for a kiosk).
- If fetch fails, the previous day's `flights.json` is kept and `meta.sources.flights.ok=false`.

## `world.json`

TopoJSON (`world-atlas` 50m) with `objects.countries`; every geometry has `id` = ISO alpha-2 (string) and `properties.name` (English). Geometries without an alpha-2 keep their numeric id prefixed `n`. Built by `pipeline/build_geo.py` from `world-atlas` + `world-countries` (ccn3 → cca2).

## `world-110m.json`

Same structure and id mapping as `world.json` but built from `world-atlas` `countries-110m` (≈ 106 KB vs 743 KB); used for narrow screens. Built by `pipeline/build_geo.py`.

## `airports.json`

```json
{ "NRT": { "name": "Narita International Airport", "city": "Tokyo", "country": "JP", "lat": 35.7647, "lon": 140.386 } }
```
From OpenFlights `airports.dat`, IATA-keyed, only airports with a 3-letter IATA code. Country converted to alpha-2 via `world-countries`. Airports newer than `airports.dat` (e.g. TFU Chengdu Tianfu) are added from `data/manual/airports_extra.json`, which wins over `airports.dat`; add one there when a route shows up in `totals.unmatched`.

## `countries.json`

```json
{ "JP": { "zh": "日本", "en": "Japan", "lat": 36.2, "lon": 138.25 } }
```
Name lookup for every ISO alpha-2 (zh from `world-countries` `translations.zho`, with `data/manual/country_names.json` override), centroid for label/arc placement.

## `places.json` (search: airports and cities)

Written by `pipeline/places.py` during `export_all` (and re-exported idempotently: an unchanged list keeps its `generated_at`). Used by the search boxes of `index.html` and `trip.html` (`web/js/places.js`), which load it together with `airports.json` the first time a search box is used — never at page load.

```json
{ "version": 1, "generated_at": "2026-11-04T12:00:00+08:00",
  "places": [ { "code": "NGO", "iso": "JP", "zh": "中部", "en": "Chubu Centrair Intl",
                "alias": ["名古屋", "中部國際", "セントレア", "Centrair", "Nagoya"] },
              { "code": "", "iso": "TH", "zh": "曼谷", "en": "Bangkok" } ] }
```

- `code`: IATA airport code, or `""` for a city without one. `iso`: country (alpha-2) the search opens. `zh`: never empty. `en`: may be `""`.
- Airports with a Chinese name, from (first that applies) the TDX airport list (`airports_tdx`), `pipeline/airport_zh.json`, the TPE routes (`flights.json` `city_zh`) and the outbreak route watch (`watch.json`). A name that is just a country's name (TDX calls OVB Novosibirsk "俄羅斯") gives way to another source when there is one; single-airport places keep it (HKG 香港). A "Chinese" name with no Chinese characters (TDX gives none for FKS Fukushima, and repeats English names or ICAO codes for some others, e.g. BTH "Batam") counts as missing everywhere (`flights.json` `city_zh`, `arrivals.json` `from_zh`, `places.json`), so `airport_zh.json` fills it (FKS 福島). A TDX name holding `?` or U+FFFD is garbled — TDX stores letters outside its character set as `?` (IST İstanbul Havalimanı → `?stanbul Havaliman?`, BRQ Brno-Tuřany, a character of SZB's Chinese name) — and counts as missing the same way, also in route rows stored before this check (`flights.clean_name`); the English name then comes from `airports.json` (`Istanbul`). `flights.PREFERRED_ZH` overrides a few Chinese names everywhere (BKK 曼谷, DMK 曼谷廊曼, IST 伊斯坦堡 instead of TDX's 伊斯坦堡新).
- `alias` (optional, airports only): other names the airport answers to in search — the Chinese names of the sources above that lost to `zh` (not a country's name), then the hand-kept list `pipeline/airport_alias.json` (city, nickname, local spelling: NGO → 名古屋, Nagoya, セントレア). No repeats of `code`, `zh` or `en`. An airport with no Chinese name in any source takes the first Chinese name of that list (FKS 福島).
- Cities: the CWA forecast cities (`weather.json`).
- Every other airport is searchable by English name, city and IATA code through `airports.json`; the page also lets an airport answer to the Chinese name of its city when that city is in this file (曼谷 → BKK, DMK). The arrivals board's flight search uses the same names for the origin airport (名古屋 → flights from NGO).
- `python -m pipeline validate` checks it (`check_places`): IATA or empty code, ISO-2 country, non-empty `zh`, `alias` a list of up to 24 short names, no HTML.

## `arrivals.json`

Inbound international passenger flights per Taiwan airport / quarantine checkpoint for the arrivals board. Unlike the files above it is **not** written by `pipeline/export.py`, **not** committed (`.gitignore`), and is published straight to GitHub Pages by `.github/workflows/arrivals.yml` every ~10 minutes (`python -m pipeline arrivals`, built by `pipeline/arrivals.py`). The page must treat it as optional: it can be absent (fresh deployment, no TDX credentials) or older than the other data files.

**The authoritative contract (fields, window, codeshare/checkpoint/status rules, usage counters) is `docs/ARRIVALS.md`.** Summary: `generated_at`, `source` (`tdx` | `tdx-anon`), `endpoint`, `tdx_updated`, `window` (`generated_at − 2 h … + 4 h`), `refresh_minutes` (`{day: 10, night: 30, night_until: 5}`: pages count the data as late after 2 × the interval + 5 min, night before `night_until` o'clock Taipei; age from `tdx_updated`, else `generated_at`; no time at all counts as late), `quota` (call counters carried between runs), `airports` (Taiwan airports with short zh/en names, coordinates, in-window flight count, TPE checkpoints A–D), and `flights` (sorted by best time; times `YYYY-MM-DDTHH:MM+08:00`; origin `lat`/`lon` or `null`). `python -m pipeline validate` checks it when present (`pipeline/validate.py: check_arrivals`).

## `watch.json` (outbreak route watch)

Direct-flight networks of outbreak cities, drawn on the map when switched on in the header menu 「疫區航線」.
Built by `python -m pipeline watch` (also at the end of every `export`) from hand-maintained inputs in
`data/manual/watch/`: one `<id>.json` (hub, titles, reason, source, `as_of`, country-name → ISO map, coordinate
overrides) plus the routes CSV it names (`Country,City_Airport,IATA,Monthly_Flights,City_zh`; the aliases `City`, `Code`,
`Flights_Per_Month` are accepted). A source that states weekly frequencies uses `Weekly_Flights` (alias
`Flights_Per_Week`) instead: `monthly` = weekly × 30 / 7, rounded; a stated monthly figure wins. A route with neither
figure is kept with `"monthly": null`: the source lists the destination **without a frequency**. Extra columns
(e.g. `Reported_Frequency`, the source's own wording) are ignored. Optional `notes` `{IATA: {zh, en}}` flag destinations such as one with a reported
exported case (→ `note_zh` / `note_en` on that route, drawn with a red warning ring). No timestamp, so the
file only changes when the inputs do.

```json
{ "sets": [ {
  "id": "irkutsk", "hub_zh": "伊爾庫次克", "hub_en": "Irkutsk",
  "title_zh": "…", "title_en": "…", "reason_zh": "未確認疫情:一名實驗室人員死於原因未明肺炎;…", "reason_en": "Not a confirmed outbreak: one laboratory worker died of pneumonia of undetermined cause; …",
  "source_zh": "FlightConnections（…）", "source_en": "FlightConnections (…)", "source_url": "https://www.flightconnections.com/", "as_of": "2026-10",
  "outbreak_source_zh": "WHO 疾病爆發新聞 DON620（…）", "outbreak_source_en": "WHO Disease Outbreak News DON620 (…)",
  "outbreak_url": "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON620",
  "outbreak_as_of": "2026-10-10", "review_by": "2027-01-31",
  "status": "historical", "owner_zh": "OASIS", "owner_en": "OASIS", "reviewed_by": "", "reviewed_on": "",
  "hub": { "iata": "IKT", "country": "RU", "lat": 52.268, "lon": 104.389 },
  "routes": [ { "iata": "OVB", "city_en": "Novosibirsk", "city_zh": "新西伯利亞", "country": "RU",
                "lat": 55.0126, "lon": 82.6507, "monthly": 176 } ],          // monthly: integer, or null = frequency not stated
  "totals": { "destinations": 51, "monthly": 1568, "countries": 7 }          // + "monthly_unknown": n when n routes have null
} ] }
```

Route lists come from FlightConnections (<https://www.flightconnections.com/>; `kinshasa`, `irkutsk`) or from a
report compiled for the set (`urumqi`: 新疆機場與直飛航線報告, data date 2026-12-21, no `source_url`); `source_zh` /
`source_en` say which, what the list covers and how its figures were derived. `source_url` (optional, https only;
the page links flightconnections.com only) is shown as a link in the menu. The outbreak itself has its own source, kept apart from the route source:
`outbreak_source_zh` / `outbreak_source_en`, `outbreak_url` (https only; the page links who.int and cdc.gov.tw
only), `outbreak_as_of` and `review_by` (YYYY-MM-DD, Asia/Taipei, or ""; same names in `data/manual/watch/<id>.json`;
a bad date becomes "" and a missing `review_by` is logged). The menu shows "Outbreak source: …" with its date, or
"Outbreak source not given"; after `review_by` (or without one) the reason is tagged "Needs review" and the map
label and legend show "Outbreak info needs review" instead of the reason (map label and legend show only the text
before `；` / `;`).

**Confirmation and review (#51).** Each set carries `status` (`confirmed` | `unconfirmed` | `historical`), `owner_zh` /
`owner_en` (who keeps it up to date; "" = not assigned), `reviewed_by` and `reviewed_on` (YYYY-MM-DD; "" = not
reviewed), same names in `data/manual/watch/<id>.json`. A set is **current** (`watch.js standing()`) only when `status`
is `confirmed`, `reviewed_by` is not empty, `reviewed_on` is on or before today (Asia/Taipei) and today is not past
`review_by`; an owner is not required to draw it. A set that is `unreviewed`, `unconfirmed` or `expired` is never
drawn (also not from `?watch=` or a remembered setting, which only open the menu), its switch is disabled and the
menu lists it under 「不列為現況（未確認、待審查或待複核）」 with its tag and note. A `historical` set is the **archive**
of an event that is over: listed under 「歷史事件（已結束，可開啟回顧）」, off by default, and drawn only on request (its
menu switch or a `?watch=<id>` link), in grey, with 「歷史事件（非現況）」 on the hub label and in the legend. It is never
written to localStorage, and an id remembered from when the event was current is dropped on load, so a reload always
returns to "off". It needs no reviewer and has no expiry. To archive an event, set its `status` to `historical`. The page
re-checks every 60 s, at Taipei midnight and when the tab becomes visible. `python -m pipeline validate` (`check_watch`)
fails on a bad `status`, a `reviewed_on` in the future (Taipei day, or the `SAFETRAVEL_NOW` day when later), a
`reviewed_on` after `review_by`, or one of `reviewed_by` / `reviewed_on` without the other; it warns about a missing
status, a confirmed set that is not reviewed, a set without owner and a set past `review_by`. Now: `kinshasa` is
confirmed, owner OASIS, reviewed by YL on 2026-12-19, review by 2027-01-31 (current, drawn); `irkutsk` is
`historical` (WHO DON620: never a confirmed outbreak, and over), owner OASIS (archive: opened on request); `urumqi`
(WHO DON638, 2026-12-20: three laboratory-confirmed MERS cases, one death, in Urumqi; source undetermined) is
`confirmed`, owner OASIS, reviewed by YL on 2026-12-21, review by 2027-01-20 (current, drawn).

**`urumqi` routes.** There is no direct flight between Xinjiang and Taiwan, so the set has two parts: the 18 direct
international / Hong Kong destinations from URC the report marks 營運中 (not the ones it marks 目前無直飛, 待確認 or
經停), with `monthly` converted from the report's weekly frequency (the lower bound where it gives a range or "N
days a week"); and the mainland airports of the 15 cross-strait scheduled points the report names as transfer
points for Taiwan, plus Xi'an, with `monthly: null` because the report takes them from public destination tables
without a frequency. Other mainland and intra-Xinjiang destinations are not listed.

**Routes without a stated frequency** (`monthly: null`). `null` is not `0` (`0` = listed, no scheduled flights now,
drawn faint). A `null` route is sorted after all others, is not in `totals.monthly`, and is counted in
`totals.monthly_unknown` (the key is present only when the count is above 0). The page never shows it as 0 flights:
it is drawn with a fixed width and a hollow dot, its tooltip says 「來源未列班次」, the menu lists
it under 「來源未列班次的航點」 with a note that these are not in the monthly total, a country whose routes all lack a
figure shows 「—」, and the legend adds 「空心航點：來源未列班次（線寬不代表班次）」. `check_watch` accepts `null`, rejects a
negative figure and checks both totals.
Rules: `routes` sorted by `monthly` desc (routes listed with `monthly: 0` are kept and drawn faint; `null` last); coordinates from `airports.json`, else the set's `coords` override
(`[lat, lon]`); a route without coordinates is dropped with a warning. To add or retire a watch, add/remove the
`<id>.json` + CSV pair (or set `"enabled": false`) and run `python -m pipeline watch`. Deep link: `?watch=<id>` (e.g. `?watch=kinshasa`).


## Trip CSV

The "all destinations" export of trip.html (`web/js/trip-csv.js`, #46), built in the browser from `warnings.json`,
`alerts.json` and `meta.json`; tested by `node tests/trip-csv.test.mjs` (run before each deploy). The same data
exported from the Chinese and the English page gives the same bytes. File name `safetravel-destinations-<date>.csv`
(export day, Taipei), with `-cdc-stale` / `-cdc-unknown` before `.csv` when `cdc_freshness` is not `current` (#46, #56).

- UTF-8 with BOM, CRLF, every cell quoted, cells separated by `,`; lists inside a cell joined with `;` in data order;
  rows sorted by ISO code; only the rows the table currently shows. A cell starting with `=`, `+`, `-`, `@`, tab or CR
  gets a leading `'` (formula guard).
- One header row of fixed ASCII names (`CSV_COLUMNS`); `schema_version` (first column of every row) is
  `safetravel-trip-csv/3` and changes whenever names or order change.
- Machine columns: `schema_version`, `iso2`, `name_zh`, `name_en`, `region`; MOFA / MAC: `mofa_status`, `mofa_reason`,
  `mofa_source` (`mofa` | `mac`), `mofa_level` (0–4, empty when only some areas are rated), `mofa_level_max`,
  `mofa_scope` (`national` | `areas_only`), `mofa_updated` (YYYY-MM-DD), `mofa_url`, `mofa_source_checked_at`; Taiwan
  CDC: `cdc_status`, `cdc_reason`, `cdc_freshness`, `cdc_level_max`, `cdc_level_national`, `cdc_level_area_max`,
  `cdc_level_global_background`, `cdc_max_scope` (`national`, `area`, `global`, `;`-joined), `cdc_effective` (earliest
  effective date of the top-level rows), `cdc_diseases_national`, `cdc_diseases_area`, `cdc_diseases_global`,
  `cdc_fetched_at`, `cdc_attempted_at` (ISO 8601, +08:00), `cdc_source_url`.
- Label columns (both languages whatever the page language): `region_zh`, `region_en`, `mofa_level_zh`,
  `mofa_level_en`, `cdc_level_max_zh`, `cdc_level_max_en`, `cdc_diseases_en`, `mofa_status_zh`, `mofa_status_en`,
  `cdc_status_zh`, `cdc_status_en`.
- Added at the end in schema 3 (#62): `cdc_global_basis` — empty when the place has no `global` row,
  `cdc_website_worldwide` (Taiwan CDC's website lists the notice as worldwide) or `cdc_website_worldwide_unlisted`
  (the same, and the place is not in CDC's country-by-country list: its row carries `unlisted: true`), with the labels
  `cdc_global_basis_zh` / `cdc_global_basis_en`.
- `*_status`: `ok`, `not_listed` (file read, no entry: a CDC level 0 is a true zero, current or — with
  `cdc_freshness` `stale` — of the last successful download), `unavailable` (the file could not be used: level cells
  empty, never 0) or `unknown` (#41 r6: the file has no entry for the place, but its download record
  shows no successful download — for CDC `cdc_freshness` `unknown`: level and level-label cells empty, never 0). With
  `cdc_freshness` `unknown`, a 0 in `cdc_level_national` / `cdc_level_area_max` / `cdc_level_global_background` of a
  listed place is left empty too (no row for that scope is no evidence of none). `*_reason`: `warnings_load_failed`, `warnings_malformed`, `alerts_load_failed`,
  `alerts_malformed`, `refresh_failed`, `fetch_too_old`, `fetch_time_unknown`, `meta_unavailable`,
  `fetch_time_future`, `download_unconfirmed` (#41 r5), `mac_entry_missing` (MOFA columns only, round 8: CN / HK / MO
  are rated by the Mainland Affairs Council alone; without their entry of source `mac` the row is `mofa_status`
  `unknown`, `mofa_source` `mac`, level, scope, URL and `mofa_source_checked_at` empty — MOFA's list and download
  record say nothing about them. Its label reads "cannot be determined: no entry in the Mainland Affairs Council data").
- MOFA columns of a place without an entry in `warnings.json` (`trip-csv.mofaListing`, the rule of the quick-check
  page, `util.mofaAbsence`): judged at the moment of export by the file's own record `sources.mofa`, which must fit
  the file's `generated_at` (5 min tolerance). `mofa_status` `not_listed` when a successful download is on record:
  `mofa_reason` empty when it is the latest and under 26 h old, `refresh_failed` (`ok` false: the kept list is the
  last successful download) or `fetch_too_old` (26 h old or more). `unknown` when no successful download can be
  confirmed, with the reason in the order of `cdc_freshness`: `fetch_time_future`, `fetch_time_unknown` (no record, no
  readable `fetched_at`), `download_unconfirmed` (`ok` not a boolean, a record later than its file, a file without a
  readable `generated_at`); an empty `countries` under a record that is not current is `unknown` too.
  `mofa_source_checked_at` holds the `fetched_at` of that record when it is a readable time, else nothing; the level,
  scope, source and URL cells of such a row are always empty. A place WITH an entry is not affected: `ok`, the level
  the file gives, `mofa_reason` empty. The file name carries no MOFA suffix.
- `cdc_freshness` from `meta.json` `sources.alerts` (else `alerts.json` `source`, like the pages, #41 r6), judged at
  the moment of export (not when the page loaded its data): `current`; `stale` when `ok` is false or `degraded` is true (the last good download is kept, e.g. a failed or
  rolled-back download; reason `refresh_failed`) or the last successful download is 26 h old or more
  (`util.ALERTS_STALE_HOURS`, the same rule as the page's CDC stamp; reason `fetch_too_old`); `unknown` when there is
  no readable `fetched_at` (time cells empty, never `generated_at`), when a download or attempt time is later than the
  export moment + 5 min (reason `fetch_time_future`), or when the record does not otherwise confirm the download (`ok`
  not the boolean `true`, an unreadable `attempted_at`, a `fetched_at` long after `attempted_at`; reason
  `download_unconfirmed`) — `util.cdcRecordCheck`, #41 r5. Order (#41 r6): future, no readable `fetched_at`, a record
  that does not show any successful download (`ok` not a boolean, `degraded` not a boolean, inconsistent times:
  `download_unconfirmed`, also when it is old or marked reused), then `refresh_failed`, then `fetch_too_old`. Only
  `current` leaves the file name without a suffix. The record judged is the one `util.alertsRecord` picks: when
  `meta.json` `sources.alerts` and `alerts.json` `source` differ, the one that vouches for less, with `degraded`
  read by `util.degradedLists` (round 8) — a degradation marked in only one of the two files is never `current`.
  `cdc_source_url` is `meta.json`'s URL whichever copy decides (`alerts.json` `source` has none).
- Times and dates in the file (#46 r7): a download or attempt time that is not a real moment ([Times](#times): 02-30,
  24:00, an offset outside −12:00…+14:00) is not readable — `cdc_fetched_at` / `cdc_attempted_at` / `mofa_source_checked_at`
  stay empty and it is never converted into another moment (`fetch_time_unknown`, or `download_unconfirmed` when only the
  attempt time is odd). The record used is the one that describes the `alerts.json` being exported
  (`util.alertsRecord`): `meta.json` `sources.alerts` when that file's `generated_at` is not earlier than the record's
  `fetched_at` (5 min tolerance), else `alerts.json` `source` under the same condition; when neither fits, the status of
  a place without a row is `unknown` (`download_unconfirmed`, or `fetch_time_future`). Date cells (`cdc_effective`,
  `mofa_updated`, a MAC `confirmed` day) hold a day the calendar has, or nothing.
- With no row carrying `global: true` (see `alerts.json`), `cdc_level_global_background` is 0,
  `cdc_diseases_global` and `cdc_global_basis` empty for every listed country. A place that has only an `unlisted`
  item has `cdc_status` `ok`, `cdc_max_scope` `global` and `cdc_global_basis` `cdc_website_worldwide_unlisted`.

## `slides.json` temporary measures

Posters for temporary border measures (template `alert`) carry `until` (YYYY-MM-DD, Taiwan time) and a `measure`
object `{bulletin_url, bulletin_date, verified_by, verified_on, _note}`; see [SLIDES.md](SLIDES.md). `bulletin_url`
must be https on cdc.gov.tw. validate fails on an active alert poster without `measure`, missing or unknown keys, no
`until`, a bad `bulletin_url` or date, `verified_on` in the future or before `bulletin_date`, `verified_on` without
`verified_by`, or `bulletin_date` after `until`; it warns while `bulletin_date`, `verified_by` or `verified_on` are
empty. The two Ebola posters have the bulletin link and `until` 2027-02-26; their bulletin date, checker and check day
are to be filled in by the maintainer.

## `weather.json` (world-city forecast)

Central Weather Administration open data **F-C0032-007 全球都市天氣預報**: 80 cities, 7 daily forecasts each. Built by
`pipeline/weather.py` from `data/raw/cwa/F-C0032-007.json` (file API, JSON). `update-data.yml` downloads it twice a day with
the `CWA` repository secret (env `CWA_API_KEY`; the key is sent in the `Authorization` header, never in the URL, and masked in every logged error); without
a key, or when the download does not parse with ≥ 50 cities, the previous raw file is kept and re-exported. The dataset is
Chinese only: English names, ISO country and coordinates come from `data/manual/cwa_cities.json` (keyed by `StationID`, a WMO
station number); stations missing there are still exported (empty `name_en`, `iso: null`) and listed under `unmapped`.

```json
{
  "generated_at": "2026-10-30T16:20:00+08:00",
  "source": { "dataset": "F-C0032-007", "url": "https://opendata.cwa.gov.tw/dataset/forecast/F-C0032-007",
              "issued": "2026-10-30T08:00:00+08:00", "fetched_at": "…", "ok": true },
  "regions": [ { "id": "asia", "zh": "亞洲、大洋洲", "en": "Asia & Oceania" }, … ],
  "days": [ "2026-10-31", …7 ],
  "cities": [
    { "id": "47662", "name_zh": "東京", "name_en": "Tokyo", "iso": "JP", "region": "asia", "lat": 35.69, "lon": 139.69,
      "days": [ { "date": "2026-10-31", "wx_zh": "多雲", "wx_en": "Cloudy", "code": "04", "icon": "cloud", "max": 24, "min": 14 }, … ] }
  ],
  "unmapped": []
}
```

- `regions` keep CWA's own grouping and order (CWA lists e.g. Moscow and Istanbul under 亞洲、大洋洲).
- `days[].date` is the Taiwan calendar date (UTC+8) of the 24-hour period CWA forecasts, not the city's local date.
- `icon` ∈ `sun, partly, cloud, overcast, rain, showers, thunder, snow, sleet, fog`, derived from the Chinese phrase
  (thunder > snow/sleet > showers > rain > fog > sun/partly > overcast > cloud) so new CWA codes still get an icon; `wx_en`
  comes from a phrase table in `weather.py`, falling back to the icon's name. `max`/`min` are integer °C or `null`.

## `travelmed.json` (travel prescription and travel medicine clinics)

Built by `pipeline/travelmed.py` from Taiwan CDC's three travel medicine CSVs (`data/raw/travelmed/`, uploaded by hand)
and the per-country web pages (`data/raw/travelmed/pages/`); see `docs/TRAVELMED.md`. Absent until the CSVs exist.

```json
{
  "generated_at": "2026-11-05T22:00:00+08:00",
  "updated": "2026-11-05",                       // date the three CSVs last changed (SHA-1 in "sha")
  "sha": "…",
  "sources": { "clinics": "https://od.cdc.gov.tw/quarantine/TMClinicsList.csv", "hours": "…", "prescription": "…" },
  "terms": [ { "zh": "登革熱", "en": "Dengue fever" },
             { "zh": "蜱媒腦炎(北海道南部有少數通報病例)", "en": "Tick-borne encephalitis (a few cases reported in southern Hokkaido)", "base": "蜱媒腦炎" },
             { "zh": "正確使用防蚊蟲劑", "en": "Use insect repellent correctly." }, … ],
  "vaccines": { "日本腦炎疫苗": { "zh": "日本腦炎疫苗", "en": "Japanese encephalitis vaccine", "for": ["日本腦炎"] }, … },
  "countries": {
    "TH": { "zh": "泰國", "en": "Thailand",
            "vax": ["日本腦炎疫苗", "黃熱病疫苗", …],                   // keys of "vaccines", CDC order
            "dis": { "vector": [27, 0, …], "food": [5, 6], "contact": [9, 37], "other": [22] },   // indexes into terms
            "adv": { "bites": [2, 3, …], "food": [7, 8], "animals": [10, …], "water": [14, 15, 16], "other": [23, 24, 25] },
            "page": "2026-11-05",                                       // only when travelmed/TH.json exists: date checked
            "subs": [ { "zh": "葡屬亞速群島", "en": "Azores", "vax": …, "dis": …, "adv": … } ] }   // only for split countries
  },
  "unmapped": [],
  "cities": [ { "zh": "基隆市", "en": "Keelung City" }, … ],      // north → south, cities with a clinic
  "clinics": [
    { "id": "401180014", "name": "國立臺灣大學醫學院附設醫院", "name_en": "National Taiwan University Hospital",
      "city": "臺北市", "zip": "100229", "addr": "臺北市中正區常德街1號", "lat": 25.041616, "lon": 121.517194,
      "dept": "家庭醫學科第10診(旅遊醫學特別門診)", "dept_en": "Family Medicine, room 10 (travel medicine clinic)",
      "tel": "(02)23123456", "url": "http://www.ntuh.gov.tw/ntuh_chinese.aspx", "since": "2008-01-01", "mpox": true,
      "hours": ["110", "110", "110", "110", "110", "000", "000"] }   // Mon..Sun × morning/afternoon/evening, null if unknown
  ]
}
```

- `dis` groups: `vector` (蟲媒傳染), `food` (食物或飲水傳染), `contact` (接觸傳染), `other`. `adv` groups: `bites`
  (預防蚊蟲叮咬), `food` (注意飲食安全), `animals` (避免接觸動物), `water` (感染血吸蟲風險), `other` (其他類).
- `en` equals `zh` when no translation is known (logged). `name_en` / `dept_en` may be `""`.
- `url` is http or https. CDC's list gives most hospital sites as `http://`; the data update tries each over https
  (`travelmed.probe_https`: same address, 200, valid certificate, no redirect back to http) and exports the https
  address where that works. Answers are cached in `data/raw/travelmed/https_probe.json` (rechecked after 30 days,
  failures after 7; a working one is dropped only after 3 failed checks in a row). `trip.html` marks the links that
  are still http as “not encrypted”. `lat`/`lon` may be `null`.

## `travelmed/<ISO>.json` (travel prescription page text)

One file per country whose CDC web page has been read (`countries[ISO].page` in `travelmed.json`); loaded when its card opens.

```json
{
  "iso": "TH", "cid": "498", "zh": "泰國", "en": "Thailand", "checked": "2026-11-05",
  "url": "https://www.cdc.gov.tw/Internationaltravel/Index/ZkNLTkRxQ0NyQmc5Rk50dmZZZlI2Zz09",
  "page": {
    "sections": {
      "before":   [ { "t": "孩童和成人的免疫狀態不同…", "d": 1, "k": "建議諮詢旅醫門診", "g": "infants" }, … ],
      "vaccines": [ { "t": "大部分疫苗接種後需要2週才會產生足夠保護力…" } ],
      "diseases": [ { "t": "預防蚊蟲叮咬", "h": 1 }, { "t": "日本腦炎、瘧疾…", "k": "重要流行疾病" }, { "t": "…", "d": 2 }, … ],
      "during":   [ … ], "after": [ … ]
    },
    "vaccines": [ { "name": "黃熱病疫苗", "lines": [ { "k": "入境預防接種規定", "t": "…" }, { "t": "…", "g": "pregnancy" }, … ] } ],
    "hotline": [ { "where": "", "tel": "+66-81-666-4006" } ]     // Taiwan missions' emergency lines; Vietnam: 河內, 胡志明市
  },
  "subs": [ { "cid": "…", "zh": "葡屬亞速群島", "en": "Azores", "checked": "…", "page": { … } } ]
}
```

- A line: `t` plain text (never HTML); optional `d` list depth 1–4, `h` 1 = sub-heading, `k` bold label shown before `t`,
  `g` traveller group ∈ `infants, pregnancy, chronic, immuno, longstay, aid` (shown only when the traveller picks it),
  `e` / `ke` unofficial English of `t` / `k` (plain text, no Chinese; from `data/manual/travelmed_lines_en.json`,
  absent when that text has no translation yet). A hotline entry may carry `we`, the English of `where`.
- Section keys ∈ `before, vaccines, diseases, during, after`; any may be missing. `hotline` may be empty (no Taiwan
  mission there); `where` names the mission's city when there are several, else `""`.

## `malaria.json` (malaria prophylaxis calculator, draft)

Built with `travelmed.json` (`pipeline/travelmed.py build_malaria`); one entry per `travelmed.json` country.

```json
{
  "generated_at": "…",
  "source": "https://www.cdc.gov.tw/Category/ListContent/YipvR33b32K-dsMI2eIrIg?uaid=ZSgu_4NoQ7NTp0zZ-HC8rg",
  "countries": {
    "KE": { "zh": "肯亞", "en": "Kenya", "risk": "drug",
            "lines": [ { "t": "全境海拔2500公尺以下地區均有感染風險…" }, { "t": "氯奎寧(chloroquine)", "d": 1, "k": "瘧原蟲抗藥性" } ],
            "groups": { "pregnancy": [ { "t": "…", "d": 1 } ], "infants": […], "immuno": […], "longstay": […] },
            "mef_resistant": false,
            "subs": [ … ] }                       // only for countries CDC splits (same keys, no "subs")
  }
}
```

- Optional `who` (from `data/manual/who_malaria_2024.json`): `{ "source": { "title", "publisher", "via", "image", "year" },
  "categories": { "endemic": [ISO…], "certified": […], "zero3y": […], "na": […] }, "exclude": ["TW", "HK", "MO"],
  "verify": […], "notes": { ISO: text } }` — WHO's 2024 malaria status per country (any country not listed: no malaria);
  `image` must be the cdc.gov.tw copy of the WHO map.
- `risk` ∈ `drug` (CDC asks a doctor to assess preventive medicine), `bites` (mosquito protection only), `none`
  (no risk / eradicated / no malaria row), `unknown` (the CSV lists a malaria row but the page text is missing).
- `lines` / `groups`: lines as in `travelmed/<ISO>.json` (`groups` keyed by traveller group, without `g`).

