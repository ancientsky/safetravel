# SafeTravel TW · 全球旅遊疫情情報板

**線上網站 / Live site：** <https://ancientsky.github.io/safetravel/>

![深色主題（繁體中文）](docs/screenshots/dark-zh.jpg)

| 國家面板 / Country panel | 入境航班看板 / Inbound flights board |
|---|---|
| ![國家面板：剛果民主共和國](docs/screenshots/panel-cd-zh.jpg) | ![入境航班看板停靠左側＋「輪播時自動展開」輪播打開國家面板（牆面螢幕）](docs/screenshots/arrivals-zh.jpg) |
| **選單（電腦版）/ Menu (desktop)** | **可拖曳的國家面板 / Draggable country panel** |
| ![選單：其他頁面與這頁的功能，含焦點輪播「輪播時自動展開」](docs/screenshots/menu-desk-zh.jpg) | ![國家面板拖到地圖中間，右上「放回原位」按鈕可放回右側](docs/screenshots/panel-float-zh.jpg) |
| **圖例即等級篩選（只看第二、三級）/ Legend as level filter** | **全螢幕入境航班看板 / Full-screen arrivals board (`arrivals.html`)** |
| ![圖例篩選：只顯示第二級與第三級國家，航線只看入境](docs/screenshots/filter-l2-zh.jpg) | ![arrivals.html：兩欄入境航班，第二級以上地區的班機加底色](docs/screenshots/board-page-zh.jpg) |
| **疫區航線監測 / Outbreak route watch** | **淺色主題（英文）/ Light theme (English)** |
| ![疫區航線監測舊截圖：伊爾庫次克直飛航線與圖例（伊爾庫次克現為歷史事件存檔，開啟時以灰色線條並標示非現況）](docs/screenshots/watch-irkutsk-zh.jpg) | ![Light theme, English](docs/screenshots/light-en.jpg) |
| **旅遊警示圖層 / Travel-warning layer** | **出國前旅遊安全查詢 / Pre-trip safety check** |
| ![外交部旅遊警示圖層：柬埔寨](docs/screenshots/warnings-kh-zh.jpg) | ![trip.html 目的地資訊卡：柬埔寨](docs/screenshots/trip-card-zh.jpg) |
| **出國前健康準備（疾管署國際旅遊處方箋）/ Health preparation** | **旅遊醫學門診 / Travel medicine clinics** |
| ![泰國：疫苗與預防用藥、懷孕旅客補充建議、當地疾病與預防](docs/screenshots/trip-med-zh.jpg) | ![33 家合約醫院：縣市與門診篩選、一週門診表、位置圖](docs/screenshots/trip-clinics-zh.jpg) |

| 直式牆面螢幕 / Portrait wall screen | 手機選單 / Phone menu | 衛教海報輪播 / Health posters |
|---|---|---|
| <img src="docs/screenshots/wall-portrait-zh.jpg" alt="直式螢幕：入境航班看板＋國家面板" width="300"> | <img src="docs/screenshots/phone-menu-zh.jpg" alt="手機版地圖頁的「功能與頁面」選單" width="245"> | <img src="docs/screenshots/slide-ebola-zh.jpg" alt="衛教海報輪播：伊波拉疫情警示（直式）" width="300"> |

| 快查：檢疫同仁 / Quick check: staff | 快查：一般民眾 / Quick check: traveller | 手機地圖（英文）/ Phone map (English) |
|---|---|---|
| <img src="docs/screenshots/m-officer-zh.jpg" alt="m.html 檢疫同仁首頁：未來 60 分鐘來自第二級以上地區的入境班機" width="245"> | <img src="docs/screenshots/m-public-zh.jpg" alt="m.html 一般民眾：日本的疫情建議、旅遊警示與近期疫情" width="245"> | <img src="docs/screenshots/phone-en.jpg" alt="Phone layout of the map page" width="245"> |

---

## 繁體中文

### 這是什麼

SafeTravel TW 是一個部署在 GitHub Pages 的靜態網站，把臺灣疾病管制署（疾管署）的「國際旅遊疫情建議等級」與「國際重要疫情資訊」、外交部領事事務局的「國外旅遊警示分級」（中國大陸、香港、澳門為陸委會燈號），結合交通部 TDX 的即時航班資料，整理成一張可互動的世界地圖，並另有給民眾與旅行社使用的出國前查詢頁：

