# Inbound flights for quarantine stations (入境航班 · 檢疫站)

Floating board on the map listing passenger flights that **arrive within ±60 minutes of now** at a chosen Taiwan
airport and quarantine checkpoint, with the origin country's CDC advisory level, so airport quarantine officers can
prepare for passengers from that place. Off by default; opened with a header toggle or a station deep link.

## Source: TDX FIDS arrivals

Verified from the TDX Air swagger (`eb87998f-…`, probe run 2026-10-14):

| operationId | Path | Anonymous |
|---|---|---|
| `AirApi_Arrival_2013` | `GET /v2/Air/FIDS/Airport/Arrival` — all airports | **401 "Valid API Key Required"** |
| `AirApi_Arrival_2013_1` | `GET /v2/Air/FIDS/Airport/Arrival/{IATA}` — one airport | works (small daily quota per IP) |

Query options on both: `IsCargo`, `$select`, `$filter`, `$orderby`, `$top`, `$skip`, `$format`.
Response: flat JSON list of `FIDSArrival` rows covering yesterday/today/tomorrow (TPE ≈ 700 rows/day incl. codeshares):

`FlightDate, FlightNumber (digits only), AirlineID, DepartureAirportID, ArrivalAirportID, ScheduleArrivalTime,
EstimatedArrivalTime, ActualArrivalTime (local Asia/Taipei, "YYYY-MM-DDTHH:MM", no offset), ArrivalRemark
("已到ARRIVED", "準時ON TIME", "延遲DELAY", "時間更改SCHEDULE CHANGE", "取消CANCELLED", …), ArrivalRemarkEn,
Terminal ("1"/"2"), Gate (" A8", "B1R", "D12"; leading spaces; missing on remote stands), Apron, CodeShare,
IsCargo, AcType (only on the operating carrier's row), BaggageClaim, UpdateTime`.
`AirRouteType` exists in the schema but is not populated by CAA/TPE FIDS.

Taoyuan gates → quarantine checkpoints: **T1 = A, B; T2 = C, D** (first letter of the gate) — unless the bags are
claimed in the other terminal. TDX `Terminal` is the **baggage-claim** terminal (CI 792 at gate D2 shows `Terminal`
"1"), and passengers then cross over and pass that terminal's nearest checkpoint: **T1 claim: C gates → B, D gates →
A; T2 claim: A gates → D, B gates → C** (rule from the airport quarantine station; in a week of December 2026 data
about one Taoyuan arrival in eight claimed in the other terminal).

## Call budget

Free TDX plan: **4,500 calls / month** (≈ 145 / day ≈ 6 / hour). The OAuth token endpoint has its own limit
(20 / min / IP) and does not count against the API quota.

| Consumer | Calls |
|---|---|
| `update-data.yml` (2 runs/day × FIDS TPE + Airport list) | ≤ 4 / day ≈ 124 / month |
| `arrivals.yml` day 05:00–23:59 Taipei, every 10 min | 19 h × 6 = 114 / day |
| `arrivals.yml` night 00:00–04:59 Taipei, every 30 min | 5 h × 2 = 10 / day |
| **Total** (31-day month) | ≈ 3,968 — leaves ≈ 530 (12 %) for manual runs / retries |

Each arrivals run makes **one** call: `/FIDS/Airport/Arrival?IsCargo=false` (all airports) with the API key;
only if that fails, one fallback call to `/FIDS/Airport/Arrival/TPE`. Without a key (secrets not set) scheduled runs
do nothing; a manual run may call `/Arrival/TPE` anonymously for testing.

### Guard (decides whether a run may call TDX — costs no quota)

The previous `arrivals.json` is read from the live site (`<pages_url>/data/arrivals.json`), which carries the
usage counters. A run calls TDX only if **all** hold:

1. age of the published data ≥ 7 min (05:00–23:59 Taipei) or ≥ 25 min (00:00–04:59) — with a trigger every 10 min
   this gives one call per trigger by day and one per three triggers at night, even when a run queued for the Pages lock;
2. `calls_month < cap` (`vars.ARRIVALS_MONTHLY_CAP`, default **4200**);
3. `calls_day < min(130, floor((cap − calls_month_before_today) / days_left_in_month_incl_today))` — self-balancing
   when a month runs hot.

Otherwise the run ends without deploying. Extra triggers (double dispatches, manual clicks) are
therefore harmless to the quota.

## Triggering: external scheduler (GitHub cron is not usable here)

Measured on this repo (Oct 2026): scheduled runs start **4.5–8.5 h late** (`17 3,13 * * *` ran at 17:52–18:54 and
01:52–05:45 Taipei), while `workflow_dispatch` runs start within seconds. So:

