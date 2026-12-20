# 署內鏡像站（Linux + nginx）部署說明

把 SafeTravel TW 整個網站（疫情地圖、出國前查詢頁 `trip.html`、衛教海報輪播 `slide.html`、入境航班看板）部署在署內 Linux 主機，供 30–50 台 kiosk／牆面螢幕使用，**而且不重覆抓取任何來源資料**。

> English summary at the end.

---

## 1. 運作方式

```
疾管署・外交部・陸委會・TDX・氣象署
            │  只有 GitHub Actions 抓取（每日 11:17／21:17；航班每 10 分鐘）
            ▼
GitHub repo（web/：程式＋整理好的資料）          GitHub Pages（version.json、data/arrivals.json）
            │                                            │
            └──── 署內主機每 5 分鐘「對外」拉取（git + 一次小下載） ────┘
                                   ▼
             /srv/safetravel/releases/<版本>  ──(原子切換)──>  nginx  ──>  署內 kiosk
```

- **資料只抓一次**：署內主機只從 GitHub 複製「已處理好的成品」，從不連到疾管署、外交部、TDX、氣象署；TDX 每月額度不會多用，API 金鑰也不放在署內主機。
- **兩邊完全一致**：翻譯排程、海報上架（含 `web/slides/auto/` 自動上架）都在 GitHub 完成，署內版 5 分鐘內跟上。署內版跟的是**公開站實際發布的那一版**，不是 repo 的最新提交：還沒通過公開站部署檢查的程式，不會先出現在署內。
- **只需對外連線**：不需要從外網連進署內；防火牆只要放行署內主機連往 `github.com` 與 `ancientsky.github.io`（TCP 443）。
- **網站不綁網址**：全站只用相對路徑，安全設定（CSP）只允許讀取同一網站，不必改任何程式；預設網址 `https://<署內主機>/safetravel/`，與 GitHub Pages 相同結構。

### 同步程式做的事（`scripts/mirror/safetravel-sync.sh`）

1. 從 GitHub Pages 讀 `version.json`，得知公開站目前發布的是哪一個提交，再 `git fetch` 那個提交（淺層、只取 `web/` 資料夾，第一次約 30 MB，之後每次只下載變動）。讀不到 `version.json` 時不更新、繼續提供目前版本，並在 `status.json` 與 journal 記錄。要改回「直接跟 main 分支最新提交」（舊版行為），在 `mirror.env` 設 `FOLLOW=branch`。
2. 從 GitHub Pages 下載 `data/arrivals.json`（入境航班，不在 git 裡；約 50 KB）。失敗、或下載到的檔案不能用（見第 6 節「`arrivals` 的 INVALID」：HTML 錯誤頁、截斷、時間在未來、航班都在時窗外、全部取消、比已發布的還舊等）時保留上一份可用的，不影響其他內容；被拒的原因記在 `state/arrivals.rejected`，下一份可用的檔案到了就自動清除。
3. 兩者都沒變 → 什麼都不做（大多數的 5 分鐘都是這樣）。
4. 有變動 → 在 `releases/` 建一個新版本目錄：沒變的檔案用硬連結（幾乎不占空間、不到 1 秒），再檢查：必要檔案都在（含 `data/sources.json` 與 `data/static.html`）、**所有 JSON 都能解析**；檔案大小或 SHA-256 與 `data/sources.json` 不符時記錄警告（不拒絕發布）。
5. 寫入 `version.json`（網站程式檔的雜湊，與 GitHub Pages 部署時算出的完全相同），kiosk 據此判斷要不要自動重新載入（見第 5 節）。
6. 檢查通過才用 `rename(2)` 原子切換 `www/safetravel` 這個連結；任何一個請求看到的不是完整舊版就是完整新版，不會讀到更新一半的檔案（實測 600 次切換期間 600 個請求全部 200）。檢查不通過 → 繼續提供舊版，並記錄錯誤。
7. 保留最近 12 個版本（可回復），其餘刪除；寫出狀態檔 `state/status.json`。

---

## 2. 建議規格（30–50 台 kiosk）

### 負載估算（以 50 台計）

| 情境 | 每台行為 | 50 台合計 |
|---|---|---|
| 平時：入境航班看板 | 每 60 秒讀 `arrivals.json`（壓縮後約 6 KB） | 約 50 次／分、40 kbps |
| 平時：疫情地圖 | 每 5 分鐘讀 `meta.json`（< 1 KB） | 約 10 次／分 |
| 平時：海報輪播 | 每 5 分鐘讀 `slides.json`、`auto/index.json` | 約 20 次／分 |
| 尖峰：資料更新（每日 2 次） | 疫情地圖自動重新載入；未變動的檔案只回 304 | 最差（全部重新下載，整站壓縮後約 4 MB）≈ 200 MB 在 1–3 分鐘內，約 10–25 Mbps、每秒數十個請求 |

nginx 送靜態檔案每秒可處理上萬個請求，這個網站的負載對任何一台現代主機都很小；規格主要考量的是作業系統、日誌與可用性，而不是效能。

### 主機規格

| 項目 | 最低 | 建議 |
|---|---|---|
| CPU | 1 vCPU | 2 vCPU |
| 記憶體 | 1 GB | 2–4 GB |
| 磁碟 | 10 GB | 40 GB（作業系統＋日誌；鏡像本身含 12 個版本約 50 MB） |
| 網路 | 100 Mbps | 1 Gbps |
| 作業系統 | Ubuntu 22.04／24.04／26.04 LTS，或 RHEL／Rocky／AlmaLinux 8、9 | 同左（有安全更新的 LTS 版本）。**Ubuntu 26.04 的逐步步驟**（憑證、自動更新、防火牆申請清單）：[`MIRROR_UBUNTU2604.md`](MIRROR_UBUNTU2604.md) |
| 形式 | 一台 VM 即可 | 要求不中斷時：兩台 VM ＋ 負載平衡器或 keepalived 虛擬 IP，**兩台各自執行同步**（各自從 GitHub 拉，不需要共用儲存） |