- **旅遊疫情建議地圖**：依各國最高建議等級上色（第一級注意、第二級警示、第三級警告），已解除的建議不顯示。
- **國家面板**：最上方先給旅客三行白話重點（疫情、安全、出發前準備）；網址加 `?qr=1` 時旁邊另有可用手機掃描帶走的 **QR code**（開啟該目的地的出國前查詢：疫苗、用藥與門診；預設不顯示）；點選國家可看到所有有效建議（同疾病的多個省分會合併顯示）、AI 兩年疫情總覽，以及疫情時間軸（預設近 6 個月，可切換 3 個月／6 個月／1 年／2 年，每台螢幕記住自己的選擇；中英對照，可展開全文、連回疾管署原文）。國名下方的**段落列**（建議 N、外交部、AI 總覽、✈ 直航、疫情 N）點一下就捲到該段，捲動時目前段落會亮起；與桃園有直航的國家多一段「與桃園機場直航航班」（各航點入境／出境班次與航空公司），可一鍵在入境航班看板只看來自該國的班機（看板搜尋也接受國名，如「日本」）。
- **焦點輪播**：每 15 秒自動介紹一個國家；可切換「輪播時自動展開」自動開啟國家面板，並以與入境航班看板相同的閱讀速度自動捲動。面板開著時，上方的輪播列也有「自動捲動」開關與「精簡資訊」按鈕（回到只有右下角卡片的精簡輪播）。開關上直接寫「開／關」，切換後立即生效；關掉自動捲動會停在目前位置，再打開從這裡繼續。「輪播時自動展開」也可在右上角「選單」切換（看板開著、焦點卡片收起時也找得到），展示機網址可加 `?full=1`。
- **航線雷達**：以當日桃園機場（TPE）航點畫出動態航線，預設只看入境，可切換出入境。右上角「**選單 → 機場航線**」可另外打開**松山 TSA、臺中 RMQ、臺南 TNN、高雄 KHH** 的國際航線（各用一種顏色，可同時開，每台螢幕記住；至少保留一個機場），每個機場旁有「入境看板」（直接開該機場的入境航班看板）與「機場網站」連結；在入境航班看板切換機場時，地圖也會自動打開該機場的航線。資料同樣來自交通部 TDX 航班動態（每天 2 次）。
- **入境航班看板**（給機場檢疫站）：目前時間前後 60 分鐘（可改 30 分、2 小時或全部）內抵達的國際客機，來自第二級以上地區的班機特別標示，也有不含地圖的全螢幕版 `arrivals.html`；可依機場與檢疫站（桃園 A、B＝第一航廈，C、D＝第二航廈；行李在另一航廈領取的班機改列經過的檢疫站：第一航廈 C→B、D→A，第二航廈 A→D、B→C）篩選，並顯示出發地國家的建議等級與重點檢疫疾病（每列最多 3 項、放得下才顯示第 3 項；第三級→第二級→第一級，同級中蟲媒與呼吸道傳染病優先）。蘇萬那普機場（BKK）中文顯示為「曼谷」，廊曼機場（DMK）為「曼谷廊曼」。檢疫站旁的「第二級以上 N」按鈕顯示來自第二級以上地區的班數（點一下只看這些）；航班資料停止更新時以橘色橫幅提醒；已取消的班機另列「已取消」區（不倒數、不計入第二級以上班數）；疫情建議等級載入失敗時看板會明說並附疾管署等級頁，暫停「只看第二級以上」。看板與衛教海報輪播標頭為「SafeTravel TW」並註明資料來源（疾管署、外交部、交通部 TDX，以各機關最新公告為準）。航班資料沒有可辨識的更新時間時視為「資料時間不明」，同樣顯示警示；長時間開著的看板在資料更新後原地換新，保留焦點。
- **旅遊警示圖層**：地圖可切換為外交部領事事務局「國外旅遊警示分級」（灰、黃、橙、紅；中國大陸、香港、澳門為陸委會燈號），評估治安、衝突、災害等整體安全，與疾管署的疫情建議分開呈現、不合併成單一分數；部分地區較高的國家以虛線標示。英文版顯示外交部摘要的非官方英譯，全文為中文原文。
- **出國前旅遊安全查詢**（[`trip.html`](https://ancientsky.github.io/safetravel/trip.html)，給民眾與旅行社）：查詢目的地即可並列兩種官方分級、各地區警示與近期疫情；另有三圖層世界地圖（旅遊警示／疫情建議／天氣：80 個城市的天氣與最高溫標在地圖上，可逐日切換或播放）、**全球都市天氣預報**（中央氣象署 80 個城市未來 7 天，可依地區篩選、°C／°F 切換，點城市即開啟該國資訊卡，資訊卡內也列出當地城市預報）、近期變動、全部目的地表格（篩選、排序、匯出 CSV（含疾管署全國等級與資料時間欄）、列印）。資訊卡另有**出國前健康準備**（需評估瘧疾預防用藥的目的地另附標示「非官方」的服藥時程表，並可開啟瘧疾預防用藥試算 `malaria.html`（試行版、非官方；從資訊卡進入時國家已填好，有「填寫行程」捷徑，返回連結回到原目的地卡；沒填單價時依醫院公開自費價列出估計藥費範圍）；疾管署「國際旅遊處方箋」：疫苗與預防用藥的說明與入境規定、依傳染途徑整理的當地疾病與預防、駐外館處急難專線可直接撥打；勾選「與嬰幼兒同行、懷孕、慢性病、免疫不全、長期居留、海外志工」會顯示疾管署針對這些旅客的補充建議），頁面有**旅遊醫學門診**（33 家合約醫院：縣市、本時段有門診（依公告；國定假日請先向醫院確認）、M 痘疫苗篩選，離我最近排序，一週門診表、電話與地圖）。預設淺色主題。地圖與資訊卡下方的門診、天氣預報、近期變動、全部目的地改為**分頁**（一次顯示一項，`?view=weather|changes|all` 指定先顯示哪一頁），長清單先列前幾筆（電腦：門診 12、城市 24、目的地 40；手機：6、6、8，按「顯示全部」展開）。手機上章節按鈕固定在頂端、右下角可回到頂端，「返回」鍵關閉資訊卡而不離開頁面。CSV 為研究用格式（`safetravel-trip-csv/3`）：固定英文欄名與格式版本欄，中英文版匯出的檔案內容完全相同，只含目前篩選的目的地；每個來源有狀態（`ok`／`not_listed`／`unavailable`／`unknown`：資料中沒有此地但無法確認下載成功；外交部與疾管署各依自己的下載紀錄判斷，任何一處標示沿用舊資料就不算最新；中國大陸、香港、澳門缺陸委會資料時為 `unknown`，不套用外交部分級表）與原因代碼，未取得或無法判定時等級留空不寫 0，疾管署資料時間不明時留空並標 `cdc_freshness`=`unknown`，更新失敗或最後一次成功下載已超過 26 小時（在按下匯出時判定）標 `stale`，檔名也加上 `-cdc-stale`（欄位見 [DATA_CONTRACT](docs/DATA_CONTRACT.md#trip-csv)）；英文版資訊卡的近期疫情譯文標示「AI translation」或「Translation pending」；門診狀態一律註明「依公告」；健康選項換目的地、關卡、按「清除勾選」或展示機重設即清除。
- **旅遊疫情快查**（[`m.html`](https://ancientsky.github.io/safetravel/m.html)，給自己的手機或電腦）：不載入地圖、字大、搜尋優先的個人版。第一次開啟直接是一般民眾畫面（不必先選身分；民眾首頁最上方有「檢疫同仁入口」；身分在右上角「選單」的「身分」切換，檢疫同仁畫面的標題列有「檢疫」標籤，按它開啟選單；或網址 `?role=officer／public`，套用並記住後 role 會從網址移除，分享出去的連結不帶身分，重新整理保留記住的身分，kiosk 螢幕的網址不變）——**檢疫同仁**：首頁列出未來 60 分鐘來自第二級以上地區的入境班機，搜尋框也能查航班號（`BR384`），國家卡片附今日自該國入境的班機，另有「入境航班」分頁（時段、只看 L2+，桃園可複選檢疫站 A／B／C／D，手機記住，首頁清單也跟著只看選定的檢疫站；每班列出出發國的疾病項目，規則同入境航班看板）；**一般民眾**：熱門目的地、疫情建議與外交部旅遊警示摘要、近 60 天疫情；國家卡在兩種分級之下先列「出發前要做什麼」（完整出國前查詢、找旅醫門診），再來才是近期疫情。檢疫首頁跟著「入境航班」分頁所選的機場；從搜尋結果進入國家卡再按返回，會回到原本的查詢與結果（只存在分頁的瀏覽紀錄，不寫進網址）；窄螢幕手機的文字大小與深淺色收在右上角「選單」。兩者都有「疫情快訊」分頁（近 60 天，可只看第二級以上國家）。手機開啟地圖版時會提示一次改用快查（可關閉）；之後也可從地圖版右上角「**選單**」進入。資料載入失敗時會明說「無法確認」並附疾管署原始頁與重試（不會顯示成「無」）；外交部對部分地區有較高警示時，國家卡片會列出這些地區；航班資料過舊時顯示資料時間；同一則疫情涉及多國時會標示「多國疫情」。疫情分級、外交部警示、疫情快訊與航班各自區分正常／逾期（疾管署資料超過 26 小時，「沒有」改寫成「某時 的舊資料中沒有」）／無法載入／載入中；分級檔讀得到但被截斷（國家數與 `country_count` 不符）或格式錯誤時，與讀取失敗一樣顯示「等級不明」並附疾管署連結，各頁都不會顯示 0；疾管署最近一次更新失敗而沿用的空資料、從未成功下載、或無法確認下載時間的空資料也一樣視為無法判定；下載紀錄沒有明確寫出「成功」（`ok` 不是 true）、或資料時間晚於本裝置時鐘（容許 5 分鐘誤差）時同樣不採信，頁面寫「無法確認是否下載成功」或「資料時間晚於本裝置時鐘，請檢查裝置時間」，不歸咎疾管署，CSV 標 `unknown`；此時資料中沒有列出的地方顯示「等級不明／無法判定」而非「沒有」或 0，「第二級以上」篩選暫停（出國查詢、入境看板、地圖亦同），疫情快訊的「沒有」也依疫情資料的下載紀錄判斷，航班資料時間晚於裝置時鐘時不說「沒有班機」；沿用的資料有內容時照常顯示並註明「沿用 某時 的分級資料」，「沒有」改寫成「某時 的資料中沒有」（免 JavaScript 的基本警示與精簡版依同一規則，資料缺失時寫「無法判定」並附官方連結，不寫「目前沒有」）；最上方資料列「疾管署資料 HH:MM · 查詢 HH:MM · 更新」，按「更新」立即檢查新資料並在原畫面套用，檢查失敗的提示會一直留著；航班資料時間在檢疫首頁、國家卡與入境航班分頁都顯示，逾期或失敗時附機場官方航班資訊連結與重試；多國疫情的國家卡先列逐字摘自疾管署原文的該國段落，同一疾病的較新公告排在舊公告上方並標示「後續更新」；英文版疫情快訊標示「AI translation · Chinese original prevails」或「Translation pending」；中國大陸、香港、澳門的旅遊警示標示為陸委會；城市與機場清單還在載入時搜尋框會說「正在載入」而不是找不到；資料更新後原畫面直接換新，保留國家卡、捲動與焦點；以鍵盤切換底部分頁時焦點移到該頁標題；「多國報導」下方直接顯示完整提醒。 外交部資料中沒有的地點（如格陵蘭、關島），只有在旅遊警示資料最近一次下載成功且未超過 26 小時時才顯示「未發布」；沿用舊資料時註明資料時間，無法確認下載成功時寫「無法判定此地的旅遊警示燈號」並附外交部網站連結。 下載紀錄裡不存在的日期或時間（2 月 30 日、24:00）一律當成讀不到，不會被換算成別的時刻；比畫面上那份資料檔的發布時間還晚的下載紀錄也不採信（出國查詢與 CSV、入境看板、無 JavaScript 頁面與鏡像站檢查同一規則，見 `docs/DATA_CONTRACT.md` 的 Times）。
- **使用說明**（[`help.html`](https://ancientsky.github.io/safetravel/help.html)，給同事與旅客）：每個頁面與功能怎麼用、展示螢幕網址設定、等級說明、各資料來源提供什麼與更新時間、常見問題；中英文、深淺色。手機在地圖頁「選單」、電腦在頁尾都能找到。**新增或修改功能時，請一併更新此頁**。
- **衛教海報輪播**（[`slide.html`](https://ancientsky.github.io/safetravel/slide.html)，給機場檢疫站螢幕）：疾管署衛教海報（伊波拉疫情警示、入境症狀報到、症狀提醒、別把病菌帶回國）以 HTML 重新排版並加上短暫進場動畫，直式 1080×1920／橫式 1920×1080 各有版面，自動縮放到任何螢幕；伊波拉海報的地圖以轉機航線（金夏沙經巴黎或阿布達比轉機來臺）示意、不標地名以免標籤化。海報清單 `web/slides/slides.json` 可設定啟用、起訖日期與停留秒數；**現成的海報圖檔丟進 `web/slides/auto/` 資料夾就會自動上架**（檔名可帶上架／下架日期、秒數、直式／橫式），刪除即下架。螢幕每 5 分鐘自動更新清單；可列印或另存 PDF，並由 GitHub Actions 自動輸出 PNG。邊境暫行措施的海報（如伊波拉警示）必須有下架日與疾管署公告連結，海報上的措施框寫出「本措施至 某日 止（臺灣時間）」、公告日期與公告原文連結及 QR code（公告日期、核對人與核對日待維護者核對公告後填入；未填前海報不加核對字樣，設定面板標示「尚未核對」並列出缺哪幾項）。PNG 下載只提供與目前海報相同版本的圖檔：海報延長或更新後舊圖檔立即停止提供（網站發布時也一併拿掉），到期隔日不再列出，圖檔內記有版本、有效期限與資料來源清單網址。維護方式見 [SLIDES.md](docs/SLIDES.md)。
- **疫區航線監測**：在地圖上顯示疫情城市的直飛航線網（目前的現行監測是金夏沙〔本迪布焦病毒 BDBV 伊波拉疫情〕與烏魯木齊〔中東呼吸症候群 MERS，WHO DON638〕；伊爾庫次克已結束，列為「歷史事件」存檔，可隨時開啟回顧），標出與桃園有直航、可能轉機來臺的航點，以及已通報輸出病例的航點。烏魯木齊與臺灣沒有直飛，所以除了國際、香港直飛航點，另列兩岸定期航班航點與西安這些轉機點；來源未列班次的航點以空心點表示，不計入每月航班。選單另列疫情本身的來源（例如 WHO 疾病爆發新聞）與日期、確認程度、負責人與審查者／審查日。只有疫情已獲確認、已審查且未過複核期限的監測才列為現況；未確認、待審查或過了複核期限的監測列在「不列為現況」之下並標示原因，`?watch=` 連結也只會打開選單。**歷史事件存檔**：已結束的事件把 `data/manual/watch/<id>.json` 的 `status` 設為 `historical`，就會移到選單的「歷史事件（已結束，可開啟回顧）」；預設不顯示，可隨時用開關或 `?watch=<id>` 開啟，地圖以灰色線條並標示「歷史事件（非現況）」，且不會被瀏覽器記住（重新整理即關閉）。
- **繁中／英文**、**深色（預設）／淺色主題**、可開關的**神秘音效**；資料或網站程式更新後畫面會在不打擾使用的時機**自動重新載入**，適合長時間開著的展示螢幕；也可用 [`scripts/mirror/`](docs/MIRROR.md) 部署成署內鏡像站，供 kiosk 使用而不重覆抓取資料。

### 使用說明

**右上角工具列**

| 按鈕 | 功能 |
|---|---|
| EN／中 | 切換語言 |
| 入境航班 | 開關入境航班看板（預設關閉） |
| 出國查詢 | 前往出國前旅遊安全查詢頁（`trip.html`） |
| 快查 | 前往「旅遊疫情快查」（`m.html`）：搜尋優先、字大、不載入地圖，適合自己的電腦與手機（手機版在「選單」裡） |
| Aa 字級 | 切換字體大小：小（100%）→ 標準（112%）→ 大（125%）→ 特大（140%，桌機與牆面螢幕預設），每台螢幕記住；手機預設「標準」；畫面高度不到 900 px（筆電或瀏覽器放大 125% 以上）時「特大」自動以「大」顯示並隱藏統計數字卡。也可用網址 `?text=s／m／l／xl` 固定 |
| 月亮／太陽 | 切換深色／淺色主題 |
| 選單 | 手機與電腦都有：其他頁面（快查、出國前查詢、全螢幕入境航班看板、衛教海報輪播、使用說明）與這頁的功能——**焦點輪播：自動展開完整資訊**、**疫區航線**（開啟監測選單；開啟時選單按鈕出現小紅點）、**音效**（預設關閉）、字級、深淺色、語言，並顯示目前狀態（開關填滿寫「開」、空心寫「關」） |

**手機版選單**：手機上地圖頁的標題列只留「入境航班」和「**選單**」（電腦版另有語言、出國查詢、快查、字級、主題按鈕）；選單列出其他頁面（旅遊疫情快查、出國前查詢、全螢幕入境航班看板、衛教海報輪播，各附一句說明）與這一頁的功能（入境航班看板、疫區航線、字體大小、深色／淺色、English、音效，並顯示目前狀態）。

**其他頁面的選單**：快查、出國前查詢、瘧疾預防用藥試算、全螢幕入境航班看板與使用說明的標題列最右邊也有同一顆「**選單**」（`web/js/site-menu.js`）：列出其他頁面（不含目前這頁）與「顯示設定」——語言、文字大小（小／標準／大／特大）、外觀（淺色／深色），標示目前選項並記住。手機上文字大小與深淺色按鈕只放在選單裡（全螢幕看板的「出國查詢」連結也是），電腦上仍留在標題列。

**快查與出國前查詢互相切換**：兩頁切換時留在同一個國家——快查國家卡的「完整出國前查詢」與出國前查詢資訊卡最下方的「在旅遊疫情快查開啟」互相對應；正在看某國時，選單裡往快查、出國前查詢、地圖的連結（含地圖頁自己的選單）也直接開啟該國。從快查進入出國前查詢時網址帶 `?from=m`，左上角的返回連結改為回到快查的同一個目的地。

**地圖操作**：滾輪縮放、拖曳平移、雙擊重設；按 `/` 跳到搜尋框，`Esc` 關閉國家面板；手機或瀏覽器的「返回」先關閉最上層的選單、入境看板或國家面板，全部關閉後才離開地圖頁。搜尋框可輸入國家、**城市或機場**（中英文名稱、常見俗稱或機場代碼，例如「成田」「曼谷」「名古屋」「NRT」），選取後開啟該國面板（出國前查詢頁的搜尋也一樣）。左上可切換「疫情建議・疾管署／旅遊警示・外交部」圖層；**左下圖例就是等級篩選**：點某一等級只顯示該等級（可複選，「全部」還原），圖例右上 ⌄ 可收合（每台螢幕記住）。**國家面板可拖曳**：按住面板最上方拖到任何位置、右下角調整大小（每台螢幕記住），「放回原位」按鈕（方框圖示）放回右側。右上角「選單」裡的「天氣」開關（預設關閉）會在地圖上疊加中央氣象署 80 個城市的天氣與最高溫，可逐日切換或播放（日期列在寬螢幕位於右上；1399 px 以下與直式螢幕排在圖層切換下方，國家面板開著也看得到；按住左側 ⠿ 可拖到任何位置，每台螢幕記住，方框圖示的按鈕放回原位），國家面板也會多一段「當地天氣預報」；選單裡的「**地圖航線**」開關控制航線動畫，圖例旁的「航線雷達」框（航線開啟時才顯示）預設**只看入境**航線（全部同一顏色），可切到「出入境」；入境航班看板停靠在左側時，圖例收成標題列（點一下展開），航線雷達框疊在它上方、位於看板右側；頁尾來源列只佔一兩行；開著國家面板或入境航班看板時，右下的焦點卡片會自動收起（輪播照常進行；想同時看國家資訊，在「選單」打開「焦點輪播：自動展開完整資訊」）；開啟疫區航線時，圖例會說明虛線代表哪個疫區的直飛航線。手機上單指點選國家、雙指才移動縮放地圖，避免誤觸。滑鼠提示與國家面板一律並列兩種分級；國家面板的「外交部旅遊警示」區塊可展開全文並連回領事事務局原文。

**入境航班看板**

- 選擇**機場**與**檢疫站**（「檢疫站」按鈕可**同時勾選多個**，例如 B 和 C；桃園 A·T1、B·T1、C·T2、D·T2；其他機場只有「全部」）。登機門未定或停靠遠端機坪的航班，會同時列在該航廈的每個檢疫站。
- **查詢時段**（下拉選單）：前後 30 分、60 分（預設）、2 小時，或「全部」（資料涵蓋的前 2 小時～後 4 小時），每台螢幕記住。
- **需注意的班機**：來自第二級（警示）以上地區的班機整列加底色、左側色條加粗；摘要列的「來自 L2+ 地區 N 班 · 只看這些」按一下只列出這些班機，再按一次顯示全部。
- **獨立看板** [`arrivals.html`](https://ancientsky.github.io/safetravel/arrivals.html)：全螢幕的入境航班看板（不載入地圖，適合檢疫站櫃台的平板或螢幕；寬螢幕一班一行、欄位對齊，放不下時分兩欄），點一列開啟該國的出國前查詢卡片。地圖頁看板上的 ↗ 按鈕會以相同機場、檢疫站與時段開啟它。
- **搜尋航班**：輸入航班號碼（`JK202`、`JK-202`、`jk 202` 都可以，共掛班號也找得到）或出發地（`NRT`、`東京`，也認得機場的俗稱與城市名，如 `名古屋`、`Nagoya`、`セントレア` 都能找到「中部」NGO）即可篩選；搜尋時不分檢疫站，並涵蓋前 2 小時到後 4 小時的航班，按 `Esc` 清除。
- 每列顯示：預計／實際抵達時間（表定時間不同時以刪除線標示）、距今分鐘數、出發地城市與國家、**出發國的建議等級與主要疫病**、航班與共掛班號、機型、**登機門／航廈／檢疫站**、**行李轉盤**（桃園機場降落前即已分配；來源尚未提供時寫「未公布」，其他機場的資料沒有轉盤，不顯示）、狀態（準時、延誤、已抵達、取消…）。
- 點一列即開啟該出發國的國家面板；滑鼠移到列上會在地圖上亮出該航線。
- 「**自動捲動**」（預設開啟）：列表以閱讀速度往下捲，到底後回到頂端；移動滑鼠時暫停 8 秒，觸控、滾輪或點擊後暫停 15 秒，游標停在列表上不會擋住捲動。「**大字**」適合牆面螢幕。
- 拖曳標題列可把看板移到任何位置（橫式、直式各自記住），「歸位」按鈕回到預設位置；也可縮小成只剩標題列。
- 資料約每 10 分鐘更新一次（00:00–04:59 約每 30 分鐘），標題「INBOUND」旁顯示資料更新時間（本月 TDX API 用量以小字放在選單最下方）；資料延遲時會變成橘色提示。

**疫區航線監測**：按「疫區航線」→ 打開「金夏沙 FIH」或「烏魯木齊 URC」開關（現行監測；選單下方「歷史事件」的伊爾庫次克可隨時開啟回顧，會標示為非現況）。地圖會縮放到剛打開的航線網，疫區航線是**琥珀色粗線**，並有光點由疫情城市往航點移動（只表示方向，不代表班次；系統設定「減少動態效果」時不顯示），臺灣的入出境航線同時調淡，兩者一眼可分；線越粗代表每月航班越多；**青色航點、線尾轉青色**為與桃園有直航的航點（金夏沙：巴黎、阿布達比），**紅色警示圈**為已通報輸出病例的航點（金夏沙→奈洛比），淡色虛線為清單中列出、但目前無定期班次的航線，**空心航點**為來源未列班次的航點（烏魯木齊的大陸轉機航點；不代表沒有班次，也不計入每月航班）。選單內有航點數、每月航班、各國分布與前五大航點；開啟期間焦點輪播不會移動地圖。

**直接連結（書籤／牆面螢幕用）**

| 網址 | 效果 |
|---|---|
| `…/safetravel/#/country/CD` | 直接開啟某國家面板（ISO 兩碼代碼） |
| `…/safetravel/?arr=TPE-C` | 開啟入境航班看板：桃園、C 檢疫站（`TPE-A`～`TPE-D`；多個檢疫站：`TPE-BC`） |
| `…/safetravel/?arr=KHH` | 其他機場：`TSA` 松山、`KHH` 高雄、`RMQ` 臺中… |
| `…/safetravel/?arr=TPE-C&big=1` | 同上，大字模式 |
| `…/safetravel/arrivals.html?arr=TPE-C&win=30` | 獨立入境航班看板：桃園 C 檢疫站、前後 30 分鐘（`win=30／60／120／all`） |
| `…/safetravel/arrivals.html?arr=TPE-AC&win=all&l2=1` | 看板開啟時先「只看 L2+」（`l2=0` 關閉；不記住）；地圖頁看板的 ↗ 與快查的「全螢幕看板」連結會自動帶上目前的機場、檢疫站、時段與 L2+ 設定 |
| `…/safetravel/?watch=kinshasa` | 開啟金夏沙疫區航線圖；`?watch=urumqi` 開啟烏魯木齊（MERS）航線圖，兩者可合併為 `?watch=kinshasa,urumqi`；`?watch=irkutsk` 開啟歷史事件存檔（標示「歷史事件（非現況）」，不會被記住）；指定未確認或待審查的監測只會打開選單說明原因 |
| `…/safetravel/?layer=mofa` | 以外交部旅遊警示圖層開啟地圖（`cdc` 為疫情建議） |
| `…/safetravel/?wx=1` | 開啟天氣圖層（`?wx=0` 關閉） |
| `…/safetravel/?text=l` | 固定字體大小（`s` 小、`m` 標準、`l` 大、`xl` 特大；不會改掉該螢幕記住的設定） |
| `…/safetravel/?lang=en` | 以英文開啟（`zh` 中文）；每個頁面都可用（地圖、出國前查詢、快查、入境航班看板、使用說明…），不會改掉該螢幕記住的設定；按語言鈕時網址的 `lang` 會跟著更新；站內換頁與返回（地圖→出國查詢、看板→目的地卡、各頁→使用說明、瘧疾試算返回原目的地卡）都沿用同一語言 |
| `…/safetravel/?routes=both` | 航線雷達顯示出入境（預設 `in` 只看入境；不會改掉該螢幕記住的設定） |
| `…/safetravel/?hubs=TPE,KHH` | 航線雷達要畫哪些機場（`TPE` 桃園、`TSA` 松山、`RMQ` 臺中、`TNN` 臺南、`KHH` 高雄，逗號分隔；不寫則用該螢幕上次的選擇，預設桃園；網址值不會儲存） |
| `…/safetravel/?months=6` | 國家面板疫情時間軸的範圍（`3`、`6`、`12`、`24` 個月；不寫則用該螢幕上次的選擇，預設 6） |
| `…/safetravel/?full=1` | 焦點輪播「輪播時自動展開」：輪播時自動開啟並捲動國家面板（`?full=0` 關閉；不會改掉該螢幕記住的設定） |
| `…/safetravel/?osk=1` | 觸控 kiosk 專用**螢幕小鍵盤**：點搜尋框就出現，**預設英數（ABC）**，按「注音」切換注音（大千排列，選字＋聯想詞，地名優先；同一位訪客使用中會保持，鍵盤收起 2 分鐘後下一位訪客又從 ABC 開始），另有常用目的地按鈕；瘧疾預防用藥頁（`malaria.html`）的年齡、體重、藥品單價欄位改跳出**數字鍵盤**；在同一個瀏覽器工作階段內切到出國前查詢頁也有效，`?osk=0` 關閉。左下角另有 **↻ 重設畫面**按鈕：按一下出現「再按一次：重設畫面」，4 秒內再按一次就回到開機時的頁面與設定（訪客拖動、收合、切換的都會還原）。一般電腦與手機不加這個參數就完全不載入 |
| `…/safetravel/?reset=5` | 展示螢幕**閒置自動重設**：有人用過、之後 5 分鐘沒人操作，就回到開機時的頁面與設定（同 ↻ 按鈕）；重設前 10 秒出現提示，碰一下即取消。沒人碰過的螢幕不會重新載入。整個瀏覽工作階段有效，`?reset=0` 關閉；可與 `?osk=1` 合用，也可單獨使用。帶 `?osk=1` 或 `?reset=` 的展示機**只留在本站**：外部連結、電話連結、下載與列印都不執行，只顯示「展示機無法開啟外部網站」；另可用 [`scripts/kiosk/install-policy.sh`](scripts/kiosk/install-policy.sh) 在機器上安裝 Chromium 網址白名單（見 [docs/KIOSK.md](docs/KIOSK.md)） |
| `…/safetravel/?fx=low` | 展示螢幕**省電動畫**：裝飾性的動態（掃描光束、國家光暈呼吸、準星旋轉、閃爍點）停住，航線光點改為每秒更新 15 次，資訊窗底色不透明，自動捲動維持平順，內容與功能不變。帶 `?osk=1` 或 `?reset=` 的展示機**自動套用**；其他電腦連續約 16 秒來不及畫出畫面時（例如 4K 螢幕開 HDR），地圖頁也會自動套用，重新載入後再重新判斷。想一直保留全部動態時加 `?fx=full`。整個瀏覽工作階段有效 |
| `…/safetravel/trip.html#KH` | 出國前查詢頁，直接開啟某目的地資訊卡 |
| `…/safetravel/trip.html?view=weather` | 出國前查詢頁先顯示「天氣預報」分頁（`clinics` 預設、`weather`、`changes`、`all`；也可寫 `trip.html#weather`） |
| `…/safetravel/?ask=1` | 搜尋框旁顯示「要去哪裡？」與常用目的地按鈕（預設不顯示） |
| `…/safetravel/?qr=1` | 國家面板「旅客重點」旁顯示 QR code（預設不顯示） |
| `…/safetravel/?pat=0` | 關閉地圖的等級花紋（預設開啟：次高等級圓點、最高等級斜線，色覺輔助） |
| `…/safetravel/m.html?role=officer` | 快查頁直接以檢疫同仁身分開啟（`public` 一般民眾；套用後 `role` 從網址移除）；`m.html#/c/JP` 直接開啟某國 |
| `…/safetravel/slide.html?interval=8&orient=landscape` | 衛教海報輪播：每張 8 秒、橫式（`orient=portrait`／`auto`；預設 `auto` 依螢幕長寬） |
| `…/safetravel/slide.html?only=ebola-drc-zh,report-zh&lang=zh` | 只播指定海報／只播中文與雙語海報（見 [SLIDES.md](docs/SLIDES.md)） |

參數可以合併，例如 `?arr=TPE-C&big=1&watch=kinshasa`。

**牆面螢幕建議**

- **橫式**：入境航班看板停靠在左側，地圖自動移到右邊，國家面板從右側打開，兩者並排。
- **直式**：看板停靠在上方，地圖重新排在下方；國家面板打開時看板會縮到面板左側，輪播放大的國家也會避開看板。
- 開啟「輪播時自動展開」（焦點卡片上的開關，或「選單」→「焦點輪播：自動展開完整資訊」，或網址 `?full=1`）與「自動捲動」即可無人值守輪播。疫情資料更新或網站程式更新時，頁面都會在不打擾使用的時機自動重新載入（入境航班的 10 分鐘更新不會重新載入頁面）。出國前查詢頁（無人操作 5 分鐘後）與海報輪播（換下一張海報時）也一樣會自動更新。

### 資料更新排程

| 時間（台北） | 工作 | 觸發方式 |
|---|---|---|
| 每天 11:17、21:17 | 抓疾管署 CSV、TPE 航班、外交部旅遊警示、中央氣象署全球都市天氣預報與數個國家的疾管署國際旅遊處方箋網頁 → SQLite（含警示等級變動紀錄）→ 匯出 JSON → 部署 | cron-job.org → `update-data.yml` |
| 每天 11:52 | 翻譯新的疫情資訊與外交部旅遊警示摘要、更新各國兩年總覽與新病名（Claude 排程；無須 Gemini） | Claude Code 排程（[docs/TRANSLATION_GUIDE.md](docs/TRANSLATION_GUIDE.md)） |
| 陸委會宣布調整時 | 更新中國大陸、香港、澳門燈號（陸委會網站擋自動抓取） | 人工編輯 `data/manual/mac_warnings.json` |
| 每月（疾管署更新開放資料後） | 旅遊醫學門診與國際旅遊處方箋 CSV（`od.cdc.gov.tw` 擋 GitHub 主機）；各國處方箋網頁則隨每天兩次的更新自動檢查 | 人工上傳到 `data/raw/travelmed/`（見該資料夾 README） |
| 05:00–23:59 每 10 分鐘；00:00–04:59 每 30 分鐘 | 入境航班（TDX，一次呼叫涵蓋全台機場）→ 直接發布到 Pages | cron-job.org → `arrivals.yml` |

GitHub 內建的 `schedule` 在本 repo 實測會晚 4.5–8.5 小時才執行，因此已移除，改由 cron-job.org 透過 `workflow_dispatch` 準時觸發（設定方式：[docs/ARRIVALS_SETUP.md](docs/ARRIVALS_SETUP.md)）。入境航班每次執行前會先檢查資料新舊與本月用量（不耗 API 額度），TDX 免費方案每月 4,500 次內預留約 12% 緩衝。

### 架構

```mermaid
flowchart LR
  subgraph Sources[資料來源]
    A[疾管署 旅遊建議等級 CSV]
    B[疾管署 國際疫情資訊 CSV]
    T[交通部 TDX FIDS<br/>TPE 航班 · 全台入境航班]
    M[FlightConnections<br/>疫區直飛航線]
    W[外交部領事事務局<br/>旅遊警示 列表＋RSS]
    MC[陸委會燈號<br/>人工維護]
  end
  CJ[cron-job.org] -->|workflow_dispatch| U
  CJ -->|每 10 分鐘| R
  subgraph Actions[GitHub Actions]
    U[update-data.yml<br/>fetch → SQLite → export] 
    R[arrivals.yml<br/>guard → TDX → arrivals.json]
  end
  CL[Claude 每日排程<br/>翻譯 · 摘要 · 旅遊警示英譯] -->|commit| DB[(data/safetravel.db)]
  A --> U
  B --> U
  T --> U
  T --> R
  M --> U
  W --> U
  MC --> U
  U --> DB
  U --> J[(web/data/*.json)]
  R --> P
  J --> P[GitHub Pages<br/>index.html 地圖 · trip.html 查詢頁]
```

- **pipeline/**（Python）：`fetch` 抓資料 → `load` 寫入 SQLite（歷史與翻譯快取）→ `enrich`（選用 Gemini）→ `export` 輸出 `web/data/*.json`；`mofa` 處理外交部／陸委會旅遊警示（`warnings.json`）；`arrivals` 產生入境航班；`watch` 產生疫區航線；`pending`／`import_translations.py` 供每日翻譯排程取出與匯入待翻文字；`validate` 依資料合約檢查所有輸出。
- **web/**：無建置步驟的 ES modules，D3 v7（只打包用到的函式，清單見 `scripts/d3-entry.mjs`）與 topojson-client 已 vendor 於 `web/vendor/`，以相對路徑部署在 `/safetravel/` 子路徑，CSP 限制只連自身網域。
- 詳細設計：[ARCHITECTURE](docs/ARCHITECTURE.md) · 資料合約：[DATA_CONTRACT](docs/DATA_CONTRACT.md) · 入境航班設計：[ARRIVALS](docs/ARRIVALS.md) · 設定步驟：[ARRIVALS_SETUP](docs/ARRIVALS_SETUP.md) · 旅遊警示：[WARNINGS](docs/WARNINGS.md) · 翻譯排程：[TRANSLATION_GUIDE](docs/TRANSLATION_GUIDE.md) · 維運：[OPERATIONS](docs/OPERATIONS.md)

### 署內鏡像站

要在署內 Linux 主機（nginx）提供同一個網站給 kiosk 使用、又不重覆抓取資料：署內主機每 5 分鐘從 GitHub 複製已處理好的網站（`scripts/mirror/`：同步程式、systemd timer、nginx 設定、憑證安裝工具、安裝程式），不連任何資料來源、不需要 API 金鑰。安裝、nginx 設定、30–50 台 kiosk 的建議規格與維運方式見 [docs/MIRROR.md](docs/MIRROR.md)。Ubuntu Server 26.04 的逐步部署步驟（憑證安裝、系統自動更新、防火牆申請清單）見 [docs/MIRROR_UBUNTU2604.md](docs/MIRROR_UBUNTU2604.md)。鏡像的 `--check` 與 `status.json` 會逐項回報同步、主機時鐘、資料、疾管署、航班、資料來源清單、入境看板與版本的狀態（`status.json` 另有 `valid_until`：過了這個時間仍未更新，就表示同步已停）；入境航班檔與資料流程的驗證用同一套規則，逐一核對每個機場的班數與屬於它的航班列，不只比總數；容量與故障演練（多台 kiosk 同時開機、來源故障、退避與復原）見 [docs/DRILL.md](docs/DRILL.md)，演練只能對本機或維護者核准的鏡像測試主機執行（核准的主機名稱待維護者填入）。

### 資料來源

| 資料 | 來源 |
|---|---|
| 國際旅遊疫情建議等級（全歷史） | 疾管署 `CountryEpidLevel/ExportCSV`（完整網址見 [ARCHITECTURE.md](docs/ARCHITECTURE.md#data-sources)） |
| 國際重要疫情資訊（約兩年） | 疾管署 `TravelEpidemic/ExportCSV` |
| 桃園機場航線、全台入境航班 | [交通部 TDX 運輸資料流通服務](https://tdx.transportdata.tw/) FIDS API（`/v2/Air/FIDS/Airport/TPE`、`/v2/Air/FIDS/Airport/Arrival`） |
| 國外旅遊警示分級 | [外交部領事事務局](https://www.boca.gov.tw/sp-trwa-list-1.html)列表頁與 RSS（每日兩次，見 [WARNINGS.md](docs/WARNINGS.md)） |
| 中國大陸、香港、澳門旅遊警示 | [陸委會](https://www.mac.gov.tw/News.aspx?n=E0243AD02975213D&sms=EF1DC35EB9749B36)：網站有 Cloudflare 驗證，燈號以人工維護於 `data/manual/mac_warnings.json` |
| 國際旅遊處方箋、旅遊醫學門診 | 疾管署開放資料 `od.cdc.gov.tw/quarantine/`（TMPrescription、TMClinicsList、ClinicsTime，每月；GitHub 主機連不上，由人工上傳到 `data/raw/travelmed/`）與各國[國際旅遊處方箋網頁](https://www.cdc.gov.tw/Internationaltravel/Index/ZkNLTkRxQ0NyQmc5Rk50dmZZZlI2Zz09)（每次更新檢查數個國家），見 [TRAVELMED.md](docs/TRAVELMED.md) |
| 全球都市天氣預報 | [中央氣象署開放資料 F-C0032-007](https://opendata.cwa.gov.tw/dataset/forecast/F-C0032-007)（需 API 授權碼，存於 Secret `CWA`）；城市英文名與國家對應見 `data/manual/cwa_cities.json` |
| 疫區直飛航線（伊爾庫次克、金夏沙） | [FlightConnections](https://www.flightconnections.com/)：直飛航點與每月航班數，整理於 `data/manual/watch/`（2026-10） |
| 疫區直飛航線（烏魯木齊） | 新疆機場與直飛航線報告（2026/27 冬春航季，資料日 2026-12-21）：營運中的國際、香港直飛航點與兩岸轉機航點；每月班次由報告的每週班次換算（區間取下限），大陸航點報告未列班次。疫情來源為 [WHO DON638](https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON638) |
| 機場座標 | [OpenFlights `airports.dat`](https://openflights.org/data.html) |
| 世界地圖、國家代碼與名稱 | [world-atlas](https://github.com/topojson/world-atlas)（50m／110m）、[world-countries](https://github.com/mledoze/countries) |
| 前端函式庫 | [D3 v7](https://d3js.org/)、[topojson-client](https://github.com/topojson/topojson-client) |

### 旅遊建議等級如何計算

1. **每列是一則公告**：目前狀態取 `(疾病, ISO 代碼, 行政區)` 的最新一列；最新一列為「解除」即不顯示。同一生效時間的多列以疾管署最新檔案為準：仍列在最新檔案的一列優先（同時間先解除、後又撤回解除，就恢復原等級），其次是較晚重新列出的一列，最後才看檔案順序；等級高低不影響判斷。疾管署對同一地方、同一時間列出兩種等級時，由維護者到疾管署網站查證並記在 `data/manual/alert_resolutions.json`（目前：德國、西班牙 M痘 為第一級）；疾管署資料一有變動，這筆紀錄就不再套用。
2. **COVID-19 舊名稱不計**：「嚴重特殊傳染性肺炎」整個捨棄，只計 2023-11-01 起的「新冠併發重症」。
3. **全球建議要經維護者核對疾管署網站**：只有 `data/manual/global_scope.json` 中記下來源網址、頁面文字、核對人、核對日的宣告才標示為「全球」。目前一項：「新冠併發重症」第一級——疾管署國際旅遊疫情建議等級頁的「國家/區域」欄列為「全球」，維護者於 2026-12-20 登記（`apply_to_unlisted: true`）。這項登記只對核對過的那一版公告有效（`effective`：生效日 2023-11-01）；疾管署解除或重新發布（生效日改變）時，「全球」標示與延伸到未列地方都會停止，直到維護者重新核對（`python -m pipeline validate` 會提出 WARNING，`alerts-report` 列在 `stale_declarations`）。只有該版公告的全國性資料列標示全球；同疾病同等級的地區建議（即使同日生效）與單一國家另行發布的建議不標示。各頁註明「疾管署官網列為全球」。疾管署開放資料逐國清單列出 244 個地方；本站國家清單中清單沒列的 11 個地方（南極洲、奧蘭群島、布維島、根西島、赫德島和麥當勞群島、馬恩島、澤西島、巴勒斯坦地區、聖赫勒拿、斯瓦爾巴特、法國南部和南極土地）可能是漏列，也顯示第一級，並註明「疾管署官網把這項建議列為「全球」；疾管署的逐國清單沒有列出此地。」（`alerts.json` 該列 `unlisted: true`；`python -m pipeline alerts-report` 的 `global_unlisted` 列出這些地方，供反映給疾管署）。清單對某地已列同一疾病的其他等級、解除或部分地區時照疾管署所列；台灣不套用。沒有核對紀錄、只是列於 150 個以上地方的建議仍是各國各自的建議（`status: "unconfirmed"`）。列於 150 個以上地方的建議（含這項）不佔入境看板的三個疾病標籤與焦點輪播，僅是顯示取捨。疾管署把法屬聖巴瑟米、法屬聖馬丁的國碼印成瓜地洛普（GP），依地名對回各自的國碼（`data/manual/territories.json` 的 `_name_fix`）。
4. **國家等級取最高值**：含次級行政區（例如中國大陸的北京市）。同疾病同等級的多個省分合併成一組顯示。只有地區代碼（`ISO3166_2`）、沒有地區名稱的資料列是地方建議，顯示為「未具名地區 CN-GD」，不當成全國或全球建議，也不會取代該國的全國建議；地區名稱為空白、「-」或「NA」都算沒有名稱；代碼只是該國本身的代碼（例如納米比亞的 `NA`）時仍是全國建議。
5. **代碼**：納米比亞的 ISO 代碼是 `NA`，讀取時必須保留為字串；沒有代碼的地區以 `data/manual/territories.json` 對應，仍對應不到者（例如索馬利蘭 `SMLL`）列為「未對應」。
6. **舊檔不當新檔**：疾管署網站回應了、但檔案最新一筆的生效時間比手上的快照還早（舊版檔案），就不採用，保留較新的快照，並和下載失敗一樣在各頁、`meta.json`（`error: "rolled_back"`）、`sources.json` 與離線鏡像標示「沿用」。同一份較舊的檔案連續 3 次下載、持續 24 小時以上都不變時，視為疾管署撤回了較新的資料而改採用它（`meta.json` 記 `accepted_rollback_at`，檢查時列出警告）；維護者也可在手動執行 Update data 時勾選 `accept_rollback` 立即採用。

### 旅遊警示如何呈現

1. **兩種分級分開呈現**：疾管署評估傳染病風險（三級），外交部評估整體安全（四色）；地圖一次只依一種上色，提示框、國家面板與 `trip.html` 一律同時列出兩者並註明機關（國家面板：最上方是目前圖層的等級，下一行是另一機關的），不合併成單一分數。
2. **國家燈號取「全境」等級**：外交部只對部分地區發布較高警示時（例如柬埔寨全境橙色、柬泰邊境省份紅色），地圖以虛線標示「部分地區較高」，面板逐一列出各地區等級。
3. **對應國家代碼**：外交部列表頁提供地區所屬國家，依 `data/manual/boca_names.json` → 國家名稱表 → 疾管署名稱比對成 ISO 代碼；對應不到者（目前只有索馬利蘭）列為「未對應」。
4. **陸港澳**：由陸委會發布，網站擋自動抓取，燈號以人工維護於 `data/manual/mac_warnings.json`，畫面上標示最後核對日期。
5. **變動紀錄**：每次更新與前次比對，等級變動、新增或撤銷都記錄在 SQLite，`trip.html` 的「近期變動」列出近 60 天的變動。
6. **英文**：外交部只發布中文；摘要與地區名稱由每日排程翻譯（非官方英譯），「展開全文」顯示中文原文。

### 本機開發

需要 **Python 3.14**（`.python-version`）與 **Node.js 26**（`.nvmrc`，目前 26.15.1）；GitHub Actions 使用相同版本。

```bash
python -m pip install -r pipeline/requirements.txt
python -m pipeline run --offline          # 只用 data/raw/ 的離線樣本：不連網、不呼叫 AI
python -m pipeline export                 # 由 SQLite 重新匯出 JSON（也會重建 watch.json）
python -m pipeline arrivals --offline data/raw/flights/probe3/tdx_fids_tpe.json --shift-to-now   # 入境航班樣本
python -m pipeline watch                  # 重建疫區航線 web/data/watch.json
python -m pipeline warnings               # 重建旅遊警示 web/data/warnings.json（用 data/raw/boca/ 的樣本）
python -m pipeline pending --out /tmp/pend   # 列出待翻譯的疫情資訊與旅遊警示（翻譯流程見 TRANSLATION_GUIDE）
python -m pipeline pending --out /tmp/pend --only overviews   # 匯入譯文後只重寫 AI 概況的輸入與 hashes.json（寫好的概況須帶回輸入的 "v"）
python -m pipeline.import_translations review   # 列出因事實檢查被擋下、顯示中文的譯文與 AI 概況（數字或意思不符、數字配錯國家／年份／疾病、英文裡留有中文等）；--accept KEY|ISO --reviewer 姓名 記錄人工核對（複核單位：OASIS）；--out 檔.html|.csv 另存離線複核單（不寫 web/、不接受任何項目）
python -m pipeline alerts-report --conflicts     # 每個疾病／地點採用哪一筆疾管署建議與原因（JSON）
python -m pipeline static                 # 重建 web/data/sources.json（唯一的來源與授權清單）與可讀版 sources.html、static.html 與 static-brief.html（免 JavaScript 版本）
python -m pipeline validate               # 依資料合約檢查 web/data
python -m pytest pipeline/tests -q        # 單元測試（CI 也會跑）
python3 tests/drill/drill.py --quick       # 容量與故障演練（只限本機或核准的鏡像測試主機，見 docs/DRILL.md）
python -m http.server -d web 8080         # 預覽：http://localhost:8080/
node tests/smoke.mjs http://localhost:8080/            # 主站冒煙測試（需 Playwright 與 Chromium）
node tests/trip-smoke.mjs http://localhost:8080/trip.html   # 出國前查詢頁冒煙測試
node tests/malaria-smoke.mjs http://localhost:8080/malaria.html   # 瘧疾預防用藥試算（試行版）冒煙測試
node tests/malaria-calc.test.mjs                                   # 瘧疾用藥邏輯對照疾管署原文（不需瀏覽器；部署前也會跑）
node tests/slide-smoke.mjs http://localhost:8080/slide.html # 衛教海報輪播冒煙測試
node tests/nojs-smoke.mjs http://localhost:8080/          # 關閉 JavaScript 時各頁的基本警示框與使用說明
node tests/backoff-smoke.mjs http://localhost:8080/       # 輪詢錯開與錯誤時退避（假時鐘）
node tests/bootguard-smoke.mjs http://localhost:8080/     # 開機防護：舊版快取、20 秒首次載入期限
node tests/sourceclock-smoke.mjs http://localhost:8080/   # 疾管署下載時間戳記與資料列
node --test tests/poll.test.mjs                           # js/poll.js 單元測試（不需瀏覽器）
node --test tests/fx-watch.test.mjs                       # 電腦跟不上時的判斷與捲動追趕（不需瀏覽器）
node tests/trip-csv.test.mjs                              # 出國查詢 CSV 格式（不需瀏覽器；部署前也會跑）
node tests/cdc-trust.test.mjs                             # 疾管署下載紀錄何時可採信「沒有」、不存在的日期時間（tests/fixtures/iso-times.json）（不需瀏覽器；部署前也會跑）
node scripts/export-slides.mjs http://localhost:8080/       # 輸出海報 PNG 到 web/slides/export/（加 --pdf-dir 目錄 另存 PDF）
npm ci && npm run vendor && node scripts/check-d3.mjs  # 重建 web/vendor/（D3 只打包 scripts/d3-entry.mjs 列出的函式）
```

前端要用新的 D3 函式時，先加到 `scripts/d3-entry.mjs` 再執行 `npm run vendor`；部署流程會執行 `scripts/check-d3.mjs`，用到未打包的函式就會擋下部署。

新增疫區航線：在 `data/manual/watch/` 放一份 `<id>.json`（城市、原因、來源、日期）與對應的航線 CSV（`Country,City_Airport,IATA,Monthly_Flights,City_zh`；來源只列每週班次時改用 `Weekly_Flights`，兩欄都空白表示來源未列班次），執行 `python -m pipeline watch`，選單就會多一個開關；填上 `reviewed_by`、`reviewed_on` 之後才會畫在地圖上。格式見 [DATA_CONTRACT.md](docs/DATA_CONTRACT.md#watchjson-outbreak-route-watch)。

### GitHub 設定檢查清單

- [ ] **Pages**：Settings → Pages → Source 選 **GitHub Actions**。
- [ ] **Workflow 權限**：Settings → Actions → General → Workflow permissions 允許讀寫（`update-data.yml` 會 commit 資料）。
- [ ] **中央氣象署授權碼**：Secret `CWA`（全球都市天氣預報；沒有時沿用上次下載的資料）。
- [ ] **TDX 金鑰**：Secrets 新增 `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`（入境航班需要；TPE 航線沒有金鑰時以匿名額度呼叫）。選填變數 `ARRIVALS_MONTHLY_CAP`（預設 4200）。
- [ ] **外部排程**：建立只有「Actions 讀寫」權限的 fine-grained PAT，在 cron-job.org 設定兩個排程（步驟見 [docs/ARRIVALS_SETUP.md](docs/ARRIVALS_SETUP.md)）。PAT 到期前記得更換。
- [ ] **翻譯**：預設由每日 Claude 排程處理（疫情資訊、各國總覽、病名、外交部旅遊警示摘要）；若改用 Gemini，設定變數 `AI_PROVIDER=gemini` 與 Secret `GEMINI_API_KEY`（選填 `GEMINI_MODEL`）。
- [ ] **陸委會燈號**：陸委會調整中國大陸、香港、澳門旅遊警示時，更新 `data/manual/mac_warnings.json` 的燈號、日期、摘要與 `confirmed`（核對日期）。
- [ ] **旅遊醫學資料（每月）**：在臺灣的網路下載 `od.cdc.gov.tw/quarantine/` 的 `TMClinicsList.csv`、`ClinicsTime.csv`、`TMPrescription.csv`，上傳到 `data/raw/travelmed/`（檔名不變）。
- [ ] **手動執行**：Actions → *Update data* 或 *Arrivals board* → Run workflow。

### 免責聲明

本網站為非官方的資料整理與視覺化專案，**不構成醫療建議**。旅遊健康相關決策請以**臺灣疾病管制署（<https://www.cdc.gov.tw/>）**及當地主管機關公告為準；旅遊安全請以**外交部領事事務局（<https://www.boca.gov.tw/>）**與**陸委會**最新公告為準，旅遊警示僅供參考，不具退費、保險等法律拘束力。AI 翻譯與摘要可能有誤，請以原文為準；航班資料以機場與航空公司公告為準。資料可能因來源延遲或格式變更而不完整。

### 授權

- **程式碼**：著作權屬衛生福利部疾病管制署，依 [Apache License 2.0](LICENSE) 授權；著作權與第三方元件說明見 [NOTICE](NOTICE)。
- **資料**：疾管署、外交部領事事務局、中央氣象署與交通部 TDX 資料依[政府資料開放授權條款](https://data.gov.tw/license)使用，陸委會燈號摘錄自其公告，著作權屬原機關所有；使用時請標示來源與資料時間。
- **第三方資料**：`web/data/airports.json` 衍生自 [OpenFlights](https://openflights.org/data.html) 機場資料、`web/data/countries.json` 衍生自 [world-countries](https://github.com/mledoze/countries)，兩者依 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 提供（請標示來源）；世界地圖輪廓來自 [world-atlas](https://github.com/topojson/world-atlas)（Natural Earth，公眾領域）；D3、topojson-client 為 ISC 授權。疫區航線的每月航班數為人工自 [FlightConnections](https://www.flightconnections.com/) 摘錄，僅列少量航點，轉載範圍尚待確認。以上各來源也列在使用說明「資料來源」表；每個資料檔的大小、SHA-256、資料時間、來源與授權列在 `web/data/sources.json`，可讀版為 [資料來源與授權清單](https://ancientsky.github.io/safetravel/data/sources.html)（`web/data/sources.html`，另列各頁下載檔：出國前查詢 CSV、衛教海報 PNG、瘧疾試算日曆檔；各下載按鈕旁都連到這份清單），不需 JavaScript 的精簡版為 `web/data/static.html`。

---

## English

### What is this

SafeTravel TW is a static GitHub Pages dashboard that combines Taiwan CDC (TCDC) international travel-health advisories and epidemic digests, the Ministry of Foreign Affairs (MOFA/BOCA) travel warnings (Mainland Affairs Council ratings for mainland China, Hong Kong and Macau) and live flight data from Taiwan's Ministry of Transportation (TDX), plus a pre-trip lookup page for travellers and travel agencies:

- **Advisory map** coloured by each country's highest active level (Level 1 Watch, 2 Alert, 3 Warning); lifted advisories are removed.
- **Country panel** opening with three plain lines for travellers (health, safety, before you go) — plus, with `?qr=1`, a **QR code** that opens the destination's trip check on a phone (off by default) — then every active advisory (provinces with the same disease grouped), an AI two-year overview and an epidemic timeline (past 6 months by default; 3 / 6 / 12 / 24 months, remembered per screen; zh/en, full text, link to the TCDC original).
- **Spotlight tour** that presents a country every 15 s, optionally opening the full panel and auto-scrolling it at the arrivals board's reading pace; while the panel is open its tour bar carries the auto-scroll switch and a *Compact* button back to the corner-card tour. Switches spell out On / Off and take effect at once. “Auto-open on tour” is also in the Menu (reachable while the card is hidden by an open board), or `?full=1` for kiosks.
- **TPE route radar**: animated routes for today's Taoyuan Airport arrivals (inbound only by default; switch to both ways).
- **Inbound flights board** for airport quarantine stations: international passenger flights arriving within ±60 minutes (or ±30, ±2 h, all), flights from level 2+ areas highlighted, also as a map-free full-screen page (`arrivals.html`), filtered by airport and checkpoint (Taoyuan A/B = Terminal 1, C/D = Terminal 2; a flight whose bags are claimed in the other terminal is listed at the checkpoint its passengers pass: T1 C→B, D→A; T2 A→D, B→C), with the origin country's advisory level and up to three diseases to screen for (the third only when it fits; level 3 → 2 → 1, vector-borne and respiratory first within a level). Suvarnabhumi (BKK) is called 曼谷 in Chinese, Don Mueang (DMK) 曼谷廊曼. Cancelled flights are listed separately (no countdown, not counted as L2+); if the advisory levels fail to load the board says so, links the CDC level page and pauses the L2+ filter. The board and the poster carousel carry a “SafeTravel TW” header with their sources (Taiwan CDC, MOFA, MOTC TDX; official announcements prevail). Flight data without a readable update time counts as "data time unknown" with the same warning; a board left open updates in place on new data, keeping focus.
- **Travel-warning layer**: switch the map to the MOFA (BOCA) travel warning levels (grey, yellow, orange, red; mainland China, Hong Kong and Macau use the MAC rating). They rate overall safety — crime, conflict, disasters — and are shown beside, never merged with, the CDC health advisories; countries rated higher in some areas get a dashed outline. The English UI shows unofficial English translations of the MOFA summaries; the full text is the Chinese original.
- **Pre-trip safety check** ([`trip.html`](https://ancientsky.github.io/safetravel/trip.html), for travellers and travel agencies): search a destination to see both official ratings side by side, regional warnings and recent epidemic news; plus a three-layer world map (travel warnings / health notices / weather: each city's weather and high on the map, day by day or played), a **world-city weather forecast** (CWA, 80 cities × 7 days, region filter, °C/°F; a city opens its country card, which also lists the local forecast), recent changes and an all-destinations table (filter, sort, CSV export with the CDC national level and data time, print). The card adds **health preparation** from Taiwan CDC's travel prescription (where malaria prophylaxis needs a doctor's assessment, a table marked unofficial shows the drugs' timing and opens the draft, unofficial malaria calculator `malaria.html` (country prefilled, a “Fill in your trip” shortcut, its back link returns to the card); vaccines and preventive medicine with CDC's explanation and entry rules, local diseases by route of transmission with prevention advice, tap-to-call emergency numbers; pick *infants, pregnancy, chronic illness, weakened immunity, long stay* or *aid worker* for CDC's extra notes), and the page lists **travel medicine clinics** (CDC's 33 contract hospitals: city, “session now (per schedule; check public holidays)” and mpox-vaccine filters, nearest first, weekly session grid, phone and map). Light theme by default. On phones the section buttons stay at the top, long lists start short (6 clinics, 6 cities, 8 destinations, “Show all”), a button returns to the top and Back closes the card instead of leaving the page. The CSV is a research layout (`safetravel-trip-csv/3`): fixed English column names and a schema-version column, byte-identical from the Chinese and English pages, only the rows the table shows; each source has a status (`ok` / `not_listed` / `unavailable` / `unknown`: no entry for the place in data whose download cannot be confirmed; MOFA and Taiwan CDC are each judged by their own download record, and any sign of reused data rules out `current`; mainland China, Hong Kong and Macau without their Mainland Affairs Council entry are `unknown`, never judged by the MOFA table) and a reason code, unread or undeterminable levels stay empty (never 0), and an unknown CDC data time stays empty with `cdc_freshness` = `unknown`, and a failed refresh or a last successful download 26 hours old or more (judged when you export) gives `stale` and a `-cdc-stale` file name (columns in [DATA_CONTRACT](docs/DATA_CONTRACT.md#trip-csv)); in English the card labels its recent-outbreak translations “AI translation” or “Translation pending”; clinic statuses always say "per published hours"; health picks clear on another destination, closing the card, "Clear picks" or a kiosk reset.
- **Travel health quick check** ([`m.html`](https://ancientsky.github.io/safetravel/m.html), for your own phone or computer): no map, large text, search first. A first visit opens as a traveller with no role dialog (a “Quarantine staff” button tops the traveller home; the role is switched under “Role” in the Menu, and the staff view shows a “Staff” tag in the header that opens it; or `?role=officer|public`, which is applied, remembered and then dropped from the address, so shared links carry no role and a reload keeps the remembered one; kiosk screens keep their address) — **quarantine staff** see flights arriving from level 2+ areas in the next 60 minutes, can search flight numbers (`BR384`), get today's flights from the country on its card and an *Arrivals* tab (time window, L2+ only; each flight lists its origin country's diseases like the arrivals board); **travellers** get search, 8 popular destinations (“More destinations”) and the level 3 / 2 lists behind one button; the card puts “Before you go” (full trip check, travel clinics) right under the two ratings, before news. The staff home follows the airport chosen on the Arrivals tab; Back after a search returns to the same query and results (kept in tab history, never in the URL); on narrow phones text size and theme are in the Menu at the top right. Both have an *Outbreaks* tab (last 60 days, optionally level 2+ countries only). Phones opening the map page are offered the quick check once (dismissible); it is also in the map page's **Menu**. A failed load says “cannot confirm” with the CDC source page and a retry (never “none”); MOFA areas rated above the national level are listed on the country card; stale flight data shows its time; outbreak items covering several countries are tagged “multi-country”. levels, MOFA warnings, news and flights each tell current / out of date (CDC data over 26 h old: “none” becomes “none in the old data of …”) / could not be loaded / loading apart; a level file that loads but is cut off (country count differs from `country_count`) or malformed counts as unavailable — "level unknown" with the CDC link, never 0, on every page; so does an empty file kept after a failed or never-successful Taiwan CDC update, or one whose download time cannot be confirmed, or whose download record does not say the download succeeded (`ok` not true) or carries a time later than the device clock (5 min tolerance) — worded “cannot confirm the download” or “data time later than this device's clock; check the device time”, never blamed on Taiwan CDC, and `unknown` in the CSV; then a place the data does not list reads “level unknown / cannot be determined”, never “none” or 0, and Level 2+ filters are paused (also on the trip check, board and map); “no outbreak news” follows the outbreak data's own download record, and a flight data time later than the device clock never reads “no flights”; while a kept file with content is shown marked “levels from …” and its “none” becomes “none in the data of …” (the no-JavaScript brief and basic page follow the same rule: missing data reads “cannot be determined” with the official link, never “none”); a data line at the top reads “CDC data HH:MM · checked HH:MM · Update”, and “Update” checks at once and applies new data in place, while a failed check keeps its notice; the flight data time shows on the officer home, card and Arrivals tab, with the airport's own flight page and a retry when late or failed; a multi-country report on a country card first quotes that country's passage of the CDC text, and a newer notice on the same disease sits above the older one as a “Later update”; English news is labelled “AI translation · Chinese original prevails” or “Translation pending”; China / Hong Kong / Macau warnings are labelled MAC; search says "loading" while the place list loads instead of "no results"; new data is applied in place, keeping the card, scroll and focus; keyboard tab changes move focus to the view heading; multi-country reports show the full reminder. For a place the MOFA data does not list (Greenland, Guam), the card says “None” only when the travel-warning data’s latest download succeeded less than 26 hours ago; reused or older data is dated, and when a successful download cannot be confirmed the card says the warning level cannot be determined, with a link to the MOFA website. A date or time in a download record that does not exist (30 February, 24:00) counts as unreadable and is never converted into another moment, and a record of a download later than the publish time of the data file on screen is not trusted (the same rule on the trip check and its CSV, the arrivals board, the pages without JavaScript and the mirror check; see Times in `docs/DATA_CONTRACT.md`).
- **Help** ([`help.html`](https://ancientsky.github.io/safetravel/help.html), for staff and travellers): how every page and feature works, kiosk URL settings, what the levels mean, what each source provides and when it updates, FAQ; zh/en, light/dark. In the phone menu and the footer. **Update it whenever a feature changes.**
- **Health poster carousel** ([`slide.html`](https://ancientsky.github.io/safetravel/slide.html), for airport quarantine-station screens): Taiwan CDC health-education posters (Ebola alert, report symptoms on arrival, symptom guide, don't bring germs back) rebuilt as live HTML with short entrance animations, with separate portrait 1080×1920 and landscape 1920×1080 layouts scaled to any screen. The Ebola poster's map shows the real connecting itineraries (Kinshasa via Paris or Abu Dhabi to Taiwan) without place names, to avoid stigmatising cities. The playlist `web/slides/slides.json` sets active flags, date windows and per-poster durations; **a finished poster image dropped into `web/slides/auto/` is published automatically** (dates, seconds and portrait/landscape pairing ride in the file name) and deleting it retires it. Screens re-read the playlist every 5 minutes. Printable / save as PDF, with PNG exports built by GitHub Actions. A temporary border-measure poster (such as the Ebola alert) must carry an end date and a Taiwan CDC notice link; its measure box shows “This measure applies until … (Taiwan time)”, the notice date and the notice link with a QR code (the notice date, checker and check date are to be filled in by the maintainer after checking the notice; until then the poster carries no check line and the settings panel marks it “not checked yet” with what is missing). PNG downloads are offered only for the current version of a poster: after an extension or any change the old images stop being offered at once (and are left out of the published site), an expired poster's images are gone the next day, and each image records its version, end date and the address of the sources list. See [SLIDES.md](docs/SLIDES.md).
- **Outbreak route watch**: the direct-flight networks of outbreak cities (the current watches are Kinshasa — Bundibugyo virus (BDBV) Ebola — and Urumqi — MERS, WHO DON638; Irkutsk is over and kept as a past event in the archive, which can be opened at any time), highlighting destinations that also fly to Taoyuan and destinations with a reported exported case. There is no direct flight between Urumqi and Taiwan, so that set lists the direct international and Hong Kong destinations plus the mainland transfer points (the cross-strait scheduled points and Xi'an); destinations the source lists without a frequency are drawn with a hollow dot and are not counted in flights per month. The menu cites the outbreak source itself (e.g. WHO Disease Outbreak News) with its date, the confirmation level, owner and reviewer / review date. Only a confirmed, reviewed watch before its review date counts as current; unconfirmed, unreviewed or overdue watches are listed under “Not current” with the reason, and a `?watch=` link to one only opens the menu. **Archive of past events**: set `status` to `historical` in `data/manual/watch/<id>.json` and the event moves to “Past events (over; open to look back)” in the menu; it is off by default, can be opened at any time with its switch or `?watch=<id>`, is drawn in grey and labelled “Past event (not current)”, and is never remembered by the browser (a reload closes it).
- Bilingual (zh-Hant default, English), dark (default) and light themes, optional ambient sound, and automatic reload at a quiet moment when new data or new site code is published — built to run unattended on display screens; an intranet mirror kit ([`scripts/mirror/`](docs/MIRROR.md)) serves it to kiosks without fetching any source twice.

### How to use

- **Header buttons**: language · **Arrivals** (inbound board, off by default) · **Trip check** (`trip.html`) · **Quick check** (`m.html`) · **Aa** text size · theme · **Menu** (other pages incl. health posters `slide.html` and help, outbreak routes, sound and the other switches with their state; a dot while outbreak routes are on). **Aa text size**: S 100 % → M 112 % → L 125 % → XL 140 % (the default on desktops and wall screens; remembered per screen, phones default to M, screens under 900 px tall show XL as L; `?text=s|m|l|xl` pins it).
- **Phone menu**: on phones the map page's header keeps only *Arrivals* and *Menu*; the menu lists the other pages (quick check, trip check, full-screen arrivals board, health posters — each with a one-line description) and this page's switches (arrivals board, outbreak routes, text size, dark/light, language, sound) with their current state.
- **Menu on the other pages**: the quick check, the trip check, the malaria calculator, the full-screen arrivals board and the help page end their header with the same **Menu** button (`web/js/site-menu.js`): the other pages (not the current one) and “Display” — language, text size (Small / Standard / Large / Extra large) and appearance (Light / Dark), with the current choice marked and remembered. On phones the text-size and light/dark buttons are only in the menu (so is the board's “Trip check” link); on computers they stay in the header.
- **Quick check ↔ trip check**: switching keeps the country: the quick-check card's “Full trip check” and the trip card's “Open in quick check” mirror each other, and while a country is on screen the menu links to the quick check, the trip check and the map (the map page's own menu too) open that country. Opened from the quick check the trip page's address carries `?from=m`, and its top-left link returns to the same destination on the quick check.
- **Map**: wheel to zoom, drag to pan, double-click to reset; Back (phone or browser) first closes the topmost menu, arrivals board or country panel, and leaves the map only when they are all closed; `/` focuses search (countries, **cities and airports** by Chinese / English name, common nickname or IATA code, e.g. 成田, Bangkok, 名古屋, NRT — also on `trip.html`), `Esc` closes the panel; layer switch (CDC health / MOFA safety) top-left; **Weather** (off by default: CWA forecasts for 80 cities with a 7-day selector, plus a local-weather section in the country panel) and **Routes on the map** are switches in the Menu; tooltips and the panel always show both ratings; the **legend is the level filter** (tap a level to show only it; collapsible, remembered); the **country panel can be dragged** anywhere by its top and resized from its corner (the box-icon “dock” button puts it back); the spotlight card steps aside while the panel or the arrivals board is open (Menu → “Spotlight: auto-open full details”, or `?full=1`, keeps country info on screen); the route radar bottom-left shows inbound routes only by default (*Both ways* adds departures), and the legend explains the dotted outbreak routes while they are on. On phones one finger taps, two fingers pan and zoom.
- **Inbound board**: pick the airport, one or several checkpoints (e.g. B + C) and a time window (drop-down), or **search a flight** (`JK202`, `JK-202`, `jk 202`, codeshares too) or an origin (`NRT`, `東京`, or a city / nickname such as `名古屋`, `Nagoya`, `Centrair` for NGO 中部) — a search covers every checkpoint and 2 h back to 4 h ahead; each row shows gate, terminal, checkpoint and the **baggage carousel** (assigned before landing at Taoyuan; “TBA” while the source has none, not shown for other airports, whose data has none); click a row to open the origin country; hover to highlight its route. *Auto-scroll* (on by default) glides through the list and pauses for 8 s after the mouse moves or 15 s after a touch/wheel/click — a parked cursor does not stop it. *Large* is for wall screens. Drag the title bar to float the board (position remembered per orientation); *Dock* restores it. Data refreshes every 10 minutes (every 30 minutes from 00:00 to 04:59 Taipei). An “L2+ N” button beside the checkpoint control counts flights from Level 2+ areas (tap to list only those), and an orange banner appears when the flight data stops updating.
- **Outbreak route watch**: Outbreak routes → switch on *Kinshasa FIH* or *Urumqi URC* (the current watches; Irkutsk, under “Past events” lower in the menu, can be opened at any time to look back and is labelled as not current). Outbreak routes are thick amber lines with a light running from the outbreak city outwards (direction only, not the number of flights; off when the system asks for reduced motion), while the Taiwan flights are dimmed so the two are easy to tell apart. Line width shows monthly flights; cyan stops and lines turning cyan mark destinations with direct flights to Taoyuan; a red warning ring marks a reported exported case (Kinshasa → Nairobi); faint dashed lines are listed routes without scheduled flights this month; a hollow dot marks destinations the source lists without a frequency (Urumqi's mainland transfer points: not "no flights", and not counted in flights per month). While a watch is on, the spotlight tour no longer moves the map.
- **Deep links**: `#/country/CD` (country panel) · `?fx=low` (power-saving motion: decorative effects stand still, route lights update 15 times a second, auto-scroll stays smooth; automatic on kiosks opened with `?osk=1` or `?reset=`, and on the map page of any computer that falls behind for about 16 s in a row, until the page is reloaded; `?fx=full` always keeps every effect) · `?arr=TPE-C` (board for Taoyuan checkpoint C; `TPE-A`…`TPE-D`, or `TSA`, `KHH`, `RMQ`…) · `&win=30|60|120|all` (board time window) · `&l2=1` (board starts with “L2+ only” on, `l2=0` off, not stored; the map board's ↗ and the quick check's full-screen link carry the current airport, checkpoints, window and L2+ setting) · `?arr=TPE-BC` (several checkpoints) · `?full=1` (spotlight “auto-open on tour” on) · `arrivals.html?arr=TPE-C` (the board on its own full-screen page, no map, for counter tablets) · `&big=1` (large type) · `?routes=both` (route radar both ways; default `in`) · `?hubs=TPE,KHH` (which airports' routes the radar draws: TPE, TSA, RMQ, TNN, KHH; default Taoyuan; not stored) · `?watch=kinshasa` (route watch; a not-current watch such as `?watch=irkutsk` only opens the menu) · `?layer=mofa` (travel-warning layer) · `?wx=1` (weather overlay on; `?wx=0` off) · `?months=6` (panel timeline range: 3, 6, 12 or 24) · `?text=l` (text size s / m / l / xl, not stored) · `?lang=en` (English on every page; `zh` for Chinese; not stored, the language button keeps it in step; links between pages, and the malaria calculator's way back to its destination card, keep it) · `m.html?role=officer|public` (quick check with a role) · `?osk=1` (on-screen keyboard for touch kiosks: starts in letters and digits (ABC) on every page; 「注音」 switches to Zhuyin with candidates and associated words, kept while a visitor types and back to ABC after 2 minutes without the keyboard; common-destination buttons; a number pad for the age, weight and price fields on `malaria.html`; lasts for the browser session, also on `trip.html`; `?osk=0` off; a ↻ button bottom left — tap twice — puts the screen back to its start page and settings; nothing is loaded without it) · kiosk screens (`?osk=1` or `?reset=`) stay on the site: external links, phone links, downloads and printing only show a notice; `scripts/kiosk/install-policy.sh` installs a Chromium URL allowlist (docs/KIOSK.md) · `?reset=5` (kiosks: after use, 5 idle minutes return the screen to its start page and settings, with a 10-second cancellable notice; untouched screens never reload; for the browser session, `?reset=0` off) · `?ask=1` (“Where to?” with one-tap common destinations beside the search box; off by default) · `?qr=1` (QR code to the trip check beside the panel's traveller brief; off by default) · `?pat=0` (level patterns on the map off; on by default: dots on the second-highest level, hatching on the highest, so levels do not rely on colour alone) · `trip.html#KH` (pre-trip page with a destination card) · `trip.html?view=weather` (which of the tabs below the map shows first: `clinics` (default), `weather`, `changes`, `all`; or `trip.html#weather`) · `slide.html?interval=8&orient=landscape` (poster carousel: 8 s per poster, landscape; `orient=portrait|auto`, default `auto` follows the screen, `only=id1,id2`, `lang=zh|en`). Parameters combine, e.g. `?arr=TPE-C&big=1&watch=kinshasa`.
- **Wall screens**: in landscape the board docks left and the map shifts right, beside the country panel; in portrait it docks on top, the map refits below, the board narrows beside an open panel and spotlight zooms avoid it. New epidemic data and new site code (the deploy stamps `version.json`) reload the page automatically at a quiet moment; `trip.html` (after 5 idle minutes) and `slide.html` (at the next poster) do the same.

### Refresh schedule

| Taipei time | Job | Trigger |
|---|---|---|
| 11:17 and 21:17 daily | TCDC CSVs + TPE flights + MOFA travel warnings + CWA world-city forecast + a few TCDC travel prescription pages → SQLite (incl. warning-level history) → JSON → deploy | cron-job.org → `update-data.yml` |
| 11:52 daily | translate new digests, MOFA warning summaries and new or rewritten travel-prescription text, refresh overviews and disease names (no Gemini needed) | scheduled Claude Code routine ([TRANSLATION_GUIDE](docs/TRANSLATION_GUIDE.md)) |
| when MAC announces a change | update the mainland China / Hong Kong / Macau ratings (the MAC site blocks automated fetches) | edit `data/manual/mac_warnings.json` by hand |
| monthly (after CDC refreshes its open data) | travel medicine clinic and travel prescription CSVs (`od.cdc.gov.tw` blocks GitHub runners); the per-country prescription pages are checked automatically in the twice-daily update | upload to `data/raw/travelmed/` by hand (see the README there) |
| every 10 min 05:00–23:59, every 30 min 00:00–04:59 | inbound flights (one TDX call covers every Taiwan airport) → published straight to Pages | cron-job.org → `arrivals.yml` |

GitHub's own cron started runs 4.5–8.5 h late on this repository, so it was removed; cron-job.org dispatches the workflows on time ([setup](docs/ARRIVALS_SETUP.md)). Before each TDX call the arrivals workflow checks data age and monthly usage at no cost, keeping about 12 % headroom inside the free 4,500 calls/month.

### Architecture

See the diagram above: `pipeline/` (Python) fetches the sources, keeps history and the translation cache in SQLite (`data/safetravel.db`), exports `web/data/*.json` and validates them against [DATA_CONTRACT](docs/DATA_CONTRACT.md); `mofa` builds the travel warnings (`warnings.json`), `arrivals` and `watch` produce the inbound board and route-watch data, and `pending` / `import_translations.py` hand text to and from the daily translation routine. `web/` is build-free ES modules with D3 v7 (only the functions listed in `scripts/d3-entry.mjs`) and topojson-client vendored, served from the `/safetravel/` sub-path under a strict CSP. Details: [ARCHITECTURE](docs/ARCHITECTURE.md) · [WARNINGS](docs/WARNINGS.md) · [ARRIVALS](docs/ARRIVALS.md) · [TRANSLATION_GUIDE](docs/TRANSLATION_GUIDE.md) · [OPERATIONS](docs/OPERATIONS.md).

### Intranet mirror

To serve the site from an internal Linux/nginx host without fetching any source twice, `scripts/mirror/` copies the published site from GitHub every 5 minutes (atomic release switch, health check, rollback). See [docs/MIRROR.md](docs/MIRROR.md). Step-by-step for Ubuntu Server 26.04 (TLS certificate, unattended upgrades, firewall request list): [docs/MIRROR_UBUNTU2604.md](docs/MIRROR_UBUNTU2604.md). The mirror's `--check` and `status.json` report sync, host clock, data, Taiwan CDC, flights, the source list, arrivals and version one by one (`status.json` also carries `valid_until`: not rewritten by then means the sync has stopped); the arrivals file is judged by the same rules as the pipeline's validator, each airport's count against its own rows, not only the total. The capacity and failure drill (many kiosks starting at once, source failures, backoff and recovery) is in [docs/DRILL.md](docs/DRILL.md); it runs only against a local server or the mirror test host the maintainer approves (the host name is to be filled in by the maintainer).

### Data sources

TCDC travel advisory levels (`CountryEpidLevel/ExportCSV`) and international epidemic digests (`TravelEpidemic/ExportCSV`); [MOTC TDX](https://tdx.transportdata.tw/) FIDS API for TPE routes and Taiwan inbound flights; MOFA [BOCA travel warnings](https://www.boca.gov.tw/sp-trwa-list-1.html) (list page + RSS, twice a day; [WARNINGS.md](docs/WARNINGS.md)) and the [MAC](https://www.mac.gov.tw/News.aspx?n=E0243AD02975213D&sms=EF1DC35EB9749B36) rating for mainland China, Hong Kong and Macau (hand-maintained in `data/manual/mac_warnings.json`; the MAC site sits behind a Cloudflare challenge); Taiwan CDC travel medicine open data (TMPrescription, TMClinicsList, ClinicsTime on `od.cdc.gov.tw`, monthly — unreachable from GitHub runners, uploaded by hand to `data/raw/travelmed/`) and the per-country [travel prescription pages](https://www.cdc.gov.tw/Internationaltravel/Index/ZkNLTkRxQ0NyQmc5Rk50dmZZZlI2Zz09) (a few checked per run; [TRAVELMED.md](docs/TRAVELMED.md)); the [CWA world-city forecast F-C0032-007](https://opendata.cwa.gov.tw/dataset/forecast/F-C0032-007) (API key in secret `CWA`; city names and countries in `data/manual/cwa_cities.json`); [FlightConnections](https://www.flightconnections.com/) direct destinations and monthly flights for the outbreak route watch (curated in `data/manual/watch/`); [OpenFlights](https://openflights.org/data.html) airport coordinates; [world-atlas](https://github.com/topojson/world-atlas) and [world-countries](https://github.com/mledoze/countries) geometry and names; [D3 v7](https://d3js.org/) and [topojson-client](https://github.com/topojson/topojson-client).

### How advisory levels are computed

1. The current state is the latest row per `(disease, ISO code, sub-area)`; a latest row of 解除 (lifted) drops it. Rows with the same effective time follow CDC's latest file: a row it still lists wins (a lift CDC withdraws restores the level), then the row listed again most recently, then the file order; the level never decides. When CDC lists two levels for the same place and time, the maintainer checks the CDC site and records the result in `data/manual/alert_resolutions.json` (now: M痘 in Germany and Spain, Level 1); the record stops applying as soon as CDC's data changes.
2. Every row of the retired COVID-19 name 嚴重特殊傳染性肺炎 is ignored; only 新冠併發重症 (since 2023-11-01) counts.
3. Only a worldwide declaration the maintainer checked on Taiwan CDC's website (source URL, page text, checker, check date in `data/manual/global_scope.json`) is labelled **global**. There is one: 新冠併發重症 Level 1 — the CDC level page lists 「全球」 (worldwide) in its country / area column; the maintainer registered it on 2026-12-20 with `apply_to_unlisted: true`. The registration is tied to the notice version checked (`effective`: effective 2023-11-01); if CDC lifts or re-issues the notice (new effective day), the label and the extension to unlisted places stop until the maintainer checks again (`python -m pipeline validate` prints a WARNING, `alerts-report` lists it under `stale_declarations`). Only the nationwide rows of that version are marked worldwide; a sub-national notice of the same disease and level (even one starting the same day) or a notice re-issued for a single country is not. Pages add "listed as worldwide on Taiwan CDC's website". CDC's open-data country-by-country list names 244 places; the 11 places of this site's country list it leaves out (Antarctica, Åland, Bouvet Island, Guernsey, Heard and McDonald Islands, Isle of Man, Jersey, the Palestinian Territories, St Helena, Svalbard, French Southern Lands) are probably omissions and show Level 1 too, with "Taiwan CDC's website lists this notice as worldwide; this place is not in CDC's country-by-country list." (`unlisted: true` in `alerts.json`; `python -m pipeline alerts-report` lists them under `global_unlisted` to report to Taiwan CDC). Where CDC's list names a place for that disease at another level, as lifted, or for some areas only, CDC's entry stands; Taiwan never gets it. A notice merely listed for 150 places or more without such a check stays each country's own notice (`status: "unconfirmed"`). A notice listed for 150 places or more (this one included) takes none of the arrivals board's three disease tags and no spotlight turn, which is display priority only. CDC prints St Barthélemy and Saint-Martin with Guadeloupe's code (GP); they are mapped back by name (`_name_fix` in `data/manual/territories.json`).
4. A country takes its highest level, including sub-national rows; same-disease provinces are grouped. A row with an area code (`ISO3166_2`) but no area name is a local notice whose area CDC did not name ("Unnamed area CN-GD" / 「未具名地區 CN-GD」): never nationwide, never worldwide, and it never replaces the country's nationwide row; blank, "-" or "NA" names count as no name, and a code that is only the country's own code (e.g. Namibia's `NA`) means nationwide.
5. Namibia's code `NA` must stay a string; territories without a code map via `data/manual/territories.json`, and anything still unmatched (e.g. Somaliland `SMLL`) is listed as unmapped.
6. A reply from Taiwan CDC whose newest effective time is older than the snapshot held (an older copy of the file) is not used: the newer snapshot stays and it is marked as reused everywhere, like a failed download (`meta.json` `error: "rolled_back"`, `sources.json`, the offline mirror). When exactly the same older file has been served on 3 consecutive downloads over 24 hours or more, it is taken as CDC withdrawing the newer rows and used (`meta.json` `accepted_rollback_at`, with a warning in the checks); a maintainer can also tick `accept_rollback` on a manual Update data run to use it at once.

### How travel warnings are shown

1. The two ratings stay separate: TCDC rates communicable disease (3 levels), MOFA rates overall safety (4 colours). The map is coloured by one at a time; tooltips, the country panel and `trip.html` always show both.
2. A country is coloured by its whole-country level. When MOFA rates some areas higher (e.g. Cambodia orange, its border provinces with Thailand red), the map adds a dashed outline and the panel lists every area with its own level.
3. Names map to ISO codes via `data/manual/boca_names.json`, the country-name tables and TCDC names; anything unmatched (currently only Somaliland) is listed as unmapped.
4. Mainland China, Hong Kong and Macau are rated by MAC, maintained by hand in `data/manual/mac_warnings.json`; the UI shows the last-checked date.
5. Each run compares levels with the previous one and records changes, new and withdrawn warnings in SQLite; `trip.html` lists the last 60 days.
6. MOFA publishes in Chinese only: summaries and area names are translated by the daily routine (unofficial), and the full text stays the Chinese original.

### Local development

Requires **Python 3.14** (`.python-version`) and **Node.js 26** (`.nvmrc`, currently 26.15.1); GitHub Actions uses the same versions.

```bash
python -m pip install -r pipeline/requirements.txt
python -m pipeline run --offline          # fixtures only: no network, no AI
python -m pipeline export                 # re-export JSON from SQLite (also rebuilds watch.json)
python -m pipeline arrivals --offline data/raw/flights/probe3/tdx_fids_tpe.json --shift-to-now
python -m pipeline watch                  # rebuild web/data/watch.json
python -m pipeline warnings               # rebuild web/data/warnings.json from the data/raw/boca/ fixtures
python -m pipeline pending --out /tmp/pend   # untranslated digests and travel warnings (see TRANSLATION_GUIDE)
python -m pipeline pending --out /tmp/pend --only overviews   # after importing translations: only the overview inputs + hashes.json (each written overview copies its input's "v")
python -m pipeline.import_translations review   # translations and AI overviews held by the fact checks, e.g. a changed number or meaning, a count given to the wrong country / year / disease, or Chinese left in the English (Chinese / CDC notices shown); --accept KEY|ISO --reviewer NAME records a review (reviewing unit: OASIS); --out FILE.html|.csv also writes an offline review worksheet (never under web/, accepts nothing)
python -m pipeline alerts-report --conflicts     # which CDC advisory row applies per disease / place, and why (JSON)
python -m pipeline static                 # rebuild web/data/sources.json (the single source and licence list) and its readable sources.html, static.html and static-brief.html (no-JavaScript pages)
python -m pipeline validate && python -m pytest pipeline/tests -q
python3 tests/drill/drill.py --quick       # capacity and failure drill: local server or the approved mirror test host only (docs/DRILL.md)
python -m http.server -d web 8080         # http://localhost:8080/
node tests/smoke.mjs http://localhost:8080/
node tests/trip-smoke.mjs http://localhost:8080/trip.html
node tests/malaria-smoke.mjs http://localhost:8080/malaria.html
node tests/malaria-calc.test.mjs   # malaria dose logic against Taiwan CDC's page (no browser; also run before each deploy)
node tests/slide-smoke.mjs http://localhost:8080/slide.html
node tests/nojs-smoke.mjs http://localhost:8080/          # every page with JavaScript off: brief frame, help page
node tests/backoff-smoke.mjs http://localhost:8080/       # polling spread and error backoff (fake clock)
node tests/bootguard-smoke.mjs http://localhost:8080/     # boot guard: stale cache, 20 s first-load deadline
node tests/sourceclock-smoke.mjs http://localhost:8080/   # Taiwan CDC download stamp and data line
node --test tests/poll.test.mjs                           # js/poll.js unit tests (no browser)
node --test tests/fx-watch.test.mjs                       # when a computer cannot keep up, and the glide's catch-up (no browser)
node tests/trip-csv.test.mjs                              # trip CSV layout (no browser; also run before each deploy)
node tests/cdc-trust.test.mjs                             # when a Taiwan CDC download record may vouch for "none"; times that do not exist (tests/fixtures/iso-times.json) (no browser; also run before each deploy)
node scripts/export-slides.mjs http://localhost:8080/   # poster PNGs into web/slides/export/ (--pdf-dir DIR for PDFs)
npm ci && npm run vendor && node scripts/check-d3.mjs   # rebuild web/vendor/ (D3 subset from scripts/d3-entry.mjs)
```

To use another D3 function in the front end, add it to `scripts/d3-entry.mjs` and run `npm run vendor`; the Pages deploy runs `scripts/check-d3.mjs` and refuses to publish if `web/` calls a D3 function outside the bundle.

To watch another outbreak city, add `data/manual/watch/<id>.json` plus its routes CSV and run `python -m pipeline watch` ([format](docs/DATA_CONTRACT.md#watchjson-outbreak-route-watch)).

### GitHub setup checklist

- [ ] Pages source: **GitHub Actions**; workflow permissions: read and write.
- [ ] Secret `CWA` (CWA open-data key for the world-city forecast; without it the last download is kept).
- [ ] Secrets `TDX_CLIENT_ID` / `TDX_CLIENT_SECRET` (optional variable `ARRIVALS_MONTHLY_CAP`, default 4200).
- [ ] A fine-grained PAT with only *Actions: read and write* on this repository, used by two cron-job.org jobs ([steps](docs/ARRIVALS_SETUP.md)); renew it before it expires.
- [ ] Translation (digests, overviews, disease names, MOFA warning summaries, travel-prescription text) runs in the daily Claude routine; to use Gemini instead set variable `AI_PROVIDER=gemini` and secret `GEMINI_API_KEY`.
- [ ] When MAC changes its mainland China / Hong Kong / Macau rating, update level, dates, summaries and `confirmed` in `data/manual/mac_warnings.json`.
- [ ] Monthly: download `TMClinicsList.csv`, `ClinicsTime.csv`, `TMPrescription.csv` from `od.cdc.gov.tw/quarantine/` (Taiwan network) and upload them to `data/raw/travelmed/`.

### Disclaimer

Unofficial visualisation of public data — **not medical advice**. Rely on the **Taiwan CDC (<https://www.cdc.gov.tw/>)** and local authorities for travel-health decisions, on **MOFA BOCA (<https://www.boca.gov.tw/>)** and the **MAC** for travel safety (their travel warnings are reference information with no binding force on refunds or insurance), and on airports and airlines for flight information. AI translations and summaries may contain errors; the original text prevails.

### Licence

Code: © Taiwan Centers for Disease Control, licensed under the [Apache License 2.0](LICENSE); copyright and third-party notices in [NOTICE](NOTICE). Data: Taiwan CDC, MOFA BOCA, CWA and MOTC TDX data under the [Open Government Data License](https://data.gov.tw/license), MAC ratings quoted from its announcements, © the respective agencies — please credit the source and data date. Third-party data: `web/data/airports.json` derives from [OpenFlights](https://openflights.org/data.html) airports and `web/data/countries.json` from [world-countries](https://github.com/mledoze/countries), both provided under the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) (credit the source); map outlines from [world-atlas](https://github.com/topojson/world-atlas) (Natural Earth, public domain); D3 and topojson-client are ISC. Monthly flight counts of the outbreak route watch are excerpted by hand from [FlightConnections](https://www.flightconnections.com/) for a few routes; the extent of reuse permitted is still to be confirmed. The help page's source table lists the same sources; each data file's size, SHA-256, data time, sources and licence are listed in `web/data/sources.json`, readable as [Sources and licences](https://ancientsky.github.io/safetravel/data/sources.html) (`web/data/sources.html`, which also lists the files offered for download: the trip check CSV, the health poster PNGs and the malaria calculator's calendar file; every download button links to it), and `web/data/static.html` is a basic page that needs no JavaScript.
