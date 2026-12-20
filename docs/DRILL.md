# 容量與故障演練 Capacity and failure drill (#60)

本文件說明 SafeTravel TW 的容量／故障演練：在哪裡跑、跑哪些情境、失敗門檻、如何記錄部署版本，以及值班回復流程。
This document describes the SafeTravel TW capacity and failure drill: where it may run, the scenarios, the failure
thresholds, how the deployed version is recorded, and the on-call recovery steps.

## 1. 只在核准的測試環境 Only on an approved test environment

- **絕不對公開網站（`*.github.io`）送出壓測或測試流量。** 演練程式會拒絕 `github.io`、`github.com`、
  `githubusercontent.com` 主機。
  **Never send load or test traffic to the public site.** The drill refuses any `github.io`, `github.com` or
  `githubusercontent.com` host.
- 預設目標是**本機**：把 `web/` 複製成兩個版本（release a / b），以內網鏡像同一份 nginx 設定
  （`scripts/mirror/nginx-safetravel.conf`）在 `127.0.0.1` 的隨機埠提供服務，跑完即刪除。
  The default target is **local**: a throw-away copy of `web/` (releases a and b) behind the mirror's own nginx
  configuration on a random port of `127.0.0.1`, removed afterwards.
- 非 localhost 主機必須以 `--allow-host` 或環境變數 `DRILL_ALLOWED_HOSTS` 明確列出，且只應填**資訊單位核准的內網鏡像測試機**。
  對遠端主機只跑唯讀情境（S1–S5、S7 的頁面大小），不切換版本、不改資料。
  A host other than localhost must be named with `--allow-host` or `DRILL_ALLOWED_HOSTS`, and only the intranet mirror
  test host approved by IT belongs there. Against a remote host only read-only scenarios run.
- **待維運填寫（NEEDS-MAINTAINER）**：核准的測試機主機名稱。取得後執行：
  The approved test host name is still to be filled in by the maintainers. Once known:

```bash
python3 tests/drill/drill.py                                   # 本機 local (needs nginx and node)
python3 tests/drill/drill.py --quick                           # 較少請求 fewer requests
DRILL_ALLOWED_HOSTS=<核准的測試機 approved host> \
  python3 tests/drill/drill.py --target https://<核准的測試機>/safetravel/ --out drill-report
```

`--out DIR` 會寫出 `report.json` 與 `report.md`（附在變更紀錄或值班交接）。演練超過任一門檻時結束碼為 1。
`--out DIR` writes `report.json` and `report.md`; the drill exits 1 when any threshold is crossed.

## 2. 情境與失敗門檻 Scenarios and failure thresholds

| 情境 Scenario | 內容 What | 失敗門檻 Fails when |
|---|---|---|
| S1 共用快取 shared cache | 每個快照（頁面、程式、`data/*.json`、`static.html`、`static-brief.html`、`sources.json`、`version.json`）都帶驗證碼（ETag 或 Last-Modified），Cache-Control 允許共用快取 | 任一檔案缺驗證碼、含 `private`/`no-store`，或條件請求未回 304 |
| S2 展示機同時載入 kiosk load | `--kiosks`（預設 50）台同時載入 m.html 與其資料 | 有任何錯誤，或 p95 ≥ `--p95-ms`（預設 1500 ms） |
| S3 民眾尖峰 public peak | `--peak`（預設 300）人載入基本頁（`static.html` + `static-brief.html`） | 有任何錯誤，或 p95 ≥ `--p95-ms` |
| S4 避免同時刷新 no stampede | 以實際的 `web/js/poll.js` 模擬同一秒開機的展示機 | 最忙的一秒超過展示機數的 25 %（不加錯開時為 100 %） |
| S5 錯誤退避 error backoff | 2 小時中斷內，每 5 分鐘輪詢的畫面；1 小時中斷內，每 1 分鐘輪詢的入境看板 | 畫面 > 8 次（固定間隔 24 次）；看板 > 12 次（固定 60 次） |
| S6 安全恢復 safe recovery | 中斷結束後每台畫面回到最新資料所需時間；負載中切換版本（同鏡像 sync／`--rollback` 的原子切換） | 任一畫面超過 40 分鐘（退避上限 30 分 + 錯開）；切換期間有任何失敗請求（僅本機） |
| S7 來源降級 degraded source | 疾管署快照被沿用（最近一次更新失敗）時鏡像 `--check` 的結果；鏡像提供各機場班數與列數不符（總數相符）的航班檔時 arrivals 一行的結果；弱網基本頁大小 | `--check` 不是 WARNING 或未點名 cdc（僅本機）；arrivals 一行沒有判為 INVALID（僅本機，#49 r6）；`static-brief.html` ≥ 40 KB |

前端輪詢規則（`web/js/poll.js`）：一般輪詢間隔每次隨機**提早 0–20 %**（各畫面錯開，但不會晚於頁面承諾的間隔）；
失敗時等待時間加倍（×2），上限 30 分鐘並 ±20 % 錯開；一次成功即回到一般間隔；同一時間只有一個請求。
Polling rule: each normal wait comes up to 20 % early (screens drift apart, never later than promised); after a failure
the wait doubles, up to 30 minutes, ±20 %; one success returns to the normal interval; never two requests at once.