存取日誌估計：平時約每分鐘 80 筆，一天約 12 萬筆（約 25 MB），交給系統的 logrotate 每日輪替、保留 14 天即可。

### 前置需求

- 套件：`nginx`（1.18 以上）、`git`（2.27 以上，需支援 sparse-checkout 與 partial clone）、`curl`、`rsync`、`python3`（3.7 以上：檢查 JSON、原子切換、日期計算）、`util-linux`（`flock`）、GNU `findutils`。coreutils 用 GNU 版或 Ubuntu 26.04 預設的 Rust 版都可以。
  - Ubuntu：`sudo apt install nginx git curl rsync python3`
  - RHEL 系列：`sudo dnf install nginx git curl rsync python3 policycoreutils-python-utils`
- 對外連線（TCP 443）：`github.com`、`ancientsky.github.io`。若署內經由 proxy 上網，在 `/etc/safetravel/mirror.env` 設 `HTTPS_PROXY`；若 proxy 會解開 TLS 檢查，請把 proxy 的 CA 加入系統信任（Ubuntu `update-ca-certificates`、RHEL `update-ca-trust`）。
- NTP 校時（主機與 kiosk 都要）。
- 署內 CA 簽發的 TLS 憑證（見第 5 節「為什麼要 HTTPS」）。

---

## 3. 安裝

```bash
sudo git clone https://github.com/ancientsky/safetravel.git /opt/safetravel-src
sudo bash /opt/safetravel-src/scripts/mirror/install.sh
```

`install.sh` 會（可重複執行）：

1. 建立系統帳號 `safetravel`（無登入 shell）與目錄 `/srv/safetravel/{repo,releases,www,state,tmp}`。
2. 安裝 `/opt/safetravel/safetravel-sync.sh`、`/opt/safetravel/safetravel-cert.sh`、`/etc/safetravel/mirror.env`（已存在則不覆蓋）、systemd 的 `safetravel-sync.service` 與 `safetravel-sync.timer`。
3. SELinux 開啟時（RHEL 系列）把 `/srv/safetravel` 標記為 `httpd_sys_content_t`，nginx 才讀得到。
4. 把 nginx 範本放到 `/etc/nginx/conf.d/safetravel.conf.disabled`（**不會自動啟用**）。
5. 立即同步一次，並啟用每 5 分鐘的 timer，最後印出 `--check` 結果。

裝好後建議跑一次主機自我檢查：`sudo -u safetravel /opt/safetravel/safetravel-sync.sh --selftest`。它在暫存目錄裡檢查必要工具、原子切換、硬連結、拒絕符號連結、舊版本清理、狀態檔，以及能不能連到 `github.com` 與 `ancientsky.github.io`；每行應為 `PASS`。

接著設定 nginx（第 4 節）：

```bash
sudo vi /etc/nginx/conf.d/safetravel.conf.disabled     # 改主機名稱與憑證路徑（標 ← 的行）
sudo mv /etc/nginx/conf.d/safetravel.conf.disabled /etc/nginx/conf.d/safetravel.conf
sudo nginx -t && sudo systemctl reload nginx
curl -I https://<署內主機>/safetravel/                  # 應回 200
```

不用 `install.sh` 也可以手動安裝：照上面的清單複製 `scripts/mirror/` 的檔案到相同位置，建立帳號與目錄（擁有者 `safetravel`），`systemctl daemon-reload && systemctl enable --now safetravel-sync.timer`。

### 檔案一覽

| 檔案（repo 內） | 安裝位置 | 用途 |
|---|---|---|
| `scripts/mirror/safetravel-sync.sh` | `/opt/safetravel/safetravel-sync.sh` | 同步程式（也提供 `--check`、`--rollback`、`--selftest`） |
| `scripts/mirror/mirror.env.example` | `/etc/safetravel/mirror.env` | 設定（來源網址、proxy、保留版本數、監控門檻） |
| `scripts/mirror/safetravel-sync.service` | `/etc/systemd/system/` | 執行一次同步（以 `safetravel` 帳號、唯讀系統、只能寫 `/srv/safetravel`） |
| `scripts/mirror/safetravel-sync.timer` | `/etc/systemd/system/` | 開機 2 分鐘後首次執行，之後每 5 分鐘 |
| `scripts/mirror/nginx-safetravel.conf` | `/etc/nginx/conf.d/safetravel.conf` | nginx 站台設定 |
| `scripts/mirror/safetravel-cert.sh` | `/opt/safetravel/safetravel-cert.sh` | 安裝或更換 TLS 憑證：檢查 `fullchain.pem`／`privkey.pem`（順序、金鑰相符、主機名稱、到期日）後安裝並重新載入 nginx，`nginx -t` 不過就還原；`--check` 查看目前憑證 |
| `scripts/mirror/install.sh` | — | 安裝／更新上述檔案 |

### 目錄結構（`/srv/safetravel`）

```
repo/                      git 工作目錄（只含 web/）
releases/20261103T072941Z-b331180/   各版本（UTC 時間－commit），未變動檔案彼此硬連結
www/safetravel -> ../releases/<目前版本>   nginx 讀的位置（原子切換）
state/status.json          最近一次同步結果（也可從 /safetravel/_mirror/status.json 讀取）
state/arrivals.json        最後一份可用的航班資料
state/arrivals.newest      已發布過最新的航班資料時間（Unix 秒；用來擋「退回舊檔」）
state/arrivals.rejected    最近一次被拒的下載與原因（下一份可用的檔案到了就刪除）
state/arrivals.history     每份新的可用航班資料一行：資料時間、未取消班數、其中 TPE 班數（--arrivals-history 用；保留 ARR_HISTORY_MAX 行，約 6 週）
state/clock                最近一次下載時量到的 GitHub 時鐘與本機時鐘差（秒；--check 的 clock 項）
state/last_success         最後一次成功同步的時間（--check 用）
tmp/                       建置中的版本（與 releases 同一檔案系統，切換才是原子操作）
```