- **Primary:** an external cron (e.g. cron-job.org, free) sends `POST /repos/ancientsky/safetravel/actions/workflows/arrivals.yml/dispatches`
  `{"ref":"main"}` every 10 min, authenticated with a fine-grained PAT limited to this repository with
  **Actions: Read and write** only. The same service can dispatch `update-data.yml` at 11:17 / 21:17 Taipei to fix
  the late daily refresh. Setup steps: `docs/ARRIVALS_SETUP.md`.
- No in-repo `schedule:` in either workflow (removed 2026-10-14: it only produced late duplicate runs).

## Publishing

`web/data/arrivals.json` is **not committed** (`.gitignore`); it is published straight to GitHub Pages:

- `arrivals.yml` has two jobs. `guard` (no Pages lock, no TDX call) reads the live counters and stops most triggers.
  `publish` (`concurrency: pages`, no cancel) re-reads the counters **under the lock** and re-runs the guard — two
  queued runs can never both spend a call — then fetches, validates, uploads `web/` from a fresh checkout of `main`
  and deploys. The live file is read by `.github/scripts/prev-arrivals.sh`: HTTP 200 + valid JSON or 404 (first run)
  continue; any other outcome skips the run rather than restarting the counters at zero.
- Every other Pages deploy (`deploy-pages.yml`, the deploy job of `update-data.yml`) first copies the live
  `data/arrivals.json` into `web/data/` (no TDX call), so a code or data deploy never drops the board.
- `refresh.js` (page auto-reload) watches `meta.json` only, so the 10-minute arrivals deploys never reload the page.
  The board polls `arrivals.json` itself (every 60 s while open, cache-busting query string).

## `arrivals.json` (contract)

```json
{
  "generated_at": "2026-10-14T18:40:12+08:00",
  "source": "tdx",
  "endpoint": "https://tdx.transportdata.tw/api/basic/v2/Air/FIDS/Airport/Arrival",
  "tdx_updated": "2026-10-14T18:39:58+08:00",
  "window": { "from": "2026-10-14T16:40:00+08:00", "to": "2026-10-14T22:40:00+08:00" },
  "refresh_minutes": { "day": 10, "night": 30, "night_until": 5 },
  "quota": { "month": "2026-10", "calls_month": 1234, "cap_month": 4200, "day": "2026-10-14", "calls_day": 57 },
  "airports": {
    "TPE": { "name_zh": "桃園", "name_en": "Taoyuan", "lat": 25.0777, "lon": 121.233, "flights": 41,
             "checkpoints": [ {"id": "A", "terminal": "1"}, {"id": "B", "terminal": "1"},
                              {"id": "C", "terminal": "2"}, {"id": "D", "terminal": "2"} ] },
    "TSA": { "name_zh": "松山", "name_en": "Songshan", "lat": 25.0694, "lon": 121.5525, "flights": 6, "checkpoints": [] }
  },
  "flights": [
    {
      "id": "TPE|NRT|2026-10-14T18:05",
      "airport": "TPE",
      "flight": "CI 101", "airline": "CI", "codeshares": ["BR 2101"],
      "from": "NRT", "from_zh": "東京成田", "from_en": "Tokyo Narita", "country": "JP", "lat": 35.7647, "lon": 140.386,
      "terminal": "1", "gate": "A5", "checkpoint": "A", "apron": "", "carousel": "04",
      "scheduled": "2026-10-14T18:05+08:00", "estimated": "2026-10-14T18:21+08:00", "actual": null,
      "status": "delayed", "status_zh": "延遲", "status_en": "DELAY",
      "aircraft": "A350-900"
    }
  ]
}
```

Rules:
- `generated_at` = run time; `window` = `generated_at − 2 h … + 4 h` (the browser shows now ± 60 min, so a board
  that missed a few refreshes still has data). A flight is in the window when its best time
  (`actual` ‖ `estimated` ‖ `scheduled`; cancelled flights: `scheduled`) is inside it.