## 3. 部署版本 Deployed version

每次演練報告開頭記錄：`version.json` 的 commit 與 code（本機若為 `dev`，改記錄 `git rev-parse HEAD`，標示 local
checkout），以及 `data/meta.json` 的 `generated_at`。鏡像另在 `state/status.json`（nginx 以
`/safetravel/_mirror/status.json` 唯讀提供）記錄 `commit`、`published_commit`、`published_seen_at`，
`--check` 的 version 一行比較兩者。
Each report starts with the deployed commit and code from `version.json` (a local `dev` build records
`git rev-parse HEAD`) and the data's `generated_at`. The mirror's `status.json` records `commit`, `published_commit` and
`published_seen_at`; the `version` line of `--check` compares them.

## 4. 值班回復流程 On-call recovery

1. **是網站還是資料？** 執行 `safetravel-sync.sh --check`：第一行是總結，之後每個來源一行（sync、data、cdc、flights、
   arrivals、version）。結束碼 0 = OK、1 = WARNING、2 = CRITICAL。
   Site or data? `--check` prints a summary line, then one line per source; exit 0 OK, 1 WARNING, 2 CRITICAL.
2. **新版本有問題：** `sudo -u safetravel /opt/safetravel/safetravel-sync.sh --rollback`（原子切換，S6 驗證切換中無失敗請求），
   再停用 timer 以維持舊版。
   A bad release: `--rollback` (atomic; S6 shows no failed request), then stop the timer to hold it.
3. **負載過高：** 基本頁 `data/static.html` 與快速查詢 `m.html` 不需地圖、天氣、AI 或即時航班即可使用，請引導民眾改用。
   無 JavaScript 或弱網時，各頁 `<noscript>` 直接顯示 `data/static-brief.html`（基本警示、資料日期、官方連結）。
   Overload: point people to `data/static.html` and `m.html`; without JavaScript every page shows
   `data/static-brief.html` (basic warnings, data date, official links).
4. **上游（疾管署）失敗：** 頁面會自行顯示「沿用 … 的疾管署資料（最近一次更新失敗）」；請檢查 GitHub 的資料更新
   workflow，鏡像端不需處理。入境航班舊、缺或無效時，`--check` 的 arrivals 行會提示改查機場官方航班資訊；航線圖航班沿用舊日資料時，flights 行為 WARNING。
   Upstream failed: pages say so by themselves; check the update-data workflow. When arrivals are old, missing or
   invalid, the arrivals line of `--check` says to use the airport's own flight information.
5. **恢復後：** 畫面在退避上限內（S6，最多 40 分鐘）自行回到最新資料，不需人工；要更快可重新整理該畫面。
   首次載入卡住的請求：20 秒後頁面顯示可操作、可被螢幕報讀器讀出的官方連結通知，**不會自動重新載入**；
   頁面稍後若完成啟動，通知會自行移除。
   After recovery screens return to fresh data within 40 minutes by themselves. A request stuck during the first load
   shows a readable notice with official links after 20 s, never an automatic reload loop.

## 5. 本機演練結果 Local result

2026-12-19 在開發沙箱以本機 nginx（鏡像設定）執行 `python3 tests/drill/drill.py`，結果全部通過（結束碼 0）：
Run on 2026-12-19 in the development sandbox against the local nginx (mirror configuration); all scenarios passed:

| 情境 Scenario | 結果 Result | 實測 Measured |
|---|---|---|
| S1 shared cache | PASS | 12 個快照皆有驗證碼，12 個條件請求回 304 |
| S2 kiosk load | PASS | 50 台、650 個請求、0 錯誤，p50 10.3 ms、p95 22.0 ms |
| S3 public peak | PASS | 300 人、1200 個請求、0 錯誤，p95 19.8 ms |
| S4 no stampede | PASS | 50 台同秒開機，最忙一秒 3 個請求（不錯開為 50） |
| S5 error backoff | PASS | 2 小時中斷 6 次（固定間隔 24）；看板 1 小時中斷 6 次（固定 60） |
| S6 safe recovery | PASS | 最慢 34.1 分鐘回到最新資料；負載中切換版本 32 次、650 個請求 0 失敗 |
| S7 degraded source | PASS | `static-brief.html` 5559 bytes；`--check` 結束碼 1：`cdc WARNING: Taiwan CDC alerts/epidemics: reusing the snapshot downloaded 12/19 16:46 (latest update failed: download_failed)` |

部署版本 Deployed version: 本機 checkout（version.json 為 `dev`），資料 `generated_at` 2026-12-19T16:48:03+08:00。
本機數字只證明機制與門檻可檢查；正式容量須在核准的測試機重跑並保存 `report.md`。
Local numbers show the mechanism and the thresholds work; real capacity must be re-measured on the approved test host.