---

## 4. nginx 設定說明

完整檔案：[`scripts/mirror/nginx-safetravel.conf`](../scripts/mirror/nginx-safetravel.conf)。重點：

| 設定 | 說明 |
|---|---|
| `root /srv/safetravel/www;` + `location /safetravel/` | 網址 `/safetravel/…` 對應 `www/safetravel/…`（即目前版本）。想用獨立主機名稱且不要子路徑時，可把 `location /` 的 root 指到 `/srv/safetravel/www/safetravel`；網站只用相對路徑，兩種都可以。 |
| `location = /` → 302 `/safetravel/`、`/safetravel` → 301 `/safetravel/` | 打主機名稱或少打斜線都會導到首頁。這兩個轉址（以及 `/safetravel/` 以外的 404、狀態檔）用 `server` 層的一組標頭：`Cache-Control: no-store`（轉址沒有內容，重抓不花成本；被瀏覽器快取的 301 收不回來）、與網站相同的安全標頭、`Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`。 |
| 80 → 443 轉址 | kiosk 一律用 HTTPS。 |
| `server_tokens off;`（80 與 443 兩個 `server` 區塊**各一行**） | 回應標頭與錯誤頁只寫 `nginx`，不寫版本與 `(Ubuntu)`。只寫在 443 那段時，80 的轉址回應仍是 `Server: nginx/1.28.3 (Ubuntu)`，弱點掃描的「HTTP 伺服器類型和版本」會列出來。寫在各 `server` 區塊而不是放在本檔最上面（`http` 層級），是因為 `nginx.conf` 若已有一行 `server_tokens`，同層級重複會讓 `nginx -t` 失敗。 |
| `Cache-Control: no-cache`（HTML、JS、CSS、JSON） | 本站檔名沒有版本雜湊，所以每次都向伺服器確認；未變動時只回 **304**（幾百 bytes），既即時又省流量。 |
| `Cache-Control: public, max-age=3600`（圖片） | 圖片快取 1 小時。 |
| `gzip`（JSON、JS、CSS、SVG） | `epidemics.json` 1.3 MB → 305 KB、`arrivals.json` 50 KB → 6 KB。 |
| `X-Content-Type-Options`、`Referrer-Policy`（皆加 `always`） | 基本安全標頭；`always` 讓 304／404 回應也帶標頭。 |
| `ssl_ciphers`（TLS 1.2 只用 ECDHE + AES-GCM／ChaCha20-Poly1305） | 不接受 RSA 金鑰交換（無前向保密）、CBC、CAMELLIA、ARIA、CCM，這些會被弱點掃描列為高風險。TLS 1.3 的套件不受這行影響，全都是強加密。憑證是 RSA 時用 `ECDHE-RSA-…`，`ECDHE-ECDSA-…` 留給日後的 ECDSA 憑證。目前的瀏覽器都支援。 |
| `X-Frame-Options: SAMEORIGIN` + CSP 標頭（`map $uri $safetravel_csp`） | **禁止其他網站把本站內嵌在框架裡**（防點擊劫持），前者給舊瀏覽器、後者給新瀏覽器。網頁（`.html`）的 CSP 標頭只放 `frame-ancestors 'self'; base-uri 'none'; form-action 'none'; object-src 'none'`：完整的政策（含內嵌腳本的雜湊）在每個頁面的 `<meta>`，`<meta>` 不能設定 `frame-ancestors`，所以要用標頭；兩份政策會同時生效，標頭若加 `script-src`／`default-src` 就得重複那個雜湊，而這個檔不會隨網站更新，雜湊一變首頁就空白，**所以不要加**。其他檔案（JS、JSON、圖片、字型）不會被當成網頁開啟，標頭是 `default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'`（`script-src`、`connect-src` 給 `js/epidemics-worker.js`：worker 的政策取自它自己的回應標頭，它要讀 `epidemics.json`，日後也可能載入本站其他程式）。 |
| `location ~ /\.` → 404 | 不提供隱藏檔，回應與不存在的檔案相同。原本是 403，弱點掃描會拿「正常檔名」與「以 `.` 開頭的檔名」的狀態碼差異誤判為 Apache 的 CVE-2024-38474。 |
| `/safetravel/_mirror/status.json` | 同步狀態（JSON），給監控或維運人員查看；可用 `allow`／`deny` 限定網段。 |
| **不要開 `open_file_cache`** | nginx 每個請求都要重新解析 `www/safetravel` 連結，切換版本才會立刻生效；若一定要開，`open_file_cache_valid` 請設幾秒以內。 |

**HSTS**：所有 kiosk 都只用 HTTPS 連線後，把範本裡兩行 `# add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;` 的 `#` 去掉（`server` 層與 `location /safetravel/` 各一行）。`includeSubDomains` 只涵蓋本主機名稱底下的名稱，不影響同網域的其他網站；不要加 `preload`。

**已安裝的主機**（安裝腳本不會覆蓋你編輯過的 nginx 設定）：2026-11 的變更（80 轉址隱藏版本、加密套件、隱藏檔 404、轉址與非網頁檔案的標頭、HSTS `includeSubDomains`）照 [`MIRROR_UBUNTU2604.md`](MIRROR_UBUNTU2604.md) 第 12 節逐步執行，每一步都可重複執行。更早的安裝若 `location /safetravel/ { … }` 裡還沒有 `X-Frame-Options` 與 `Content-Security-Policy` 兩行，先補上 `add_header X-Frame-Options SAMEORIGIN always;` 與 `add_header Content-Security-Policy "frame-ancestors 'self'" always;`，第 12 節第 4 步會再把後者換成新的寫法。

