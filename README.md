# 旅行行程規劃工具

和旅伴一起規劃行程、記錄支出、自動分帳結算的網頁工具。可安裝成 PWA 像 App 一樣使用，沒網路也能打開。

👉 **線上使用：https://wiks3317-collab.github.io/trip-planner/**

## 功能

- **行程規劃**：依天數安排景點與活動，支援地圖連結
- **多人協作**：用邀請連結或代碼邀請旅伴加入，成員權限分級管理
- **支出與分帳**：記錄共同支出、多幣別換算，自動結算誰該付誰多少
- **願望清單**：想去的地方先收集起來再排進行程
- **PWA**：可加入手機主畫面，Service Worker 快取讓離線也能開啟，行程資料有本機快取

## 技術

- 前端：HTML / CSS / JavaScript（模組化拆分：行程、支出、願望清單各自獨立 store），部署於 GitHub Pages
- 後端：Firebase（Firestore 即時同步、Google 登入、App Check），存取控制由 `firestore.rules` 把關，含管理員權限與高風險操作重新驗證
- 另有管理後台（`admin.html`）供統籌管理所有行程

## 開發

- 程式結構：`app.js` 是主流程與組裝；畫面/功能模組拆在 `spot-ui.js`（天數/景點）、`expenses-ui.js`（記帳）、`travel-ui.js`（交通時間）、`sync-offline.js`（離線同步）、`appearance.js`（外觀），資料層在各 `*-store.js`。模組之間用依賴注入（factory 傳入共用 `state` 與回呼），不要新增全域變數。
- Firebase JS SDK 由 gstatic CDN 以 ES module 載入，版本號寫在各檔案的 import URL 與 `sw.js` 的 `FIREBASE_BASE`，升級時要一起改並 bump `sw.js` 的 `LIB_CACHE`。

### 發版流程

1. 改完程式後跑 `node scripts/sync-version.mjs`（自動遞增版本；或 `node scripts/sync-version.mjs 21p40` 指定版本），一次同步所有 `?v=` 與 `sw.js` 的 `VERSION`。
2. 跑 `node scripts/check.mjs` 與 `node --test` 確認全綠（CI 也會跑）。
3. commit 後 push，GitHub Pages 部署完成即可；版本號有變，瀏覽器與 Service Worker 就會抓新檔。