- `refresh_minutes`: how often this file is rebuilt (`day`, `night` in whole minutes; `night_until` = the Taipei hour
  the night cadence ends). The board calls the snapshot out of date after twice that interval + 5 min. Each interval
  must be 1–180 (`validate.ARR_REFRESH_MAX`, `arrivals.js REFRESH_MAX_MIN`, the mirror's `ARR_REFRESH_MAX`): the
  validator refuses anything else, and the board falls back to 10 min rather than believe it, so a file that claims
  "every 99999 minutes" cannot keep an old snapshot looking current (#49).
- Only passenger flights from **outside Taiwan** (origin country ≠ `TW`; HK/MO/CN count as outside). Origin country
  from `web/data/airports.json`, else the TDX airport list in SQLite (`airports_tdx`), else `""` (kept).
- `lat` / `lon`: origin airport coordinates from `airports.json` (4 decimals), `null` when unknown — the map draws
  arcs from them without downloading the 621 KB airports file.
- Codeshares collapse into one physical flight per (airport, origin, scheduled time): the operating carrier is the row
  with `AcType`, else the lowest flight number; the others go to `codeshares` (sorted). `flight` = `"<AirlineID> <FlightNumber>"`.
- `gate`: trimmed. `checkpoint`: for TPE (`arrivals.tpe_checkpoint`), the gate's first letter when it is A–D, moved
  to the other terminal's checkpoint when `terminal` (the baggage-claim terminal) is the other one (T1: C → B, D → A;
  T2: A → D, B → C); `null` without an A–D gate (remote stand / not yet assigned — the UI shows it under every
  checkpoint of its terminal). Other airports: `null` and `checkpoints: []`.
- `carousel` (optional; files published before it existed lack it): baggage-claim carousel from TDX `BaggageClaim`
  (operating row first, else a codeshare row), whitespace removed, `[0-9A-Z-]{1,4}` (e.g. `"04"`), else `""`.
  TPE assigns it before landing for (nearly) every passenger arrival (T1 01–07, T2 01–08); no extra API call.
  The board and the quick check show it under the gate (`arrivals.js` `beltOf()`; not for cancelled flights). An empty
  value on a TPE flight reads 「轉盤 未公布」 / "Belt TBA": TDX leaves 0–3 of about 1,000 flights blank, mostly extra or
  retimed ones, and fills them in later. The other airports' rows never carry `BaggageClaim`, so nothing is shown there. `www.taoyuan-airport.com`'s own flight API is not
  used: it sits behind a Cloudflare challenge that blocks GitHub Actions (see ARCHITECTURE.md).
- Times: TDX local times + `+08:00`; missing → `null`. `scheduled` is always present. Every time in the file (`generated_at`,
  `tdx_updated`, `window`, the flight times) is a real moment (DATA_CONTRACT.md Times, #46 r7): 24:00, 02-30 or an
  offset outside −12:00…+14:00 is refused by validate and by the mirror (INVALID), and the board reads such a time as
  unknown — never as the next day or another date.
- Board search (`web/js/arrivals.js`, not part of the file): flight numbers are compared as upper-case letters and digits
  with the number's leading zeros dropped (`JK-202`, `jk 202`, `JK0202` → `JK202`), as a prefix of the flight or any
  codeshare; 2+ characters also match the origin IATA / city. While a query is set the checkpoint filter is ignored and
  the whole file window (−2 h … +4 h) is searched instead of ±60 min.
- `status` ∈ `arrived | on_time | early | delayed | changed | cancelled | other`, from `ArrivalRemarkEn` /
  `ArrivalRemark` (`ARRIV` → arrived, `CANCEL` → cancelled, `DELAY` → delayed, `CHANGE` → changed, `EARLY` → early,
  `ON TIME` → on_time). `status_zh` / `status_en` keep the source wording split at the first Latin letter.
- `airports`: every Taiwan airport with ≥ 1 international arrival anywhere in the fetched payload (so the selector is
  stable), plus TPE always. Short names from the table in `pipeline/arrivals.py`; coordinates from `airports.json`.
  `flights` = count inside `window`: for **each** airport, the number of rows whose `airport` is that code (not only
  the sum over airports), and every row's `airport` is listed. The board's airport selector shows the number of rows
  it has for the airport, not this field, so a file where the two disagree cannot show a wrong count (#49 r6).
- The validator (`pipeline/validate.py check_arrivals`) also refuses a file without TPE, a `window` longer than 24 h or
  one that does not contain `generated_at`, and codes or times with anything after them (a trailing newline). The
  intranet mirror (`scripts/mirror/safetravel-sync.sh arrivals_problem`, docs/MIRROR.md) applies the same rules before
  it publishes a download and in `--check` / `status.json`; it does not refuse a key the contract does not know (its
  script is updated by hand), and adds what only a clock or the mirror knows (times in the future, a step back,
  `ARR_AIRPORT`, `ARR_MIN_FLIGHTS`). `pipeline/tests/test_arrivals.py` holds the two to the same verdicts.
- `flights` sorted by best time ascending. `quota` carries the guard counters forward (reset on a new month / day).
- File size target < 150 KB.

## UI

Checkpoints (`cfg.cps`, a set; empty = all; `?arr=TPE-BC` for several): one button opens a list of toggles. The update time sits in the kicker next to "INBOUND"; the TDX API quota goes to the end of the map page's menu (`[data-arr-quota]`) or the status tooltip. "Only L2+" can be preset for one visit with `&l2=1` (`l2=0` off; not stored; paused while levels are unknown); the full-screen link (`boardPageHref`) always writes `l2=1|0`, because arrivals.html keeps its own stored settings. Time window (`cfg.win`, remembered; `&win=30|60|120|all`): ±30, ±60 (default) or ±120 minutes around now, or the
whole file window (−2 h … +4 h). Flights from level 2+ areas get a tinted row and a thicker level bar; the summary's
compact "L2+ N" button (`.arr-l2`, inserted after the checkpoint control; the only control left on a collapsed board) filters to them (`cfg.risk`); a banner (`.arr-stale-bar`) says when the feed stopped once it is older than twice the refresh interval plus 5 minutes. `arrivals.html` runs the same board standalone
(`createArrivals({ standalone: true })`, js/board.js): full page, no map layer / dock / drag / close, one line per
flight under column titles (`.arr-cols`) when the board is at least 82em of its own text size wide (container query), else two
columns from 1000 px; only delayed / changed / cancelled flights get a marked status; rows open `trip.html#<ISO>`; it loads only alerts.json and countries.json besides arrivals.json.

- **Toggle:** header button `arrivals-toggle` (plane-landing icon, 「入境航班 / Arrivals」), `aria-pressed`,
  persisted in `localStorage['safetravel.arrivals']`; **default off**.
- **Station deep link** (bookmark per checkpoint / wall screen): `?arr=TPE-C` opens the board for TPE checkpoint C,
  `?arr=KHH` for Kaohsiung; `&big=1` large-type mode for wall displays. URL settings override stored ones.
- **Board content:** airport selector; checkpoint segmented control for TPE (全部 · A·T1 · B·T1 · C·T2 · D·T2);
  freshness line (updated HH:MM, n min ago; amber when older than 2× the refresh interval);
  two sections — **即將抵達 / Arriving** (next 60 min, soonest first) and **已抵達 / Arrived** (past 60 min, latest first).
  Row: big time (actual ‖ estimated, with scheduled struck through when different) + relative minutes; origin city ·
  IATA · country with its **advisory level badge** and up to three advisory diseases (`web/js/disease-routes.js`:
  level 3 → 2 → 1; within level 2 and level 1, vector-borne and respiratory diseases first, then newest notice; global
  advisories left out; the third chip is hidden when it would wrap onto a second line); flight + codeshare count + aircraft;
  **gate** (large) / terminal / checkpoint; status chip. Cancelled flights go to a separate **已取消 / Cancelled** section
  (no countdown, not in the L2+ count; `arrivals.isCancelled`). When alerts.json cannot be loaded the board shows a
  notice with the CDC level page and pauses the L2+ filter (`arr_levels_failed`). The header of `arrivals.html` names
  its sources (`board_disclaimer`). Clicking a row opens that country's panel; hovering highlights
  its route on the map.
- **Map layer** (while the board is open): arcs from each origin airport to the selected airport, coloured by the
  origin country's level; planes for arriving flights positioned by remaining time; the regular TPE route
  animation is dimmed.
- **Placement** (floating; drag the header to move, position remembered per orientation; "dock" button resets):
  - *Landscape* (default dock **left**): below the search toolbar, full height to the footer; legend and route HUD
    shift right of it. The country panel opens on the right, so board and details are side by side; the left side
    covers Europe/Africa, the regions with the fewest TPE arrivals.
  - *Portrait* (airport wall screens, default dock **top**): full width under the toolbar, ≈ 42 % of the height —
    the map in portrait only fills the middle third, so the board takes the empty band and the map refits below it.
  - *Phone* (≤ 760 px): bottom sheet.
  - Map zooms (spotlight tour, country panel) keep the target country clear of a docked board; in portrait the board
    narrows beside the open country panel so the gate column stays visible.
- **Moved board** (`is-floating`): it is kept above the footer and made shorter on a small screen (the remembered place
  and size stay as they were). `clearHud()` moves the legend and the route box out of its way (`arr-float-beside`: one
  column at the left edge, else right of the board); with no room for them the board lies on top.
- **Auto-scroll** (「自動捲動」 button next to 「大字」 in the board header, default on, remembered): the list glides
  down at ≈ 30 px/s (the same with large type), rests 5 s at the top and 6 s at the bottom, then returns to the top. It pauses for 8 s after the
  mouse last moved over the list (a parked cursor does not block it — wall PCs often leave the pointer there) and for
  15 s after a touch / wheel / click. Reduced-motion users get page-by-page steps instead.