**只發布一般檔案**：同步腳本在建立新版本前會檢查 `web/` 裡只有一般檔案與目錄；若出現符號連結（symbolic link）或子模組就拒絕發布、繼續提供目前版本，並在 `status.json` 與 journal 記錄原因（nginx 會跟隨符號連結，連結若指向主機上的其他檔案就會被讀到）。`/etc/safetravel/mirror.env` 的權限為 `640 root:safetravel`（可能含 proxy 帳密）；重新執行 `sudo bash scripts/mirror/install.sh` 會把舊安裝的權限一併收緊。若監控帳號要用非預設設定執行 `safetravel-sync.sh --check`，請把它加入 `safetravel` 群組。
| `listen 443 ssl http2;` | nginx 1.25.1 以上（Ubuntu 26.04 為 1.28）這個寫法已淘汰，要用 `listen 443 ssl;` ＋ `http2 on;`；`install.sh` 偵測到新版 nginx 時會自動改好範本。主機停用 IPv6 時刪除 `listen [::]:…` 兩行。 |

MIME 類型：網站需要 `.json`（`application/json`）、`.js`（`application/javascript` 或 `text/javascript`；網頁以 ES 模組載入，類型錯誤會載不到）、`.webp`、`.svg`；若日後上架 AVIF 圖片則需 `.avif`。確認方式：`grep -E 'json|javascript|webp|avif|svg' /etc/nginx/mime.types`，缺少的請在該檔加上（例如 `image/avif avif;`）。

實測（nginx 1.24）：首頁、`trip.html`、`slide.html`、各 JSON、圖片、狀態檔皆 200 且類型正確；`.gitignore` 404（2026-11 以前為 403）；JSON 以 gzip 傳送；帶 ETag 的重複請求回 304；三組瀏覽器自動測試（主頁 22 項、`trip.html` 24 項、`slide.html` 24 項）透過 nginx 鏡像全部通過。

---

## 5. Kiosk 設定建議

- **網址**（把 `<署內主機>` 換成實際名稱；參數與 GitHub Pages 版完全相同，見 README「直接連結」）：
  - 疫情地圖＋入境航班看板：`https://<署內主機>/safetravel/?arr=TPE-C&big=1`
  - 出國前查詢頁：`https://<署內主機>/safetravel/trip.html`
  - 衛教海報輪播：`https://<署內主機>/safetravel/slide.html`（橫式螢幕加 `?orient=landscape`）
- **為什麼要 HTTPS**：海報輪播用瀏覽器的 Screen Wake Lock 防止螢幕休眠，這個功能只在 HTTPS（安全連線）下可用；請在 kiosk 上安裝署內 CA 憑證。若暫時只能用 HTTP，請在 kiosk 作業系統把「螢幕關閉／睡眠」設為「永不」。
- **校時**：海報的上架／下架日期與航班時間窗都依 kiosk 本機時間（臺北時區）判斷，kiosk 請開啟 NTP。
- **瀏覽器**：Chrome／Edge 的 kiosk 模式（例如 `--kiosk https://…`），關閉自動翻譯提示與「還原分頁」提示。
- **自動更新**（不需要人去按重新整理）：同步程式會為每個版本寫入 `version.json`（網站程式檔的雜湊，資料不算在內），三個頁面每 5 分鐘檢查一次，有變動時在不打擾使用的時機自動重新載入：
  - 疫情地圖（首頁）：資料或程式更新時，在下一次焦點輪播切換（或偵測後 1 分鐘）重新載入；有人正在操作時會延後，最多延後 2 分鐘（與原本的資料更新行為相同）。
  - 海報輪播：程式更新時在換下一張海報的瞬間重新載入；海報上架／下架則是每 5 分鐘直接更新，不必重新載入。暫停播放時改為 1 分鐘無人操作後重新載入。
  - 出國前查詢頁：資料或程式更新時，**連續 5 分鐘沒有任何操作**才重新載入，正在查詢的人不會被打斷；網址中的國家（例如 `#JP`）會保留。
  - 三個頁面開著超過 24 小時也會在同樣的時機重新載入一次（長時間執行的保險）。
- **時效**：署內版比 GitHub Pages 最多晚約 5 分鐘（同步間隔），kiosk 再於 5 分鐘內偵測到並重新載入。

---

## 6. 日常維運

| 要做的事 | 指令 |
|---|---|
| 看同步紀錄 | `journalctl -u safetravel-sync.service -n 50`（或 `--since today`） |
| 看下次同步時間 | `systemctl list-timers safetravel-sync.timer` |
| 立即同步一次 | `sudo systemctl start safetravel-sync.service` |
| 狀態（JSON） | `cat /srv/safetravel/state/status.json` 或 `https://<署內主機>/safetravel/_mirror/status.json` |
| 健康檢查 | `/opt/safetravel/safetravel-sync.sh --check`（見下） |
| 回到上一版 | `sudo -u safetravel /opt/safetravel/safetravel-sync.sh --rollback` |
| 暫停同步（固定在目前版本） | `sudo systemctl stop safetravel-sync.timer`（恢復：`start`） |
| 重新取得 git 資料（例如磁碟出錯） | `sudo rm -rf /srv/safetravel/repo && sudo systemctl start safetravel-sync.service` |
| 更新同步程式本身 | `cd /opt/safetravel-src && sudo git pull && sudo bash scripts/mirror/install.sh`（這個資料夾是用 `sudo` 複製的、擁有者為 root，所以 `git pull` 也要加 `sudo`；不加會出現 `detected dubious ownership`） |

`status.json` 範例（欄位格式依同步程式；數值為示意）：

