# 旅行行程規劃工具

和旅伴一起規劃行程、記錄支出、自動分帳結算的網頁工具。可安裝成 PWA 像 App 一樣使用，沒網路也能打開。

👉 **線上使用：https://wiks3317-collab.github.io/trip-planner/**

## 功能

- **行程規劃**：依天數安排景點與活動，支援地圖連結
- **多人協作**：用邀請連結或代碼邀請旅伴加入，成員權限分級管理（邀請連結預設 7 天到期、最多核准 5 次，新成員預設唯讀；審核畫面顯示申請者 email；移除成員／改權限／核准加入需 15 分鐘內重新驗證 Google 登入）
- **支出與分帳**：記錄共同支出、多幣別換算，自動結算誰該付誰多少
- **願望清單**：想去的地方先收集起來再排進行程
- **PWA**：可加入手機主畫面，Service Worker 快取讓離線也能開啟，行程資料有本機快取

## 技術

- 前端：HTML / CSS / JavaScript（模組化拆分：行程、支出、願望清單各自獨立 store），部署於 GitHub Pages
- 後端：Firebase（Firestore 即時同步、Google 登入、App Check），存取控制由 `firestore.rules` 把關，含管理員權限與高風險操作重新驗證
- 另有管理後台（`admin.html`）供統籌管理所有行程

## 開發

模組之間用依賴注入（factory 傳入共用 `state` 與回呼），不要新增全域變數。注意組裝順序：`app.js` 頂層組裝時若引用到後面才宣告的 `const`（TDZ），語法檢查不會報錯、但開頁就崩——`scripts/smoke.mjs` 就是擋這個的（見下方檢查）。

### 模組清單

- **入口**：`index.html` + `boot.js`（載入 `app.js`、錯誤診斷畫面、註冊 Service Worker）+ `theme-init.js`（繪製前套用主題）；`app.js` 是主流程與模組組裝。
- **管理後台**：`admin.html` + `admin-boot.js` + `admin.js`（統籌管理所有行程、停用/軟刪除、匯出匯入、稽核紀錄），`admin-theme.js` / `admin.css` 為其外觀，`admin-firebase-config.js` 為其 Firebase 設定。
- **畫面模組**：`spot-ui.js`（天數/景點/許願池）、`travel-ui.js`（交通時間與路線）、`expenses-ui.js`（記帳與結算畫面）、`members-ui.js`（成員與權限管理）、`auth-ui.js`（登入與申請加入）、`settings-ui.js`（行程選單與設定）、`share-ui.js`（邀請連結）、`trip-home-ui.js`（行程總覽）、`appearance.js`（主題/色票/背景）。
- **資料層**：`itinerary-store.js`（天數/景點 CRUD、搬移景點）、`expense-store.js`（記帳 CRUD）、`wish-store.js`（許願池留言 CRUD）、`expense-settlement.js`（分帳結算純計算）、`firestore-listeners.js`（即時監聽生命週期）、`sync-offline.js`（optimistic 寫入、離線下載與同步狀態）。
- **工具與設定**：`html-utils.js`（跳脫與 URL 安全檢查）、`place-utils.js`（地點欄位轉換）、`currency.js`（幣別與匯率查詢）、`travel.js`（Google Routes/Places API）、`maps-config.js`（Maps API 金鑰，留空停用交通/地點搜尋）、`firebase-config.js`（Firebase 初始化、登入、離線快取）、`firebase-options.js`（Firebase 專案設定值集中處）。
- **PWA**：`sw.js`（Service Worker 快取）、`manifest.webmanifest`。
- **後端規則**：`firestore.rules`（存取控制與欄位驗證；改完需到 Firebase Console 部署才會生效，repo 內的檔案只是版控副本）。
- **腳本與測試**：`scripts/sync-version.mjs`（版本同步）、`scripts/check.mjs`（靜態檢查＋啟動 smoke）、`scripts/smoke.mjs`（真的載入 `app.js`/`admin.js` 模組圖，擋 TDZ 等開頁就崩的錯誤）、`tests/`（`node --test` 單元測試）。

- Firebase JS SDK 由 gstatic CDN 以 ES module 載入，版本號寫在各檔案的 import URL 與 `sw.js` 的 `FIREBASE_BASE`，升級時要一起改並 bump `sw.js` 的 `LIB_CACHE`。

### 發版流程

1. 改完程式後跑 `node scripts/sync-version.mjs`（自動遞增版本；或 `node scripts/sync-version.mjs 21p40` 指定版本），一次同步所有 `?v=` 與 `sw.js` 的 `VERSION`。
2. 跑 `node scripts/check.mjs`（含啟動 smoke test）與 `node --test` 確認全綠（CI 也會跑這兩項）。
3. commit 後 push，GitHub Pages 部署完成即可；版本號有變，瀏覽器與 Service Worker 就會抓新檔。
4. 若有改 `firestore.rules`，另外到 Firebase Console → Firestore Database → 規則，貼上新內容並發布（push 到 GitHub 不會自動部署 Rules）。
