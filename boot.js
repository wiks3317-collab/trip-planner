// 由 index.html 內嵌腳本搬出（CSP 不允許內嵌 script）。
// v21p30：防點擊劫持（GitHub Pages 無法設定 X-Frame-Options，改用前端防護）。被嵌入 iframe 時隱藏並嘗試跳出。
if (window.top !== window.self) {
  document.documentElement.style.display = "none";
  try { window.top.location = window.self.location; } catch (e) { /* 跨網域被擋，維持隱藏 */ }
}
    (function () {
      // 已成功載入旗標：app.js 模組載入完成後，後續的非致命錯誤
      // 只跳 toast／寫 console，不再把整個畫面換成診斷頁。
      var appLoaded = false;
      window.__tpMarkAppLoaded = function () { appLoaded = true; };

      function showToast(text) {
        var container = document.getElementById("toast-container");
        if (!container) return;
        var el = document.createElement("div");
        el.className = "toast";
        el.textContent = text;
        container.appendChild(el);
        setTimeout(function () { el.remove(); }, 4000);
      }

      function showError(titleText, err) {
        if (appLoaded) {
          console.error(titleText, err);
          showToast("⚠️ 發生了一個錯誤，畫面與資料不受影響；若操作沒反應請重新整理");
          return;
        }
        var root = document.getElementById("app-root");
        if (!root) return;
        var box = document.createElement("div");
        box.className = "card";
        box.style.cssText = "margin:20px;padding:20px;";
        var title = document.createElement("h3");
        title.textContent = titleText;
        var msg = document.createElement("pre");
        msg.style.cssText = "white-space:pre-wrap;word-break:break-word;font-size:12px;color:var(--text-muted);text-align:left;";
        var detail = "";
        if (err) {
          detail = err.stack || err.message || String(err);
        }
        msg.textContent = detail || "未取得錯誤內容。";
        var hint = document.createElement("p");
        hint.style.cssText = "font-size:12px;color:var(--text-muted);";
        hint.textContent = "這個畫面是診斷資訊。請把錯誤內容截圖給我，我可以據此定位是哪個 Firebase 模組或網站程式載入失敗。";
        box.appendChild(title);
        box.appendChild(msg);
        box.appendChild(hint);
        root.innerHTML = "";
        root.appendChild(box);
      }

      window.addEventListener("error", function (event) {
        if (event && event.error) {
          showError("⚠️ JavaScript 載入或執行錯誤", event.error);
        } else if (event && event.message) {
          showError("⚠️ JavaScript 載入或執行錯誤", new Error(event.message));
        }
      });

      window.addEventListener("unhandledrejection", function (event) {
        var reason = event ? event.reason : null;
        if (reason && reason.name === "AbortError") return;
        showError("⚠️ Promise 初始化錯誤", reason);
      });
      // PWA（加入主畫面）沒有瀏覽器重新整理按鈕，補一顆浮動重新整理
      if (window.navigator.standalone || window.matchMedia("(display-mode: standalone)").matches) {
        var reloadBtn = document.createElement("button");
        reloadBtn.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
        reloadBtn.title = "重新整理";
        reloadBtn.style.cssText = "position:fixed;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));"
          + "width:48px;height:48px;border-radius:14px;border:1px solid rgba(0,0,0,.15);"
          + "background:rgba(255,255,255,.92);color:#333;display:grid;place-items:center;padding:0;z-index:9999;box-shadow:0 6px 18px rgba(0,0,0,.18);";
        reloadBtn.addEventListener("click", function () { try{sessionStorage.setItem("trip-splash-force","1")}catch(e){} location.reload(); });
        document.body.appendChild(reloadBtn);
        // 編輯視窗開啟時先藏起來，避免跟儲存按鈕重疊（小螢幕）
        var overlay = document.getElementById("modal-overlay");
        if (overlay && window.MutationObserver) {
          var syncBtn = function () {
            reloadBtn.style.display = overlay.classList.contains("hidden") ? "grid" : "none";
          };
          new MutationObserver(syncBtn).observe(overlay, { attributes: true, attributeFilter: ["class"] });
          syncBtn();
        }
      }

      var moduleSettled = false;
      import("./app.js?v=22p11").then(function () {
        moduleSettled = true;
        appLoaded = true;
      }).catch(function (err) {
        moduleSettled = true;
        showError("⚠️ 網站程式載入失敗", err);
      });

      // 逾時只在 app.js 模組本身還沒載入完成時才顯示診斷頁；
      // 模組已載入但 loading 畫面還在（例如慢網路等 Firebase Auth），不誤報。
      setTimeout(function () {
        if (!moduleSettled && document.getElementById("loading-screen")) {
          showError("⚠️ 網站初始化逾時", new Error("app.js 沒有在 10 秒內完成載入。這通常代表 Firebase CDN 模組、app.js 本身或其相依模組載入失敗。"));
        }
      }, 10000);
    }());

// v21p6：註冊 Service Worker，讓網站本身（HTML／JS／CSS／Firebase 模組）斷網時也能打開。
// 註冊失敗不影響網站正常運作（只是沒有離線開啟功能）。管理後台（admin.html）不受影響、不會被快取。
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  window.addEventListener("load", function () {
    // 已有舊版 SW 在控制頁面時，新版接手（controllerchange）代表有新版本：
    // 跳出可點的提示讓使用者重新整理，避免舊頁面長時間跑舊程式。
    var hadController = !!navigator.serviceWorker.controller;
    var updateToastShown = false;
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (!hadController || updateToastShown) return;
      updateToastShown = true;
      var container = document.getElementById("toast-container");
      if (!container) return;
      var el = document.createElement("div");
      el.className = "toast";
      el.style.cursor = "pointer";
      el.textContent = "🔄 已有新版本，點此重新整理";
      el.addEventListener("click", function () { location.reload(); });
      container.appendChild(el);
      setTimeout(function () { el.remove(); }, 15000);
    });
    navigator.serviceWorker.register("sw.js?v=22p11", { updateViaCache: "none" }).then(function (reg) {
      // PWA 從背景切回前景時主動檢查新版，不必等瀏覽器自己的排程
      reg.update().catch(function () {});
      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "visible") reg.update().catch(function () {});
      });
    }).catch(function (err) {
      console.warn("[sw] 註冊失敗（不影響一般使用）", err);
    });
  });
}