```json
{
  "last_attempt": "2026-12-19T15:29:41+08:00",
  "result": "ok",
  "message": "published 20261219T072941Z-b331180",
  "source": {"repo": "https://github.com/ancientsky/safetravel.git", "site": "https://ancientsky.github.io/safetravel"},
  "last_success": "2026-12-19T15:29:41+08:00",
  "commit": "b331180ef2d2e8dbf609b0d95acc140ef0e48612",
  "published_commit": "b331180ef2d2e8dbf609b0d95acc140ef0e48612",
  "published_seen_at": "2026-12-19T15:24:40+08:00",
  "published_checked_at": "2026-12-19T15:29:41+08:00",
  "release": "20261219T072941Z-b331180",
  "data_generated_at": "2026-12-19T11:54:19+08:00",
  "arrivals_generated_at": "2026-12-19T15:30:00+08:00",
  "provenance": "data/sources.json",
  "provenance_page": "data/sources.html",
  "health": {
    "status": "OK",
    "checked_at": "2026-12-19T15:29:42+08:00",
    "valid_until": "2026-12-19T15:52:00+08:00",
    "sources": {
      "sync":     {"status": "OK", "detail": "synced 0 min ago"},
      "clock":    {"status": "OK", "detail": "within 1 s of GitHub's"},
      "data":     {"status": "OK", "detail": "data 3 h old"},
      "cdc":      {"status": "OK", "detail": "Taiwan CDC downloaded 12/19 11:17"},
      "flights":  {"status": "OK", "detail": "route map flights 2026-12-19"},
      "provenance": {"status": "OK", "detail": "data/sources.json: 11 sources, none reusing older data"},
      "arrivals": {"status": "OK", "state": "OK", "detail": "arrivals 4 min old (limit 25 min, day cadence 10 min)"},
      "version":  {"status": "OK", "detail": "serving b331180, same as the public site"}
    }
  }
}
```

- 時間一律是帶冒號時區的 ISO 8601（`+08:00`；舊版寫成 `+0800`，Python 3.10 以前讀不回來）。
- `published_commit`／`published_seen_at`／`published_checked_at`：GitHub Pages 公開站目前發布的提交、這台主機第一次看到它的時間，以及最後一次成功讀到公開版本的時間（版本檢查用）。
- `provenance`：資料來源與授權清單的位置（`/safetravel/data/sources.json`，每個來源的授權、版本、標示方式與下載時間，以及每個檔案的大小、SHA-256 與來源）。
- `provenance_page`：同一份清單的可讀版（`/safetravel/data/sources.html`，站上每個下載按鈕旁都連到這一頁）；新版本缺這個檔案時鏡像拒絕上線。
- `health`：與 `--check` 相同的逐項判斷（見下）。`health.valid_until`：這份判斷最晚有效到何時（下一次同步失敗會轉 WARNING 的時間、航班資料會變「過舊」的時間等取最早者；同步每 5 分鐘重寫一次）。**只讀 `status.json` 的監控，過了 `valid_until` 檔案仍沒更新，就當 WARNING**：代表同步已停（timer 停了、主機當機）或判斷已過時。能執行指令的監控請直接用 `--check`，它每次都用當下時間重算。

### 監控（`--check`）

第一行是總狀態與所有不是 OK 的項目（全部 OK 時列出全部），接著每個項目一行；結束碼 0＝OK、1＝WARNING、2＝CRITICAL、3＝UNKNOWN（健康檢查本身失敗），Nagios／Zabbix／NRPE 皆可直接使用：

```
WARNING - SafeTravel mirror: cdc WARNING: Taiwan CDC alerts: reusing the snapshot downloaded 12/18 21:17 (latest update failed: download_failed); release 20261219T072941Z-b331180
  sync     OK       synced 2 min ago
  clock    OK       within 1 s of GitHub's
  data     OK       data 3 h old
  cdc      WARNING  Taiwan CDC alerts: reusing the snapshot downloaded 12/18 21:17 (latest update failed: download_failed)
  flights  OK       route map flights 2026-12-19
  provenance OK       data/sources.json: 11 sources, none reusing older data
  arrivals OK       arrivals 4 min old (limit 25 min, day cadence 10 min)
  version  OK       serving b331180, same as the public site
```

逐項規則：

