// 離線與同步：optimistic 寫入包裝、同步狀態徽章、手動離線模式、行程離線下載。
// 自 app.js 拆出，依賴由 app.js 注入（state 為共用狀態物件）。

export function createSyncOffline({ db, state, toast, offlineCacheMode, collection, doc, getDocs, query, orderBy, rawSetDoc, rawUpdateDoc, rawDeleteDoc, rawWriteBatch, enableNetwork, disableNetwork, waitForPendingWrites, terminate, clearIndexedDbPersistence }) {
const LS_MANUAL_OFFLINE = "tp_manual_offline"; // 手動「離線模式」（訊號很差時，讓網站不要一直等網路）
const LS_OFFLINE_DL = "tp_offline_downloads";  // { [tripId]: { at, days, spots, wishes, expenses } }
const OFFLINE_GRACE_MS = 1500;                  // 線上時，寫入超過這段時間沒回應就先放行畫面
const STRICT_TIMEOUT_MS = 12000;                // 需要即時確認的寫入，最多等這麼久
const SNAP_OPTS = { serverTimestamps: "estimate" }; // 離線新增的資料，時間欄位先用本機時間估算，畫面才不會空白

const sync = {
  manualOffline: false,   // 使用者手動開啟離線模式
  serverUnreachable: false, // 連得上網路但連不到 Firestore（由行程監聽的 fromCache 狀態判斷）
  hasPending: false,      // 是否還有尚未上傳的變更
  pendingSince: 0,
  announceSynced: false,  // 離線期間累積過變更 → 上傳完成時提示一次
  failedCount: 0,         // 被伺服器拒絕的變更筆數（本次開啟期間）
  cacheMode: offlineCacheMode,
};
try { sync.manualOffline = localStorage.getItem(LS_MANUAL_OFFLINE) === "1"; } catch { /* 無痕模式可能不能用 localStorage */ }

function isOffline() {
  return sync.manualOffline || sync.serverUnreachable || navigator.onLine === false;
}
function failMsg(defaultMsg) {
  return isOffline() ? "目前離線，這個操作需要網路連線，請恢復網路後再試" : defaultMsg;
}
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { const e = new Error("timeout"); e.code = "timeout"; reject(e); }, ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
function offlineError(msg) {
  const e = new Error(msg || "目前離線，這個操作需要網路連線");
  e.code = "offline";
  return e;
}

// 寫入 Promise 的「離線友善」包裝：伺服器確認 → 完成；離線或超過寬限時間 → 先放行（value），背景繼續追蹤
function optimistic(promise, value) {
  markPending();
  return new Promise((resolve, reject) => {
    let released = false;
    const release = () => { if (!released) { released = true; resolve(value); } };
    const timer = setTimeout(release, isOffline() ? 0 : OFFLINE_GRACE_MS);
    promise.then(
      () => { clearTimeout(timer); release(); checkPending(); },
      (err) => {
        clearTimeout(timer);
        if (!released) { released = true; reject(err); } // 寬限時間內就被拒絕：照原本流程丟給呼叫端處理
        else reportBackgroundWriteFailure(err);           // 已經放行才被拒絕：跳警示
        checkPending();
      },
    );
  });
}
function setDoc(ref, data, options) { return optimistic(options ? rawSetDoc(ref, data, options) : rawSetDoc(ref, data)); }
function updateDoc(ref, ...args) { return optimistic(rawUpdateDoc(ref, ...args)); }
function deleteDoc(ref) { return optimistic(rawDeleteDoc(ref)); }
// addDoc 改成「先在本機產生文件 ID 再 setDoc」，離線時也能立刻拿到 ref.id
function addDoc(colRef, data) {
  const ref = doc(colRef);
  return optimistic(rawSetDoc(ref, data), ref);
}
function writeBatch(dbArg) {
  const batch = rawWriteBatch(dbArg);
  const commit = batch.commit.bind(batch);
  batch.commit = () => optimistic(commit());
  return batch;
}

let pendingToken = 0;
function markPending() {
  if (!sync.hasPending) sync.pendingSince = Date.now();
  sync.hasPending = true;
  if (isOffline()) sync.announceSynced = true;
  updateSyncBadge();
  setTimeout(updateSyncBadge, 2600); // 待同步超過 2.5 秒才顯示，避免每次儲存都閃一下
}
// 查詢「所有排隊中的寫入是否都已上傳」。沒有排隊時 waitForPendingWrites 會立刻完成。
function checkPending() {
  const token = ++pendingToken;
  let done = false;
  waitForPendingWrites(db).then(() => {
    done = true;
    if (token !== pendingToken) return;
    sync.hasPending = false;
    sync.pendingSince = 0;
    if (sync.announceSynced) {
      sync.announceSynced = false;
      toast("✅ 離線期間的變更已同步到雲端，其他人現在看得到了");
    }
    updateSyncBadge();
  }, () => { /* 網路被停用或已終止：維持待同步狀態 */ });
  setTimeout(() => {
    if (!done && token === pendingToken) {
      if (!sync.hasPending) sync.pendingSince = Date.now();
      sync.hasPending = true; // 重新開啟網站時，上次遺留的排隊變更也會在這裡被發現
      updateSyncBadge();
    }
  }, 400);
}

// 由行程主文件監聽的 metadata 判斷伺服器連線狀態：fromCache 持續為 true 代表連不上伺服器
let unreachableTimer = null;
function noteServerState(fromCache) {
  if (!fromCache) {
    clearTimeout(unreachableTimer);
    unreachableTimer = null;
    if (sync.serverUnreachable) {
      sync.serverUnreachable = false;
      toast(sync.hasPending ? "已恢復連線，正在同步離線期間的變更…" : "已恢復連線");
      checkPending();
    }
    updateSyncBadge();
    return;
  }
  if (!unreachableTimer && !sync.serverUnreachable) {
    unreachableTimer = setTimeout(() => {
      unreachableTimer = null;
      sync.serverUnreachable = true;
      updateSyncBadge();
    }, 4000);
  }
}

function reportBackgroundWriteFailure(err) {
  sync.failedCount++;
  console.error("[sync] 有一筆變更上傳失敗", err);
  toast(err && err.code === "permission-denied"
    ? "⚠️ 有一筆離線期間的變更被伺服器拒絕（可能權限已變更或行程已停用），畫面已還原"
    : "⚠️ 有一筆變更上傳失敗，畫面可能已還原，請確認內容");
  updateSyncBadge();
}

function syncStatus() {
  if (sync.manualOffline) return "manual";
  if (isOffline()) return "offline";
  if (sync.hasPending && Date.now() - sync.pendingSince > 2500) return "pending";
  return "ok";
}
function updateSyncBadge() {
  const btn = document.getElementById("sync-status-btn");
  if (btn) {
    // v21p8：按鈕常駐在右上角，用圓點當 icon 顯示連線狀態；詳細內容點開「離線與同步」面板看
    const st = syncStatus();
    let icon = "🟢", tip = "連線正常";
    if (st === "manual") { icon = "🔴"; tip = "離線模式"; }
    else if (st === "offline") { icon = "🔴"; tip = sync.hasPending ? "離線・待同步" : "離線"; }
    else if (st === "pending") { icon = "🟡"; tip = "同步中"; }
    else if (sync.failedCount > 0) { icon = "🟠"; tip = "有變更未同步"; }
    btn.textContent = icon;
    btn.title = "離線與同步：" + tip;
    btn.setAttribute("aria-label", "離線與同步：" + tip);
    btn.classList.toggle("sync-warn", st === "ok" && sync.failedCount > 0);
  }
  const panel = document.getElementById("offline-panel-status");
  if (panel) panel.innerHTML = offlineStatusHtml();
}
function offlineStatusHtml() {
  const st = syncStatus();
  const lines = [];
  if (st === "manual") lines.push("📴 <b>離線模式已開啟</b>：網站不會等網路，所有修改先存在這台裝置。");
  else if (st === "offline") lines.push("📴 <b>目前離線或連不上伺服器</b>：可以照常查看與編輯，變更會先存在這台裝置。");
  else lines.push("🟢 <b>連線正常</b>");
  if (sync.hasPending) lines.push("🔄 有變更尚未上傳到雲端" + (st === "ok" || st === "pending" ? "，正在同步…" : "，恢復網路後會自動上傳。"));
  else lines.push("☁️ 所有變更都已同步到雲端");
  if (sync.failedCount > 0) lines.push(`⚠️ 本次有 ${sync.failedCount} 筆變更被伺服器拒絕（畫面已還原），請檢查內容是否正確。`);
  if (sync.cacheMode !== "persistent") lines.push("⚠️ 這個瀏覽器無法在本機保存離線資料（可能是無痕模式），關閉頁面後離線資料會消失。");
  return lines.map((l) => `<div>${l}</div>`).join("");
}

window.addEventListener("online", () => { checkPending(); updateSyncBadge(); });
window.addEventListener("offline", updateSyncBadge);

async function setManualOffline(on) {
  sync.manualOffline = !!on;
  try { localStorage.setItem(LS_MANUAL_OFFLINE, on ? "1" : "0"); } catch { /* ignore */ }
  try {
    if (on) await disableNetwork(db);
    else await enableNetwork(db);
  } catch (err) {
    console.error("[sync] 切換離線模式失敗", err);
  }
  if (!on) { checkPending(); toast("已結束離線模式，正在連線並同步…"); }
  else toast("已開啟離線模式：修改會先存在這台裝置");
  updateSyncBadge();
}
async function syncNow() {
  if (sync.manualOffline) await setManualOffline(false);
  toast("正在同步…");
  try {
    await withTimeout(waitForPendingWrites(db), 15000);
    sync.hasPending = false;
    sync.pendingSince = 0;
    sync.announceSynced = false;
    updateSyncBadge();
    toast("✅ 已同步到雲端");
  } catch {
    toast("目前連不上伺服器，變更仍保留在這台裝置，恢復網路後會自動重試");
  }
}

function getOfflineDownloads() {
  try { return JSON.parse(localStorage.getItem(LS_OFFLINE_DL) || "{}") || {}; } catch { return {}; }
}
function hasOfflineDownload(tripId) {
  return !!(tripId && getOfflineDownloads()[tripId]);
}
// 離線時，會「先讀資料再決定怎麼寫」的操作（刪除整天、刪除景點、搬移／複製景點）
// 只有在這個行程已完整下載過才允許，避免快取不完整而漏刪、漏搬留言。
function ensureCacheComplete(actionLabel) {
  if (!isOffline()) return true;
  if (state.tripId && hasOfflineDownload(state.tripId)) return true;
  toast(`離線時要先在有網路時按「離線與同步 → 下載此行程」，才能${actionLabel}`);
  return false;
}

// 把整個行程（所有天數、景點、留言、記帳）讀一遍，讓它們都進本機快取
async function downloadTripForOffline(onProgress) {
  const tid = state.tripId;
  const stats = { days: 0, spots: 0, wishes: 0, expenses: 0 };
  const daysSnap = await getDocs(query(collection(db, "trips", tid, "days"), orderBy("order", "asc")));
  stats.days = daysSnap.size;
  onProgress(stats);
  // 天數之間平行讀取（每批 4 天，避免一次開太多連線）；留言維持每批 5 個景點平行。
  const dayDocs = daysSnap.docs;
  for (let di = 0; di < dayDocs.length; di += 4) {
    await Promise.all(dayDocs.slice(di, di + 4).map(async (d) => {
      const spotsSnap = await getDocs(query(collection(db, "trips", tid, "days", d.id, "spots"), orderBy("order", "asc")));
      stats.spots += spotsSnap.size;
      onProgress(stats);
      const spotDocs = spotsSnap.docs;
      for (let i = 0; i < spotDocs.length; i += 5) {
        const results = await Promise.all(spotDocs.slice(i, i + 5).map((sp) =>
          getDocs(collection(db, "trips", tid, "days", d.id, "spots", sp.id, "wishes"))));
        results.forEach((r) => { stats.wishes += r.size; });
        onProgress(stats);
      }
    }));
  }
  const expSnap = await getDocs(query(collection(db, "trips", tid, "expenses"), orderBy("date", "asc")));
  stats.expenses = expSnap.size;
  onProgress(stats);
  const all = getOfflineDownloads();
  all[tid] = { at: Date.now(), ...stats };
  try { localStorage.setItem(LS_OFFLINE_DL, JSON.stringify(all)); } catch { /* ignore */ }
  return stats;
}

async function clearLocalOfflineData() {
  try {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  } catch (err) {
    console.error("[sync] 清除本機離線資料失敗", err);
  }
  try { localStorage.removeItem(LS_OFFLINE_DL); } catch { /* ignore */ }
  location.reload();
}

// ------------------------------------------------------------
// 小工具
// ------------------------------------------------------------

// 產生 Google 地圖連結：
// - normalizeMapLink：把使用者貼的「Google地圖連結」欄位轉成可用的網址（沒帶 https:// 也會自動補上）
// - mapSearchLink：把「地址／地點」關鍵字組成 Google 地圖搜尋連結
// - resolveMapHref：連結優先，沒有連結才退回用地址／地點搜尋，再沒有才用最後的 fallback 文字搜尋

return { STRICT_TIMEOUT_MS, SNAP_OPTS, sync, isOffline, failMsg, withTimeout, offlineError, optimistic, setDoc, updateDoc, deleteDoc, addDoc, writeBatch, checkPending, noteServerState, updateSyncBadge, setManualOffline, syncNow, getOfflineDownloads, ensureCacheComplete, downloadTripForOffline, clearLocalOfflineData };
}