- `sync`：同步失敗超過 30 分鐘 → WARNING、超過 120 分鐘 → CRITICAL（`WARN_AFTER_MIN`／`CRIT_AFTER_MIN`）；從未成功同步 → CRITICAL。最近一次同步失敗時，說明後面加上「last attempt failed: 原因」。
- `clock`：每次下載 `arrivals.json` 時，比對 GitHub 回應的 `Date` 與本機時鐘；相差超過 5 分鐘（`CLOCK_WARN_SEC`，與 cdc、航班的時鐘容許值相同）→ WARNING。本機時鐘慢了，好的航班檔會被當成「時間在未來」而拒收；快了，所有資料都像過舊。請修正主機的時間同步（NTP），修好後下一次同步自動回到 OK。
- `data`：資料（`meta.json` 的 `generated_at`）超過 26 小時沒更新（`DATA_WARN_HOURS`）→ WARNING：代表上游（GitHub Actions）的每日更新停了，請通知網站維護者；署內主機本身沒有問題。`generated_at` 沒有時區（意思會隨主機時區而變）或比本機時鐘晚 5 分鐘以上 → 也是 WARNING。
- `cdc`：`meta.json` 的 `sources.alerts`／`sources.epidemics` 顯示最近一次疾管署更新失敗、沿用舊資料（`ok: false` 或 `degraded: true`）→ WARNING，並寫出沿用的下載時間與錯誤代碼。下載紀錄沒有明確寫出成功（`ok` 不是 true、時間格式不對，或時間不是實際存在的時刻，例如 2 月 30 日、24:00——這類時間不會被換算成別的時刻，`data`、`flights` 與 `arrivals` 各行同一規則，#46）、下載時間晚於本機時鐘 5 分鐘以上，或最後一次成功下載超過 `DATA_WARN_HOURS` 小時，也是 WARNING（與網頁採信「沒有」的規則相同，#41）。`meta.json` 的 `degraded` 清單只要不能讀成「這個來源正常」（不是清單、名稱大小寫不同、不是來源名稱）就視為沿用；`alerts.json` 自己附的下載紀錄（`source`）也一併判斷，兩個檔案說法不同（不是同一次發布）時同樣是 WARNING，訊息會標出 `alerts.json source`。
- `flights`：航線雷達用的 TDX 航線資料更新失敗或改用備用資料 → WARNING；下載紀錄（`meta.json` 的 `sources.flights`）沒有明確寫出成功、下載時間晚於本機時鐘 5 分鐘以上，或超過 `DATA_WARN_HOURS` 小時，也是 WARNING（與 `cdc` 同一套規則）。
- `provenance`：資料來源與授權清單 `data/sources.json`。缺檔或讀不到 → WARNING；清單標示某個來源最近一次更新失敗、沿用舊資料（`degraded`，例如外交部旅遊警示、氣象署天氣，這兩個沒有自己的檢查項）→ WARNING 並列出來源。網頁本身會標示「沿用」，署內主機不需處理，請通知網站維護者。
- `arrivals`：入境航班 `data/arrivals.json`，另有 `state`（`status.json` 的 `health.sources.arrivals.state`；`--check` 的說明以它開頭），四種之一，都提示改查機場官方航班資訊：
  - `MISSING`：版本裡沒有這個檔。
  - `INVALID`：檔案在，但不能用——不管時間多新。與看板及資料規格（`pipeline/validate.py` 的 `check_arrivals`、[ARRIVALS.md](ARRIVALS.md)）同一套規則：超過 `ARR_MAX_KB`（預設 2048）、不是 JSON（HTML 錯誤頁、截斷、空檔）、不是物件；`source` 不是 `tdx`／`tdx-anon`；`generated_at`／`tdx_updated` 不是帶時區的 ISO 時間、或比現在晚 5 分鐘以上（上游時鐘錯）；`refresh_minutes` 缺少、`day`／`night` 不是 1–`ARR_REFRESH_MAX`（預設 180）的整數分鐘、`night_until` 不是 0–23；`window` 缺少、顛倒、超過 24 小時或不含自己的 `generated_at`；`airports` 缺少或班數不是整數；`flights` 不是清單，或有航班列缺 `id`、`id` 重複、缺航班號、機場不在 `airports`、起飛地不是 IATA 代碼、狀態不明、時間格式錯，或最佳時間落在時窗外（例如整份都是過去或幾天後的航班）、未依時間排序；**每個機場**自己的班數與屬於它的列數不符（不只比總數：`TPE 100、KHH 29` 但 129 列全是 TPE 也算不符，#49 r6）；資料規格要求的其他欄位缺少或格式錯（文字欄位、代碼分享、國家代碼、國內航班、座標範圍、檢查站、`quota` 等；規格沒有的新欄位不擋，因為鏡像程式要手動更新）；`airports` 沒有 `ARR_AIRPORT`（預設 `TPE`，看板預設的機場；資料流程一律會寫出，即使 0 班；設為空白則不檢查）——格式正確但屬於其他機場的檔案；`ARR_AIRPORT` 未取消的航班少於 `ARR_MIN_FLIGHTS`（預設 1，含「全部取消」與「0 班」；只算看板預設機場，其他機場的航班不算數；`ARR_AIRPORT` 設為空白時算全部機場；設 0 只檢查結構，門檻怎麼選見下）；資料時間比已發布過的還舊（退回舊檔；只有本身可用的檔案才當比較基準，比現在晚 5 分鐘以上的基準不採信，所以第一份壞檔不會把之後的好檔都擋掉）。
  - `STALE`：檔案可用但過舊，依看板自己的規則：資料時間（`tdx_updated`，沒有時用 `generated_at`）超過 `refresh_minutes` 間隔的兩倍再加 5 分鐘；臺北時間 `refresh_minutes.night_until` 點（沒有時 05:00）前用 `night`、之後用 `day`（`ARR_WARN_MIN=auto`，預設；設數字改用固定分鐘數，設 0 關閉）。`refresh_minutes` 不合理時改用預設 10／30 分鐘，不會因為 99999 而永遠不過期。
  - `OK`：可用且未過期。整站同步正常不代表看板是即時的（航班下載失敗時會沿用舊檔），所以三種異常都是 WARNING。
  - 同步拒收一份下載時（保留上一份），說明後面加上「latest download rejected …: 原因 (last good copy kept)」並為 WARNING；下一份可用的檔案到了就自動回到 OK。
  - 三種異常的說明都以「check the airport's own flight information (Taoyuan: https://www.taoyuan-airport.com/) until this clears」結尾：**請通知檢疫現場改查機場官方航班資訊，直到這一項回到 OK**。網站本身照常可用；看板也會依資料時間自己顯示「資料延遲」與機場官方航班資訊連結。
  - **`ARR_MIN_FLIGHTS` 怎麼選（待各鏡像維護者決定）**：預設 1 只擋「空檔」與「全部取消」。合理的下限因機場與季節而異，程式不替你猜。鏡像每收下一份新的可用航班檔，就在 `state/arrivals.history` 記一行；累積一週以上後執行 `/opt/safetravel/safetravel-sync.sh --arrivals-history`，會列出每個整點（臺北時間）的筆數、`ARR_AIRPORT` 的最低、中位數與最高未取消班數（與門檻算的是同一個數），再用 `--arrivals-history <N>` 看 `ARR_MIN_FLIGHTS=N` 會擋掉幾份實際上正常的檔案，選一個低於最安靜時段最低值的數字寫進 `mirror.env`。參考：2026 年 12 月 14–20 日的桃園實際資料，最安靜的 6 小時時窗（01:00 起算，含前 2 小時、後 4 小時）每天有 33–51 班未取消的入境航班。
- `version`：這台主機提供的版本（`version.json` 的 `commit`）與公開站發布的版本不同（落後，或公開站退回舊版而主機還沒跟上），且已持續 `VERSION_WARN_MIN` 分鐘（預設 30）以上 → WARNING（執行一次同步並查看 journal）。公開站的版本已 `VERSION_WARN_MIN` 分鐘讀不到 → 也是 WARNING（無法確認主機是最新版，不會再寫「same as the public site」）。
- 測試時可用 `SAFETRAVEL_CHECK_NOW`（Unix 秒數）取代目前時間。CRITICAL 仍優先。
- Zabbix 範例：`UserParameter=safetravel.mirror,/opt/safetravel/safetravel-sync.sh --check`（任何帳號都可執行，只讀取狀態檔）。
- 容量與故障演練（多台 kiosk 同時開機、來源故障、退避與復原）見 [DRILL.md](DRILL.md)；只能對本機或維護者核准的鏡像測試主機執行（核准的主機名稱待維護者填入）。

### 失敗時會怎樣

| 狀況 | 結果 |
|---|---|
| 對外網路中斷、GitHub 暫時無法連線 | 繼續提供最後一個版本；恢復後下一次同步自動追上。`--check` 30 分鐘後轉 WARNING。 |
| 只有 `arrivals.json` 下載失敗或內容不能用 | 保留上一份可用的航班資料，其餘照常更新；`--check` 寫出被拒的原因；航班看板會依資料時間顯示「資料延遲」提示與機場官方航班資訊連結。現場改查機場官方資料，直到 `arrivals` 回到 OK。 |
| 主機時鐘不準 | `clock` 轉 WARNING 並寫出快或慢幾分鐘；修正 NTP 後下一次同步自動回到 OK。 |
| 同步 timer 停了、`--check` 沒有人執行 | `status.json` 不再更新；只讀它的監控過了 `health.valid_until` 就應當成 WARNING。 |
| 新版本有壞掉的 JSON 或缺檔 | 不切換，繼續提供舊版；`status.json` 的 `result` 為 `error` 並寫明原因。 |
| 兩次同步重疊 | 第二個直接跳過（檔案鎖）。 |
| 回復後 | `--rollback` 的版本會一直使用到 GitHub 下一次有新內容；要固定就停 timer。 |

---

## 7. 疑難排解

| 現象 | 檢查 |
|---|---|
| nginx 回 403（RHEL 系列） | SELinux 標籤：`ls -Z /srv/safetravel/www`，應為 `httpd_sys_content_t`；重新執行 `install.sh` 或 `restorecon -R /srv/safetravel`。 |
| 網頁空白、主控台出現 module／MIME 錯誤 | `.js` 的 Content-Type 必須是 JavaScript 類型；檢查 `mime.types`（第 4 節）。 |
| `git` 連不上 | `sudo -u safetravel /opt/safetravel/safetravel-sync.sh --selftest` 的最後兩行會指出哪個目的地不通；或 `sudo -u safetravel env HTTPS_PROXY=… git ls-remote https://github.com/ancientsky/safetravel.git`；proxy 設在 `mirror.env`；TLS 檢查型 proxy 需匯入其 CA。 |
| `arrivals.json not refreshed` 警告偶爾出現 | GitHub Pages 偶發延遲，保留上一份即可；長時間持續請檢查到 `ancientsky.github.io` 的連線。 |
| 海報輪播螢幕會休眠 | 使用 HTTPS（Wake Lock），或把 kiosk 的螢幕休眠設為永不。 |
| 署內版與 GitHub Pages 不一樣 | 看 `status.json` 的 `commit` 與 `last_success`；`systemctl start safetravel-sync.service` 立即同步。 |

---

## English summary

An intranet mirror that serves the whole site from a Linux host with nginx **without fetching any source twice**: GitHub Actions remains the only process that talks to Taiwan CDC, MOFA/BOCA, MAC, TDX and CWA, and the mirror copies its output.

- `scripts/mirror/safetravel-sync.sh` (systemd timer, every 5 min, user `safetravel`): reads the commit the public site serves from `version.json` on GitHub Pages and makes a shallow, sparse, blob-less `git fetch` of `web/` at that commit (`FOLLOW=published`, the default — the mirror never runs ahead of the public site's deploy checks; `FOLLOW=branch` takes the tip of `main` as older versions did), plus `data/arrivals.json` from GitHub Pages (the only file not in git). Nothing new → no-op. Otherwise it builds `releases/<UTC time>-<commit>` with `rsync --link-dest` (unchanged files hard-linked), refuses symbolic links and submodules (plain files only), checks required files and that every JSON parses, then switches `www/safetravel` with an atomic rename (600/600 requests returned 200 during 600 switches). A failed check keeps the current release. Keeps 12 releases; `--rollback` serves the previous one; `--check` is a Nagios/Zabbix-style probe with one status per source — `sync` (age of the last successful sync, `WARN_AFTER_MIN` 30 / `CRIT_AFTER_MIN` 120), `data` (`meta.json` `generated_at` older than `DATA_WARN_HOURS` 26), `cdc` (a reused Taiwan CDC snapshot: `ok:false` or `degraded:true`; also a record that does not confirm a current download — `ok` not the boolean true, unreadable times, a time more than 5 min after the host clock, a download over `DATA_WARN_HOURS` old: the pages' rule, `web/js/util.js` `cdcRecordCheck`, #41), `flights` (route-map TDX data failed or fallback, or a record that does not confirm a current download: the cdc rule), `clock` (this host's clock against the HTTP `Date` of GitHub Pages at the last download, off by more than `CLOCK_WARN_SEC` 300 s: fix NTP), `provenance` (`data/sources.json` missing, or a source it marks as reusing older data — also the travel warnings and weather), `arrivals` and `version` (serving another commit than the public site — behind, or ahead after an upstream rollback — or unable to read the public version, for `VERSION_WARN_MIN` 30 minutes or more); `data` is also a WARNING for a `generated_at` without a UTC offset or more than 5 min ahead of this host, and `sync` names a failed last attempt — printing a summary line `STATUS - SafeTravel mirror: <non-OK sources, or all>; release X` and then one line per source, exit 0/1/2 and 3 when the check itself fails; `SAFETRAVEL_CHECK_NOW` replaces the clock in tests. For `arrivals`, a `state` of `MISSING` (not in the release), `INVALID` (present but unusable, whatever its time says — one definition shared by the sync and the check, following `pipeline/validate.py` `check_arrivals`: size over `ARR_MAX_KB`, not JSON / HTML error page / truncated, `source` not `tdx`/`tdx-anon`, times without a UTC offset or more than 5 min in the future, `refresh_minutes` missing or outside 1–`ARR_REFRESH_MAX` / `night_until` outside 0–23, a window that is reversed, longer than 24 h or does not contain `generated_at`, rows without id / with duplicate ids / without flight number, listed airport, IATA origin, known status or valid times, best times outside the window or out of time order, an airport whose own count differs from the rows that carry it (each airport, not only the total, #49 r6), any other key or format the contract requires (unknown keys are accepted: the mirror's script is updated by hand), a file that does not list `ARR_AIRPORT` (default TPE, which the pipeline always writes), fewer than `ARR_MIN_FLIGHTS` flights at `ARR_AIRPORT` that are not cancelled (every airport when `ARR_AIRPORT` is empty), or older than a snapshot already published — only a usable copy is that reference, and one more than 5 min ahead is not believed, so a bad first copy cannot lock out the good ones after it), `STALE` (by the board's own rule, 2 × `refresh_minutes` day/night + 5 min, the night cadence before `refresh_minutes.night_until` o'clock Taipei; `ARR_WARN_MIN=auto` by default, a number overrides, 0 = off; an absurd `refresh_minutes` falls back to 10/30) or `OK`; each non-OK state is a WARNING ending "check the airport's own flight information (Taoyuan: https://www.taoyuan-airport.com/) until this clears": staff switch to the airport's official flight information until the line is OK again, while the site stays up and the board shows its own "data delayed" notice. `ARR_MIN_FLIGHTS` stays 1 (an empty or all-cancelled file) until the maintainer of each mirror chooses a floor: every new good snapshot adds a line to `state/arrivals.history`, and `safetravel-sync.sh --arrivals-history [N]` prints the counts at `ARR_AIRPORT` per Taipei hour and how many recorded good snapshots `N` would have refused (Taoyuan, 14–20 December 2026: the quietest 6-hour window, from 01:00, held 33–51 flights that were not cancelled). The sync keeps the last good copy instead of any INVALID download and records why in `state/arrivals.rejected`, which `--check` reports (WARNING) until a good download clears it; a release must contain `data/sources.json` and `data/static.html`, and files that differ from sources.json are warned about, not refused); `state/status.json` (with `health` — the same per-source evaluation — `published_commit`, `published_seen_at`, `published_checked_at` and `provenance: "data/sources.json"`; times are ISO 8601 with `+08:00`) is also served at `/safetravel/_mirror/status.json`; its `health.valid_until` is the latest moment the evaluation holds (the next sync rewrites it every 5 min), so a monitor that only reads the file treats it as WARNING after that time. Capacity and failure drill: [DRILL.md](DRILL.md) (local server or the maintainer-approved test host only; the host name is to be filled in by the maintainer).
- `scripts/mirror/nginx-safetravel.conf`: HTTPS (80 → 443), `/safetravel/` sub-path like GitHub Pages, `Cache-Control: no-cache` for text (cheap 304s, as file names are not fingerprinted) and 1 h for images, gzip, basic security headers, a CSP header for pages with `frame-ancestors 'self'` and a few fixed directives only, no `script-src`/`default-src` (the pages carry their own CSP meta with a script hash), `server_tokens off` in both server blocks (no nginx version or "(Ubuntu)" in the port-80 redirect either), TLS 1.2 limited to ECDHE with AES-GCM/ChaCha20-Poly1305, a strict CSP header (`default-src 'none'`) on everything that is not a page and on the redirects (which also get `no-store`), hidden files answered 404 like missing ones (a 403 there made a scanner report Apache's CVE-2024-38474), no `open_file_cache`.
- `scripts/mirror/install.sh`: user, directories, units, SELinux labels, nginx template (not enabled automatically; written with `http2 on;` when nginx is 1.25.1 or newer), first sync. `safetravel-sync.sh --selftest` checks a host in a temporary directory (tools, atomic switch, hard links, symlink refusal, pruning, status file, reachability of GitHub); the switch and the date arithmetic run in python3, so GNU coreutils and the Rust coreutils of Ubuntu 26.04 both work. `safetravel-cert.sh <dir>` installs or replaces the TLS certificate from `fullchain.pem` + `privkey.pem`: it checks chain order, that the key is unencrypted and belongs to the certificate, the host name and the expiry, installs the pair in `/etc/nginx/tls`, runs `nginx -t` (putting the previous pair back if that fails), reloads nginx and confirms the new certificate is the one served; `--check` reports on the installed one. Step-by-step for Ubuntu 26.04, including TLS, unattended upgrades and the firewall request: `MIRROR_UBUNTU2604.md`.
- Sizing for 30–50 kiosks: steady state ≈ 80 requests/min and well under 1 Mbps; the twice-daily data reload peaks at a few hundred MB over 1–3 minutes in the worst case. 1 vCPU / 1 GB / 10 GB is enough; 2 vCPU / 2–4 GB / 40 GB recommended; for high availability run two VMs behind a load balancer or keepalived VIP, each syncing on its own. Outbound HTTPS to `github.com` and `ancientsky.github.io` only; set `HTTPS_PROXY` in `/etc/safetravel/mirror.env` if needed. Serve kiosks over HTTPS (Screen Wake Lock needs a secure context) and keep kiosk clocks on NTP. The sync also writes `version.json` (hash of the site's code files, identical to the GitHub deploys' `.github/scripts/stamp-version.sh`); the map, trip and poster pages poll it and reload themselves at a quiet moment, so kiosks never need a manual refresh.
