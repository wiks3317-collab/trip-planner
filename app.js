// ============================================================
// 旅行行程規劃工具 - app.js
// 純前端 + Firebase Firestore（即時同步資料庫）
// ============================================================

import { db, auth, authReady, offlineCacheMode, googleSignIn, appSignOut } from "./firebase-config.js?v=21p38";
import { escapeHtml, safeHttpUrl, safeMediaUrl, safeDecodeURIComponent } from "./html-utils.js?v=21p38";
import { fetchExchangeRate } from "./currency.js?v=21p38";
import { createExpenseStore } from "./expense-store.js?v=21p38";
import { createItineraryStore } from "./itinerary-store.js?v=21p38";
import { createWishStore } from "./wish-store.js?v=21p38";
import { createListenerRegistry } from "./firestore-listeners.js?v=21p38";
import { placeToFields, spotToPlace } from "./place-utils.js?v=21p38";
import {
  THEME_PRESETS, PALETTE_FIELDS, DEFAULT_CUSTOM_PALETTE, SIZE_PRESETS, LS_CUSTOM_PALETTE,
  loadAppearance, saveAppearance, loadCustomPalette, saveCustomPalette,
  applyAppearance, applyTripBackground,
} from "./appearance.js?v=21p38";
import { createSyncOffline } from "./sync-offline.js?v=21p38";
import { createTravelUi } from "./travel-ui.js?v=21p38";
import { createSpotUi } from "./spot-ui.js?v=21p38";
import { createExpensesUi } from "./expenses-ui.js?v=21p38";
import { endpointFor } from "./travel.js?v=21p38";
import {
  collection, doc, getDoc, getDocFromCache, getDocs,
  setDoc as rawSetDoc, updateDoc as rawUpdateDoc, deleteDoc as rawDeleteDoc,
  onSnapshot, query, orderBy, where, limit, getCountFromServer, FieldPath, serverTimestamp, writeBatch as rawWriteBatch, runTransaction, Timestamp,
  enableNetwork, disableNetwork, waitForPendingWrites, terminate, clearIndexedDbPersistence,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

// ------------------------------------------------------------
// v21p6：離線與同步
//
// 運作方式：
//  1. firebase-config.js 啟用了 Firestore 本機快取（IndexedDB）。離線時讀取走本機快取；
//     寫入（新增／修改／刪除）會先套用在這台裝置的畫面上，並排進佇列，恢復網路後 Firestore 自動上傳。
//  2. Firestore 的寫入 Promise 要等「伺服器確認」才會完成，離線時會一直卡住，
//     導致原本「await 寫入 → 關視窗」的畫面停在那裡。所以這裡把 setDoc／updateDoc／deleteDoc／addDoc／writeBatch
//     包成 optimistic 版本：伺服器很快回應就照舊；離線或超過寬限時間就先放行，背景繼續等，
//     之後若被伺服器拒絕（例如權限已變更），會跳出警示。
//  3. 必須即時確認的操作（邀請連結、同步碼）改用 raw 版本，離線時直接告知「需要網路」，不會排隊。
// ------------------------------------------------------------
function normalizeMapLink(url) {
  const raw = String(url || "").trim();
  if (!raw) return null;
  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return safeHttpUrl(candidate) || null;
}
function mapSearchLink(query) {
  const raw = (query || "").trim();
  if (!raw) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(raw)}`;
}
function resolveMapHref(linkValue, addressValue, fallbackText) {
  return normalizeMapLink(linkValue) || mapSearchLink(addressValue) || mapSearchLink(fallbackText);
}

// v21p5：CSP 不允許內嵌 onclick，原本 readonly 輸入框的「點一下全選」改成全站事件委派。
document.addEventListener("click", (e) => {
  const el = e.target;
  if (el && el.tagName === "INPUT" && el.readOnly && typeof el.select === "function") el.select();
});

function newLocalId() {
  return doc(collection(db, "_ids")).id;
}

function toast(msg) {
  const container = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function fmtMoney(cents) {
  const v = Math.round(cents) / 100;
  return v.toLocaleString("zh-Hant-TW", { maximumFractionDigits: 0 });
}

// 幣別清單與外部匯率查詢移至 currency.js，畫面狀態相關函式留在本檔。
function tripCurrencies() {
  const list = state.trip && state.trip.currencies;
  return list && list.length ? list : ["TWD"];
}
function fmtCurrencyAmt(cents, currency) {
  const v = fmtMoney(cents);
  return currency === "TWD" ? `NT$${v}` : `${currency} $${v}`;
}

function fmtDateTime(ts) {
  if (!ts) return "";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleString("zh-Hant-TW", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function todayStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ------------------------------------------------------------
// localStorage 輔助（記住「我在這個裝置上是誰」與「我看過哪些行程」）
// ------------------------------------------------------------
const LS_MY_TRIPS = "tp_my_trips";       // [{id, name}]

function getMyTrips() {
  try {
    return JSON.parse(localStorage.getItem(LS_MY_TRIPS) || "[]");
  } catch {
    return [];
  }
}
function saveMyTrip(id, name) {
  unhideMyTrip(id);
  const list = getMyTrips().filter((t) => t.id !== id);
  list.unshift({ id, name });
  localStorage.setItem(LS_MY_TRIPS, JSON.stringify(list.slice(0, 30)));
}
function updateMyTripName(id, name) {
  const list = getMyTrips();
  const item = list.find((t) => t.id === id);
  if (item) {
    item.name = name;
    localStorage.setItem(LS_MY_TRIPS, JSON.stringify(list));
  }
}
function removeMyTrip(id) {
  localStorage.setItem(LS_MY_TRIPS, JSON.stringify(getMyTrips().filter((t) => t.id !== id)));
}

// v21p17：自動從伺服器找出「我的 UID 已經在 access 裡」的行程，不必再靠連結／代碼。
// - 已刪除、已停用的行程不顯示；被移出行程（access 裡沒有我）的也不顯示。
// - 使用者按「✕ 從清單移除」的行程，記在 LS_HIDDEN_TRIPS，自動偵測不會再把它加回來；
//   之後再用連結／代碼打開那個行程（saveMyTrip）就會自動取消隱藏。
const LS_HIDDEN_TRIPS = "tp_hidden_trips"; // [tripId]
function getHiddenTrips() {
  try { return JSON.parse(localStorage.getItem(LS_HIDDEN_TRIPS) || "[]") || []; } catch { return []; }
}
function setHiddenTrips(ids) {
  try { localStorage.setItem(LS_HIDDEN_TRIPS, JSON.stringify([...new Set(ids)].slice(0, 200))); } catch { /* ignore */ }
}
function hideMyTrip(id) { setHiddenTrips([...getHiddenTrips(), id]); }
function unhideMyTrip(id) {
  const h = getHiddenTrips();
  if (h.includes(id)) setHiddenTrips(h.filter((x) => x !== id));
}

let tripListSyncing = false;
let tripListSyncedAt = 0;
async function syncMyTripsFromServer(force) {
  const uid = currentUid();
  if (!uid || tripListSyncing || isOffline()) return;
  if (!force && Date.now() - tripListSyncedAt < 30000) return;
  tripListSyncing = true;
  try {
    const q = query(collection(db, "trips"), where(new FieldPath("access", uid), "in", ["owner", "editor", "viewer"]));
    const snap = await withTimeout(getDocs(q), 12000);
    if (snap.metadata && snap.metadata.fromCache) return; // 只拿到本機快取就不當作伺服器結果，避免誤刪清單
    const hidden = new Set(getHiddenTrips());
    const local = getMyTrips();
    const localOrder = new Map(local.map((t, i) => [t.id, i]));
    const found = [];
    snap.forEach((d) => {
      const data = d.data();
      if (data.deleted === true || data.disabled === true) return;
      if (hidden.has(d.id)) return;
      found.push({ id: d.id, name: data.name || "(未命名行程)" });
    });
    // 本機已有的維持原順序；新發現的（例如被管理員加入的）排在最前面
    found.sort((a, b) => {
      const ia = localOrder.has(a.id) ? localOrder.get(a.id) : -1;
      const ib = localOrder.has(b.id) ? localOrder.get(b.id) : -1;
      return ia - ib;
    });
    localStorage.setItem(LS_MY_TRIPS, JSON.stringify(found.slice(0, 100)));
    tripListSyncedAt = Date.now();
    if (!state.tripId) renderWelcome();
    renderTripMenu();
  } catch (err) {
    console.warn("[trips] 自動偵測我的行程失敗，沿用本機清單", err);
  } finally {
    tripListSyncing = false;
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") syncMyTripsFromServer();
});
window.addEventListener("online", () => syncMyTripsFromServer(true));
// v21p7：記住「這台裝置是透過哪一組邀請連結進到哪個行程」。
// 以 tripId 為 key，所以不會把 A 行程的邀請帶到 B 行程；重新整理頁面也不會遺失。
// 這只是前端記憶，真正的驗證仍由 Firestore Rules（canRequestAccess）逐次核對邀請碼與行程。
const LS_PENDING_INVITES = "tp_pending_invites"; // { [tripId]: { code, at } }
const PENDING_INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
function readPendingInvites() {
  try {
    const o = JSON.parse(localStorage.getItem(LS_PENDING_INVITES) || "{}");
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}
function setPendingInvite(tripId, code) {
  if (!tripId || !code) return;
  try {
    const all = readPendingInvites();
    const now = Date.now();
    Object.keys(all).forEach((k) => { if (!all[k] || now - (all[k].at || 0) > PENDING_INVITE_TTL_MS) delete all[k]; });
    all[tripId] = { code, at: now };
    localStorage.setItem(LS_PENDING_INVITES, JSON.stringify(all));
  } catch { /* localStorage 不可用時，只是重新整理後要再點一次邀請連結 */ }
}
function getPendingInvite(tripId) {
  const item = readPendingInvites()[tripId];
  if (!item || !item.code || Date.now() - (item.at || 0) > PENDING_INVITE_TTL_MS) return null;
  return item.code;
}
function clearPendingInvite(tripId) {
  try {
    const all = readPendingInvites();
    if (!(tripId in all)) return;
    delete all[tripId];
    localStorage.setItem(LS_PENDING_INVITES, JSON.stringify(all));
  } catch { /* ignore */ }
}
function currentUid() {
  return auth.currentUser?.uid || null;
}

function memberUids(member) {
  let raw = member?.uids;
  // 相容 Firebase Console 可能誤存成 JSON 字串的情況：
  // "[\"uidA\",\"uidB\"]" -> ["uidA", "uidB"]
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      raw = Array.isArray(parsed) ? parsed : [raw];
    } catch {
      raw = raw.trim() ? [raw] : [];
    }
  }
  const values = Array.isArray(raw) ? [...raw] : [];
  if (member?.uid && !values.includes(member.uid)) values.unshift(member.uid);
  return [...new Set(values.filter((uid) => typeof uid === "string" && uid.trim()))];
}

// ------------------------------------------------------------
// 外觀設定（顏色 / 字型 / 字級）— 存在裝置本機，套用到整個網頁
// ------------------------------------------------------------
const state = {
  tripId: null,
  trip: null,          // { id, name, members:[{id,name,permission}], ... }
  days: [],             // [{id, title, date, order, blocks}]
  currentDayId: null,
  spots: [],            // spots of currentDayId
  currentSpotId: null,
  currentSpot: null,
  wishes: [],
  wishesLimit: 100,
  wishesHasMore: false,
  expenses: [],
  tripSection: "itinerary", // 'itinerary' | 'expenses'
  openedViaInvite: false, // 是否由邀請連結進入
  inviteCode: null, // 透過哪一組邀請連結代碼進入（用來計算該連結的使用次數）
};

const listenerRegistry = createListenerRegistry(onSnapshot);
// ------------------------------------------------------------
// 拆出模組的組裝（依賴注入；函式宣告會 hoist，所以可在此引用下方定義的函式）
// ------------------------------------------------------------
const {
  STRICT_TIMEOUT_MS, SNAP_OPTS, sync, isOffline, failMsg, withTimeout, offlineError,
  optimistic, setDoc, updateDoc, deleteDoc, addDoc, writeBatch, checkPending,
  noteServerState, updateSyncBadge, setManualOffline, syncNow, getOfflineDownloads,
  ensureCacheComplete, downloadTripForOffline, clearLocalOfflineData,
} = createSyncOffline({
  db, state, toast, offlineCacheMode, collection, doc, getDocs, query, orderBy,
  rawSetDoc, rawUpdateDoc, rawDeleteDoc, rawWriteBatch,
  enableNetwork, disableNetwork, waitForPendingWrites, terminate, clearIndexedDbPersistence,
});
const {
  openConfirm, renderAddDayModal, renderEditDayMetaModal, renderAddSpotModal,
  renderContentBlocks, renderSpotPage,
} = createSpotUi({
  state, toast, openModal, closeModal, closeSpotPanel, navigate, canEditItinerary,
  isOwner, myMember, fmtDateTime, ensureCacheComplete, placeBias, resolveMapHref,
  spotMapViewHref, createDay, updateDayMeta, createSpot, updateSpotMeta, updateSpotBlocks,
  deleteSpot, copySpotToDay, moveSpotToDay, addWish, updateWish, deleteWish, loadMoreWishes,
});
const {
  buildSegments, travelNeedsBetaNote, travelRowHtml, ensureTravelTimes,
  openSegmentModeModal, openFlightModal, openTravelSettingsModal, enableDragReorder,
  reorderSpotsByDrag, renderDaySelector, travelFailed, segId,
} = createTravelUi({
  state, db, doc, writeBatch, toast, openModal, closeModal, canEditItinerary, isOffline,
  placeBias, renderAddDayModal, renderTripHome, selectDay, moveDay, updateDayMeta, updateSpotMeta,
});
const {
  renderExpensesPage, renderBackgroundSettingsModal, renderCurrencySettingsModal,
} = createExpensesUi({
  state, toast, openModal, closeModal, openConfirm, navigate, myMember, canViewContent,
  canManageExpense, fmtMoney, fmtCurrencyAmt, todayStr, tripCurrencies, tripFxRates,
  refreshFxRate, saveTripFxRate, addExpense, updateExpense, deleteExpense,
  updateTripBackground, updateTripCurrencies,
});

function clearUnsub(key) { listenerRegistry.clear(key); }
function clearAllUnsub() { listenerRegistry.clearAll(); }

function myMember() {
  if (!state.trip || !currentUid()) return null;
  // 權限以 Firebase Authentication 的 UID 綁定，不再採用前端自行選擇的 memberId。
  return (state.trip.members || []).find((m) => memberUids(m).includes(currentUid())) || null;
}
function normalizePermission(permission) {
  return ["owner", "editor", "viewer"].includes(permission) ? permission : "viewer_unset";
}

function myPermission() {
  const m = myMember();
  return m ? normalizePermission(m.permission) : "viewer_unset"; // 尚未綁定身份或資料異常 -> 視同唯讀
}
function canEditItinerary() {
  const p = myPermission();
  return p === "owner" || p === "editor";
}
function isOwner() {
  return myPermission() === "owner";
}
// 是否已綁定此行程的成員身份（UID 對應到成員）。未綁定者看不到天數／景點／記帳內容。
function canViewContent() {
  return !!myMember();
}

// ------------------------------------------------------------
// Modal 系統
// ------------------------------------------------------------
let modalReturnFocus = null;
function openModal(titleHtml, bodyHtml) {
  const overlay = document.getElementById("modal-overlay");
  const box = document.getElementById("modal-box");
  if (overlay.classList.contains("hidden")) modalReturnFocus = document.activeElement;
  box.innerHTML = `<div class="modal-title" id="modal-title">${titleHtml}</div>${bodyHtml}`;
  overlay.classList.remove("hidden");
  // 開啟時把焦點移進對話框（第一個可操作元素，否則框本身）
  requestAnimationFrame(() => {
    if (overlay.classList.contains("hidden")) return;
    const target = box.querySelector("input, select, textarea, button:not([disabled]), [href], [tabindex]")
      || box;
    if (target === box) box.setAttribute("tabindex", "-1");
    target.focus?.({ preventScroll: true });
  });
}
function closeModal() {
  document.getElementById("modal-overlay").classList.add("hidden");
  document.getElementById("modal-box").innerHTML = "";
  if (modalReturnFocus && document.contains(modalReturnFocus)) {
    modalReturnFocus.focus?.({ preventScroll: true });
  }
  modalReturnFocus = null;
}
document.getElementById("modal-overlay").addEventListener("click", (e) => {
  if (e.target.id === "modal-overlay") closeModal();
});
document.addEventListener("keydown", (e) => {
  const overlay = document.getElementById("modal-overlay");
  if (!overlay || overlay.classList.contains("hidden")) return;
  if (e.key === "Escape") { e.preventDefault(); closeModal(); return; }
  if (e.key !== "Tab") return;
  // focus trap：Tab 在對話框內循環
  const box = document.getElementById("modal-box");
  const focusables = [...box.querySelectorAll(
    "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
  )].filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (!focusables.length) { e.preventDefault(); return; }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

// ------------------------------------------------------------
// 景點詳細面板（彈出式，取代整頁跳轉）
// ------------------------------------------------------------
function showSpotPanel() {
  document.getElementById("spot-panel-overlay").classList.remove("hidden");
}
function hideSpotPanel() {
  document.getElementById("spot-panel-overlay").classList.add("hidden");
  document.getElementById("spot-panel-content").innerHTML = "";
  clearUnsub("spot");
  clearUnsub("wishes");
}
function closeSpotPanel() {
  // 沿用路由，這樣網址列、上一頁鍵都會維持正確狀態
  navigate(`#/trip/${state.tripId}/day/${state.currentDayId}`);
}
document.getElementById("spot-panel-close").addEventListener("click", closeSpotPanel);
document.getElementById("spot-panel-overlay").addEventListener("click", (e) => {
  if (e.target.id === "spot-panel-overlay") closeSpotPanel();
});

// ------------------------------------------------------------
// 路由
// ------------------------------------------------------------
function navigate(hash) {
  if (window.location.hash === hash) {
    route();
  } else {
    window.location.hash = hash;
  }
}
window.addEventListener("hashchange", route);

function parseHash() {
  // #/trip/TRIPID
  // #/trip/TRIPID/day/DAYID
  // #/trip/TRIPID/day/DAYID/spot/SPOTID
  // #/trip/TRIPID/expenses
  // #/import/CODE
  // #/s/CODE  （分享行程用的短代碼）
  const h = window.location.hash.replace(/^#\/?/, "");
  const parts = h.split("/").filter(Boolean);
  const result = {};
  if (parts[0] === "import" && parts[1]) {
    result.importCode = safeDecodeURIComponent(parts[1]);
    return result;
  }
  if (parts[0] === "s" && parts[1]) {
    result.shortCode = safeDecodeURIComponent(parts[1]);
    return result;
  }
  if (parts[0] === "trip" && parts[1]) {
    result.tripId = parts[1];
    if (parts[2] === "day" && parts[3]) {
      result.dayId = parts[3];
      if (parts[4] === "spot" && parts[5]) {
        result.spotId = parts[5];
      }
    } else if (parts[2] === "expenses") {
      result.expenses = true;
    }
  }
  return result;
}

async function route() {
  const r = parseHash();

  if (r.importCode) {
    importSyncCode(r.importCode);
    return;
  }

  if (r.shortCode) {
    resolveTripShortCode(r.shortCode);
    return;
  }

  if (!r.tripId) {
    clearAllUnsub();
    state.tripId = null;
    state.trip = null;
    applyTripBackground(null);
    hideSpotPanel();
    renderWelcome();
    renderTripMenu();
    updateHeader();
    return;
  }

  if (state.tripId !== r.tripId) {
    // v21p7 修正：舊版這裡「一律」把邀請狀態清成 false。但 resolveTripShortCode() 是先設好邀請狀態、
    // 才 navigate 到 #/trip/ID，而 #/trip/ 路由的 r.shortCode 永遠是空的，所以邀請狀態每次都被清掉，
    // 導致持有有效邀請連結的人也只看到「請向統籌人索取邀請連結」。
    // 改成依 tripId 讀回這台裝置記住的邀請碼：從邀請連結進來就有，直接輸入別的行程 ID 則沒有（不會沿用別的行程的邀請）。
    const pendingCode = getPendingInvite(r.tripId);
    state.openedViaInvite = !!pendingCode;
    state.inviteCode = pendingCode || null;
    await loadTrip(r.tripId);
  }

  state.tripSection = r.expenses ? "expenses" : "itinerary";
  state.currentDayId = r.dayId || state.currentDayId;
  state.currentSpotId = r.spotId || null;

  if (!state.trip) {
    // 行程還在載入或不存在
    return;
  }

  // 行程已被管理員軟刪除：從本機「我的行程」移除，只顯示已刪除提示，不訂閱任何內容。
  if (state.trip.deleted === true) removeMyTrip(state.tripId);

  updateHeader();
  renderTripMenu();

  if (state.trip.deleted === true) {
    stopContentSubscriptions();
    hideSpotPanel();
    renderTripDeleted();
    return;
  }

  // 行程已被系統管理員停用：不論身份（含統籌人），一律不訂閱、不顯示內容，只顯示停用提示。
  // 這只是畫面上的提示，真正擋下寫入的是 Firestore Rules（見 firestore.rules 的 tripActive）。
  if (state.trip.disabled === true) {
    stopContentSubscriptions();
    hideSpotPanel();
    renderTripDisabled();
    return;
  }

  // 未綁定成員 UID 的訪客：不訂閱、不顯示任何天數／景點／記帳內容，只顯示申請畫面。
  if (!canViewContent()) {
    stopContentSubscriptions();
    hideSpotPanel();
    renderAccessGate();
    return;
  }
  // 已是成員：申請畫面用的監聽與暫存邀請都可以收掉了。
  clearUnsub("myRequest");
  clearPendingInvite(state.tripId);
  ensureContentSubscriptions();

  if (state.tripSection === "expenses") {
    hideSpotPanel();
    subscribeExpenses();
    renderExpensesPage();
  } else if (r.spotId) {
    renderTripHome(); // 讓面板底下的當天行程維持在畫面上
    showSpotPanel();
    subscribeSpot(r.dayId, r.spotId);
  } else {
    hideSpotPanel();
    renderTripHome();
  }
}


function ensureContentSubscriptions() {
  if (!listenerRegistry.has("days")) subscribeDays();
}
function stopContentSubscriptions() {
  ["days", "spots", "spot", "wishes", "expenses"].forEach(clearUnsub);
  spotsSubscribedDay = null;
  state.days = [];
  state.spots = [];
  state.expenses = [];
  state.wishes = [];
  state.currentSpot = null;
}

async function resolveTripShortCode(code) {
  if (isOffline()) {
    toast("目前離線，無法解析邀請連結。請恢復網路後再開一次；已加入的行程可從左上角選單直接開啟");
    navigate("");
    return;
  }
  renderLoading();
  const data = await getShortlinkData(code);
  if (!data || !["trip", "tripInvite"].includes(data.type) || !data.tripId) {
    toast("這組行程代碼或連結已失效，請確認是否輸入正確");
    navigate("");
    return;
  }
  if (data.type === "tripInvite" && !isInviteLinkValid(data)) {
    const status = inviteLinkStatus(data);
    toast(status === "revoked" ? "這組邀請連結已被統籌人撤銷，請索取新的邀請連結" : "這組邀請連結已過期，請索取新的邀請連結");
    navigate("");
    return;
  }
  state.openedViaInvite = data.type === "tripInvite";
  state.inviteCode = data.type === "tripInvite" ? code : null;
  if (data.type === "tripInvite") setPendingInvite(data.tripId, code);
  navigate(`#/trip/${data.tripId}`);
}

// ------------------------------------------------------------
// Firestore：行程（trip）
// ------------------------------------------------------------
let tripLoadSequence = 0;
async function loadTrip(tripId) {
  const loadSequence = ++tripLoadSequence;
  clearAllUnsub();
  state.tripId = tripId;
  state.trip = null;
  state.days = [];
  state.spots = [];
  state.currentDayId = null;
  state.currentSpotId = null;
  renderLoading();

  const tripRef = doc(db, "trips", tripId);
  // v21p6：先讀本機快取（離線或訊號差時立刻能打開）；快取沒有才問伺服器。
  // 之後的即時監聽（onSnapshot）會用伺服器上的最新內容接手更新。
  let snap = null;
  try { snap = await getDocFromCache(tripRef); } catch { snap = null; }
  if (loadSequence !== tripLoadSequence || state.tripId !== tripId) return;
  if (!snap || !snap.exists()) {
    try {
      snap = await getDoc(tripRef);
    } catch (err) {
      if (loadSequence !== tripLoadSequence || state.tripId !== tripId) return;
      if (err?.code === "permission-denied") {
        stopContentSubscriptions();
        hideSpotPanel();
        renderAccessGate();
        return;
      }
      console.error("[trip] 載入行程失敗", err);
      if (err?.code === "unavailable" || isOffline()) {
        toast("目前離線，而且這台裝置還沒有這個行程的離線資料。請先連上網路開啟一次，再到選單「離線與同步」下載");
      } else {
        toast("行程載入失敗，請稍後再試");
      }
      navigate("");
      return;
    }
  }
  if (loadSequence !== tripLoadSequence || state.tripId !== tripId) return;
  if (!snap.exists()) {
    toast("找不到這個行程，連結可能有誤");
    navigate("");
    return;
  }
  state.trip = { id: tripId, ...snap.data(SNAP_OPTS) };
  saveMyTrip(tripId, state.trip.name);
  applyTripBackground(state.trip.backgroundImageUrl, state.trip.backgroundDim);

  // includeMetadataChanges：為了知道目前是「來自本機快取」還是「伺服器最新資料」（判斷是否離線）。
  // 只有 metadata 變動、內容沒變時，不重新渲染畫面。
  const tripSig = (o) => { try { return JSON.stringify(o); } catch { return String(Math.random()); } };
  let lastTripSig = tripSig(snap.data(SNAP_OPTS));
  listenerRegistry.subscribe("trip", tripRef, (s) => {
    if (state.tripId !== tripId || loadSequence !== tripLoadSequence) return;
    noteServerState(s.metadata.fromCache);
    if (!s.exists()) return;
    const data = s.data(SNAP_OPTS);
    const sig = tripSig(data);
    if (sig === lastTripSig) return;
    lastTripSig = sig;
    state.trip = { id: tripId, ...data };
    updateMyTripName(tripId, state.trip.name);
    applyTripBackground(state.trip.backgroundImageUrl, state.trip.backgroundDim);
    updateHeader();
    // 若目前畫面跟成員/權限有關，重新渲染目前頁面
    route();
  }, (err) => {
    // 例如：這台裝置上的舊快取還在，但伺服器已確認你不再是成員
    if (err?.code === "permission-denied") {
      stopContentSubscriptions();
      hideSpotPanel();
      renderAccessGate();
      return;
    }
    console.error("[trip] 行程即時同步中斷", err);
  }, { includeMetadataChanges: true });
  // 天數等內容的訂閱改由 route() 依「是否已綁定成員身份」決定
}

async function createTrip(name, members) {
  const uid = currentUid();
  let ownerBound = false;
  const boundMembers = (members || []).map((m) => {
    const bindThisOwner = !!uid && m.permission === "owner" && !ownerBound;
    if (bindThisOwner) ownerBound = true;
    return { ...m, uid: bindThisOwner ? uid : (m.uid || null) };
  });
  const owner = boundMembers.find((m) => m.permission === "owner" && m.uid);
  const access = {};
  boundMembers.forEach((m) => {
    const uids = Array.isArray(m.uids) ? m.uids : (m.uid ? [m.uid] : []);
    uids.forEach((uid) => { if (uid && !access[uid]) access[uid] = m.permission; });
  });
  const ref = await addDoc(collection(db, "trips"), {
    name,
    members: boundMembers,
    ownerUid: owner?.uid || null,
    access,
    authModelVersion: 2,
    createdAt: serverTimestamp(),
  });
  saveMyTrip(ref.id, name);
  return ref.id;
}

// 成員清單儲存改用 Transaction 合併，避免整包覆寫蓋掉並發變更：
//  - baseMembers：開啟管理視窗當下的成員快照，用來分辨「我刪掉的人」與「期間新加入的人」
//  - 伺服器上、base 沒有、本地也沒有的成員＝視窗開著期間被核准加入的人，保留
//  - UID 合併：本地清單 + 伺服器在 base 之後新增的 UID（本地刻意移除的 UID 不會被補回）
//  - 權限：本地沒改（與 base 相同）但伺服器改了（例如核准時升為 editor）→ 採伺服器值
async function updateTripMembers(members, baseMembers = []) {
  if (isOffline()) throw new Error("目前離線，管理成員與權限需要網路連線，請恢復網路後再儲存");
  const tripRef = doc(db, "trips", state.tripId);
  const baseById = new Map((baseMembers || []).map((m) => [m.id, m]));
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(tripRef);
    if (!snap.exists()) throw new Error("行程資料不存在");
    const trip = snap.data();
    const ownerUid = trip.ownerUid || state.trip?.ownerUid || currentUid();
    const serverMembers = (trip.members || []).map((m) => ({ ...m, uids: memberUids(m) }));
    const serverById = new Map(serverMembers.map((m) => [m.id, m]));

    const merged = members.map((m) => {
      const local = { ...m, uids: memberUids(m) };
      const server = serverById.get(m.id);
      const base = baseById.get(m.id);
      if (server && base) {
        const baseUids = memberUids(base);
        const serverAddedUids = server.uids.filter((u) => !baseUids.includes(u) && !local.uids.includes(u));
        local.uids = [...local.uids, ...serverAddedUids];
        if (local.permission === base.permission && server.permission !== base.permission) {
          local.permission = server.permission;
        }
      }
      local.uid = local.uids[0] || null;
      return local;
    });
    // 期間新加入（base 與本地都沒有）的成員保留下來
    serverMembers.forEach((sm) => {
      if (!baseById.has(sm.id) && !merged.some((m) => m.id === sm.id)) {
        merged.push({ ...sm, uid: sm.uids[0] || null });
      }
    });

    const owners = merged.filter((m) => m.permission === "owner");
    const boundOwner = merged.find((m) => memberUids(m).includes(ownerUid));
    // 避免在成員管理畫面中意外移除真正的統籌人，或建立第二位 owner。
    if (!ownerUid || owners.length !== 1 || !boundOwner || boundOwner.permission !== "owner") {
      throw new Error("統籌人資料不完整，請保留原統籌人且不可新增第二位統籌人");
    }
    const access = {};
    merged.forEach((m) => {
      memberUids(m).forEach((uid) => { if (uid) access[uid] = m.permission; });
    });
    tx.update(tripRef, { members: merged, access, ownerUid, authModelVersion: 2 });
  });
}

const ACCESS_REQUEST_NAME_MAX = 20;
// 回傳 true 代表申請已送出（或已有待審申請）。requestedName 是申請人自己填的名字／暱稱，給統籌人辨識用。
async function createEditAccessRequest(requestedName) {
  const uid = currentUid();
  if (!uid || !state.tripId || canEditItinerary()) return false;
  if (isOffline()) { toast("目前離線，請恢復網路後再申請"); return false; }
  const name = String(requestedName || "").trim().slice(0, ACCESS_REQUEST_NAME_MAX);

  // 使用申請者 UID 作為文件 ID，避免訪客送出申請前必須查詢整個申請集合。
  // 同一個 UID 在同一個行程中只會有一筆申請資料。
  const requestRef = doc(db, "trips", state.tripId, "accessRequests", uid);
  const existing = await getDoc(requestRef);
  if (existing.exists()) {
    const data = existing.data();
    if (data.status === "pending") {
      toast("你已經送出過申請，請等待統籌人處理");
      return true;
    }
  }

  if (existing.exists()) {
    // 既有申請只更新必要欄位，避免 setDoc 覆寫並刪除歷史審核欄位；
    // 重新申請時必須使用目前有效的邀請連結，Rules 會同步驗證 inviteCode 與行程的對應關係。
    if (!state.openedViaInvite || !state.inviteCode) {
      throw new Error("需要有效的邀請連結才能重新申請");
    }
    await updateDoc(requestRef, {
      status: "pending",
      createdAt: serverTimestamp(),
      inviteCode: state.inviteCode,
      ...(name ? { requestedName: name } : {}),
    });
  } else {
    await setDoc(requestRef, {
      requestedUid: uid,
      status: "pending",
      createdAt: serverTimestamp(),
      inviteCode: state.openedViaInvite ? (state.inviteCode || null) : null,
      ...(name ? { requestedName: name } : {}),
    });
  }
  toast("已送出申請，請通知統籌人審核");
  return true;
}

async function loadAccessRequests() {
  // 只查待審申請；已結案紀錄不全量下載（數量用 count、清除時才抓 id）。
  const snap = await getDocs(query(
    collection(db, "trips", state.tripId, "accessRequests"),
    where("status", "==", "pending"),
  ));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}
async function countClosedAccessRequests() {
  try {
    const snap = await getCountFromServer(query(
      collection(db, "trips", state.tripId, "accessRequests"),
      where("status", "in", ["approved", "rejected"]),
    ));
    return snap.data().count || 0;
  } catch (err) {
    console.warn("[accessRequests] 已結案數量查詢失敗", err);
    return 0;
  }
}
async function loadClosedAccessRequestIds() {
  const snap = await getDocs(query(
    collection(db, "trips", state.tripId, "accessRequests"),
    where("status", "in", ["approved", "rejected"]),
  ));
  return snap.docs.map((d) => d.id);
}

// v21p5：批次刪除申請紀錄（統籌人專用）。每批 200 筆；不影響已寫入 trips.access 的成員身份。
async function deleteAccessRequests(requestIds) {
  if (!state.tripId || !requestIds.length) return 0;
  for (let i = 0; i < requestIds.length; i += 200) {
    const batch = writeBatch(db);
    requestIds.slice(i, i + 200).forEach((id) => batch.delete(doc(db, "trips", state.tripId, "accessRequests", id)));
    await batch.commit();
  }
  return requestIds.length;
}

const NEW_MEMBER_EDITOR = "__new_editor__";
const NEW_MEMBER_VIEWER = "__new_viewer__";
// options.overrideCap：統籌人在畫面上確認「已達次數上限仍要核准」後，帶 true 重新呼叫一次。
// 次數上限的判斷與遞增都在同一個 Transaction 內完成（見下方 shortlinkRef／mirrorRef），
// 避免兩筆申請「同時」被核准時各自依據舊的 usedCount 誤判成「還沒到上限」而一起超額通過。
async function approveAccessRequest(requestId, requestedUid, memberId, { overrideCap = false } = {}) {
  if (!state.tripId || !requestedUid || !memberId) {
    throw new Error("缺少核准申請所需資料");
  }
  if (isOffline()) throw new Error("目前離線，核准申請需要網路連線");
  const tripRef = doc(db, "trips", state.tripId);
  const requestRef = doc(db, "trips", state.tripId, "accessRequests", requestId);
  await runTransaction(db, async (tx) => {
    const [tripSnap, requestSnap] = await Promise.all([tx.get(tripRef), tx.get(requestRef)]);
    if (!tripSnap.exists() || !requestSnap.exists()) throw new Error("行程或申請資料不存在");
    const trip = tripSnap.data();
    const request = requestSnap.data();
    if (request.status !== "pending" || request.requestedUid !== requestedUid) {
      throw new Error("這筆申請已被處理，請重新整理後再試");
    }

    // 邀請連結次數上限：Transaction 內原子讀取 shortlinks/{code}（與其鏡像 inviteLinks/{code}）
    // 目前的 usedCount，跟這次核准的寫入放在同一個交易，讀到的一定是最新資料。
    let shortlinkRef = null;
    let mirrorRef = null;
    let shortlinkSnap = null;
    let mirrorSnap = null;
    if (request.inviteCode) {
      shortlinkRef = doc(db, "shortlinks", request.inviteCode);
      mirrorRef = doc(db, "trips", state.tripId, "inviteLinks", request.inviteCode);
      [shortlinkSnap, mirrorSnap] = await Promise.all([tx.get(shortlinkRef), tx.get(mirrorRef)]);
      if (shortlinkSnap.exists()) {
        const linkData = shortlinkSnap.data();
        const currentUsed = linkData.usedCount || 0;
        const atCap = linkData.maxUses != null && currentUsed >= linkData.maxUses;
        if (atCap && !overrideCap) {
          const capError = new Error("這組邀請連結已達使用次數上限");
          capError.capReached = true;
          throw capError;
        }
      }
    }

    const latestMembers = (trip.members || []).map((m) => ({ ...m }));
    if (memberId === NEW_MEMBER_EDITOR || memberId === NEW_MEMBER_VIEWER) {
      // v21p7：直接用申請人填的名字新增一位成員，不必統籌人先手動建好成員再綁定。
      const newName = String(request.requestedName || "").trim().slice(0, ACCESS_REQUEST_NAME_MAX) || "新成員";
      latestMembers.push({
        id: newLocalId(),
        name: newName,
        permission: memberId === NEW_MEMBER_VIEWER ? "viewer" : "editor",
        uid: requestedUid,
        uids: [requestedUid],
      });
    } else {
      const latestTarget = latestMembers.find((m) => m.id === memberId);
      if (!latestTarget || latestTarget.permission === "owner") throw new Error("找不到可綁定的成員");
      const uids = memberUids(latestTarget);
      latestTarget.uids = [...new Set([...uids, requestedUid])];
      latestTarget.uid = latestTarget.uids[0] || requestedUid;
      latestTarget.permission = "editor";
    }
    const access = {};
    latestMembers.forEach((m) => memberUids(m).forEach((u) => { if (u) access[u] = m.permission; }));
    tx.update(tripRef, { members: latestMembers, access, authModelVersion: 2 });
    tx.update(requestRef, { status: "approved", approvedMemberId: memberId, approvedAt: serverTimestamp() });

    if (shortlinkRef && shortlinkSnap.exists()) {
      tx.update(shortlinkRef, { usedCount: (shortlinkSnap.data().usedCount || 0) + 1 });
    }
    if (mirrorRef && mirrorSnap.exists()) {
      tx.update(mirrorRef, { usedCount: (mirrorSnap.data().usedCount || 0) + 1 });
    }
  });
}

async function rejectAccessRequest(requestId) {
  await updateDoc(doc(db, "trips", state.tripId, "accessRequests", requestId), {
    status: "rejected",
    rejectedAt: serverTimestamp(),
  });
}

async function updateTripCurrencies(currencies) {
  await updateDoc(doc(db, "trips", state.tripId), { currencies });
}

// 把某個幣別最新查到（或手動輸入）的匯率存回行程資料，這樣同行每個人看到的都是同一組匯率
async function saveTripFxRate(currency, rate, manual) {
  await updateDoc(doc(db, "trips", state.tripId), {
    [`fxRates.${currency}`]: { rate, updatedAt: todayStr(), manual: !!manual },
  });
}

function tripFxRates() {
  return (state.trip && state.trip.fxRates) || {};
}

// 嘗試自動查詢某幣別「最新」匯率（不指定日期，避免抓不到今天還沒公布的資料）並存回行程
async function refreshFxRate(currency) {
  if (currency === "TWD") return true;
  const rate = await fetchExchangeRate("latest", currency);
  if (rate) {
    await saveTripFxRate(currency, rate, false);
    return true;
  }
  return false;
}

async function updateTripBackground(url, dim) {
  const safeUrl = url ? safeMediaUrl(url) : "";
  if (url && !safeUrl) {
    toast("圖片網址格式不支援，請使用 http／https 網址或 PNG、JPG、GIF、WebP、AVIF 圖片 Data URL");
    return false;
  }
  await updateDoc(doc(db, "trips", state.tripId), { backgroundImageUrl: safeUrl, backgroundDim: dim });
  return true;
}

async function renameTrip(name) {
  await updateDoc(doc(db, "trips", state.tripId), { name });
}

// ------------------------------------------------------------
// Firestore：天數（days）
// ------------------------------------------------------------
function subscribeDays() {
  clearUnsub("days");
  const tripId = state.tripId;
  const q = query(collection(db, "trips", tripId, "days"), orderBy("order", "asc"));
  listenerRegistry.subscribe("days", q, (snap) => {
    if (state.tripId !== tripId) return;
    state.days = sortByOrder(snap.docs.map((d) => ({ id: d.id, ...d.data(SNAP_OPTS) })));
    if ((!state.currentDayId || !state.days.find((d) => d.id === state.currentDayId)) && state.days.length) {
      state.currentDayId = state.days[0].id;
    }
    if (state.currentDayId) ensureSpotsSubscription(state.currentDayId);
    if (state.tripSection === "itinerary" && !state.currentSpotId) {
      renderTripHome();
    } else if (state.currentSpotId) {
      // 天數列表變動也可能影響麵包屑，重繪 spot 頁
      renderSpotPage();
    }
  }, (err) => {
    console.error("[days] 天數同步失敗", err);
    toast("天數同步中斷，請確認網路或重新整理");
  });
}

let spotsSubscribedDay = null;
function ensureSpotsSubscription(dayId) {
  if (spotsSubscribedDay === dayId) return;
  spotsSubscribedDay = dayId;
  state.spots = [];
  subscribeSpots(dayId);
}

function selectDay(dayId) {
  state.currentDayId = dayId;
  state.currentSpotId = null;
  ensureSpotsSubscription(dayId);
  navigate(`#/trip/${state.tripId}/day/${dayId}`);
}

const itineraryStore = createItineraryStore({
  db, collection, doc, getDoc, getDocs, addDoc, updateDoc, writeBatch, serverTimestamp,
  placeToFields, spotToPlace,
});
// order 相同（舊資料撞號）時以 createdAt、id 當次要排序鍵，順序穩定不亂跳。
function sortByOrder(items) {
  const ts = (x) => {
    const c = x.createdAt;
    if (!c) return 0;
    if (typeof c.seconds === "number") return c.seconds * 1000 + Math.floor((c.nanoseconds || 0) / 1e6);
    const t = c.toDate ? c.toDate().getTime() : new Date(c).getTime();
    return Number.isNaN(t) ? 0 : t;
  };
  return [...items].sort((a, b) =>
    ((a.order ?? 0) - (b.order ?? 0)) || (ts(a) - ts(b)) || String(a.id).localeCompare(String(b.id)));
}
function nextOrder(items) {
  return items.reduce((max, x) => Math.max(max, typeof x.order === "number" ? x.order : -1), -1) + 1;
}

async function createDay(title, date) {
  const id = await itineraryStore.createDay(state.tripId, title, date, nextOrder(state.days));
  state.currentDayId = id;
  return id;
}
function updateDayMeta(dayId, data) {
  return itineraryStore.updateDayMeta(state.tripId, dayId, data);
}
async function updateDayBlocks(dayId, blocks, baseVersion) {
  try {
    return await itineraryStore.updateDayBlocks(state.tripId, dayId, blocks, baseVersion);
  } catch (err) {
    if (err && err.code === "blocks-conflict") { toast(err.message); renderTripHome(); return null; }
    throw err;
  }
}
function deleteDay(dayId) {
  return itineraryStore.deleteDay(state.tripId, dayId);
}
function moveDay(idx, delta) {
  return itineraryStore.moveDay(state.tripId, state.days, idx, delta);
}

function subscribeSpots(dayId) {
  clearUnsub("spots");
  const tripId = state.tripId;
  const q = query(collection(db, "trips", tripId, "days", dayId, "spots"), orderBy("order", "asc"));
  listenerRegistry.subscribe("spots", q, (snap) => {
    if (state.tripId !== tripId || state.currentDayId !== dayId) return;
    state.spots = sortByOrder(snap.docs.map((d) => ({ id: d.id, ...d.data(SNAP_OPTS) })));
    if (state.tripSection === "itinerary" && !state.currentSpotId) {
      renderTripHome();
    }
  }, (err) => {
    console.error("[spots] 景點同步失敗", err);
    toast("景點同步中斷，請確認網路或重新整理");
  });
}

async function createSpot(dayId, title, time, place) {
  return itineraryStore.createSpot(state.tripId, dayId, title, time, place, nextOrder(state.spots));
}

// 景點座標與地點欄位轉換已移至 place-utils.js。
// 「在 Google 地圖上查看」的網址：優先用選定的地點；沒有的話退回舊的地圖連結，再退回用景點名稱搜尋
function spotMapViewHref(spot) {
  if (spot && typeof spot.lat === "number" && typeof spot.lng === "number") {
    const coord = `${spot.lat},${spot.lng}`;
    if (spot.placeId) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(spot.placeName || coord)}&query_place_id=${encodeURIComponent(spot.placeId)}`;
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(coord)}`;
  }
  return resolveMapHref(spot && spot.mapUrl, null, spot && spot.title);
}
// 搜尋偏好中心：本日已有座標的景點的平均位置。
function placeBias() {
  const pts = state.spots.map(endpointFor).filter((e) => e && e.lat != null);
  if (!pts.length) return null;
  return { lat: pts.reduce((a, e) => a + e.lat, 0) / pts.length, lng: pts.reduce((a, e) => a + e.lng, 0) / pts.length };
}
function updateSpotMeta(dayId, spotId, data) {
  return itineraryStore.updateSpotMeta(state.tripId, dayId, spotId, data);
}
async function updateSpotBlocks(dayId, spotId, blocks, baseVersion) {
  try {
    return await itineraryStore.updateSpotBlocks(state.tripId, dayId, spotId, blocks, baseVersion);
  } catch (err) {
    if (err && err.code === "blocks-conflict") { toast(err.message); renderSpotPage(); return null; }
    throw err;
  }
}
function deleteSpot(dayId, spotId) {
  return itineraryStore.deleteSpot(state.tripId, dayId, spotId);
}
function copySpotToDay(spot, targetDayId) {
  return itineraryStore.copySpotToDay(state.tripId, spot, targetDayId);
}
function moveSpotToDay(sourceDayId, spot, targetDayId) {
  return itineraryStore.moveSpotToDay(state.tripId, sourceDayId, spot, targetDayId);
}
function moveSpot(dayId, idx, delta) {
  return itineraryStore.moveSpot(state.tripId, dayId, state.spots, idx, delta);
}

function subscribeSpot(dayId, spotId) {
  clearUnsub("spot");
  clearUnsub("wishes");
  if (state.currentSpotId !== spotId) { state.wishesLimit = 100; state.wishesHasMore = false; }
  const tripId = state.tripId;
  const spotRef = doc(db, "trips", tripId, "days", dayId, "spots", spotId);
  listenerRegistry.subscribe("spot", spotRef, (s) => {
    if (state.tripId !== tripId || state.currentDayId !== dayId || state.currentSpotId !== spotId) return;
    if (!s.exists()) {
      toast("這個景點已被刪除");
      navigate(`#/trip/${state.tripId}/day/${dayId}`);
      return;
    }
    state.currentSpot = { id: s.id, ...s.data(SNAP_OPTS) };
    renderSpotPage();
  }, (err) => {
    console.error("[spot] 景點詳細資料同步失敗", err);
    toast("景點資料同步中斷");
  });
  const wq = query(collection(db, "trips", tripId, "days", dayId, "spots", spotId, "wishes"),
    orderBy("createdAt", "desc"), limit(state.wishesLimit + 1));
  listenerRegistry.subscribe("wishes", wq, (snap) => {
    if (state.tripId !== tripId || state.currentDayId !== dayId || state.currentSpotId !== spotId) return;
    // 多抓 1 筆判斷是否還有更舊留言；畫面只顯示 wishesLimit 筆，「載入更多」再放大上限重訂閱。
    state.wishesHasMore = snap.docs.length > state.wishesLimit;
    state.wishes = snap.docs.slice(0, state.wishesLimit).map((d) => ({ id: d.id, ...d.data(SNAP_OPTS) }));
    renderSpotPage();
  }, (err) => {
    console.error("[wishes] 許願池同步失敗", err);
    toast("許願池留言同步中斷");
  });
}

function loadMoreWishes() {
  state.wishesLimit += 100;
  if (state.currentDayId && state.currentSpotId) subscribeSpot(state.currentDayId, state.currentSpotId);
}
const wishStore = createWishStore({ db, collection, doc, addDoc, updateDoc, deleteDoc, serverTimestamp });
async function addWish(dayId, spotId, text, imageUrl, mapUrl, mapAddress) {
  const m = myMember();
  return wishStore.create(state.tripId, dayId, spotId, { text, imageUrl, mapUrl, mapAddress }, { member: m, uid: currentUid() });
}
function updateWish(dayId, spotId, wishId, data) {
  return wishStore.update(state.tripId, dayId, spotId, wishId, data);
}
function deleteWish(dayId, spotId, wishId) {
  return wishStore.remove(state.tripId, dayId, spotId, wishId);
}

// ------------------------------------------------------------
// Firestore：記帳（expenses）
// ------------------------------------------------------------
function subscribeExpenses() {
  clearUnsub("expenses");
  const tripId = state.tripId;
  const q = query(collection(db, "trips", tripId, "expenses"), orderBy("date", "asc"));
  listenerRegistry.subscribe("expenses", q, (snap) => {
    if (state.tripId !== tripId) return;
    state.expenses = snap.docs.map((d) => ({ id: d.id, ...d.data(SNAP_OPTS) }));
    if (state.tripSection === "expenses") renderExpensesPage();
  }, (err) => {
    console.error("[expenses] 記帳同步失敗", err);
    toast("記帳資料同步中斷");
  });
}

function canManageExpense(expense) {
  if (canEditItinerary()) return true;
  return !!expense && expense.createdByUid === currentUid();
}

const expenseStore = createExpenseStore({ db, collection, doc, addDoc, updateDoc, deleteDoc, serverTimestamp });

async function addExpense(input) {
  const uid = currentUid();
  const tripId = state.tripId;
  if (!uid || !canViewContent() || !tripId) throw new Error("未登入或尚未綁定行程成員");
  return expenseStore.create(tripId, input, uid);
}
async function updateExpense(expenseId, input) {
  const tripId = state.tripId;
  if (!tripId || !canManageExpense(state.expenses.find((item) => item.id === expenseId))) throw new Error("你沒有修改這筆記帳的權限");
  return expenseStore.update(tripId, expenseId, input);
}
async function deleteExpense(expenseId) {
  const tripId = state.tripId;
  if (!tripId || !canManageExpense(state.expenses.find((item) => item.id === expenseId))) throw new Error("你沒有刪除這筆記帳的權限");
  return expenseStore.remove(tripId, expenseId);
}


// ------------------------------------------------------------
// Header / 選單
// ------------------------------------------------------------
function updateHeader() {
  const nameEl = document.getElementById("header-trip-name");
  const badge = document.getElementById("current-member-badge");
  const shareBtn = document.getElementById("share-btn");
  const renameBtn = document.getElementById("rename-trip-btn");
  // v21p9：「⚙️ 行程設定」只給統籌人（owner）看；裡面收著背景／貨幣／成員管理／邀請連結
  const settingsBtn = document.getElementById("trip-settings-btn");
  const showOwnerTools = !!(state.trip && state.trip.deleted !== true && isOwner());
  settingsBtn.classList.toggle("hidden", !showOwnerTools);
  if (state.trip) {
    nameEl.textContent = state.trip.name;
    const m = myMember();
    badge.textContent = m
      ? `你是：${m.name}${m.permission === "viewer" ? "（唯讀）" : ""}`
      : "尚未綁定身份";
    badge.classList.remove("hidden");
    renameBtn.classList.toggle("hidden", !isOwner());
  } else {
    nameEl.textContent = "旅行行程規劃工具";
    badge.classList.add("hidden");
    renameBtn.classList.add("hidden");
  }
}

document.getElementById("rename-trip-btn").addEventListener("click", () => {
  if (!state.trip) return;
  openModal("重新命名行程", `
    <div class="form-row"><label>行程名稱</label><input type="text" id="rename-trip-input" value="${escapeHtml(state.trip.name)}"></div>
    <div class="form-actions">
      <button class="secondary-btn" id="rename-cancel">取消</button>
      <button class="primary-btn" id="rename-confirm">儲存</button>
    </div>
  `);
  const input = document.getElementById("rename-trip-input");
  input.focus();
  input.select();
  document.getElementById("rename-cancel").onclick = closeModal;
  document.getElementById("rename-confirm").onclick = async () => {
    const name = input.value.trim();
    if (!name) return toast("請輸入行程名稱");
    await renameTrip(name);
    closeModal();
  };
});

// v21p9：行程設定（僅統籌人）。把四個管理功能收在同一個入口。
function renderTripSettingsModal() {
  if (!isOwner()) return;
  const items = [
    ["members", "👥", "管理成員與權限", "成員、權限、編輯權限申請", renderManageMembersModal],
    ["share", "🔗", "邀請連結", "建立與管理邀請連結", renderShareTripModal],
    ["background", "🖼️", "背景圖片設定", "行程背景與遮罩", renderBackgroundSettingsModal],
    ["currency", "💱", "貨幣設定", "記帳使用的貨幣與匯率", renderCurrencySettingsModal],
  ];
  openModal("⚙️ 行程設定", `
    <div class="settings-list">
      ${items.map(([key, icon, label, desc]) => `
        <button type="button" class="settings-item" data-key="${key}">
          <span class="settings-item-icon">${icon}</span>
          <span class="settings-item-text"><b>${label}</b><small>${desc}</small></span>
          <span class="settings-item-arrow">›</span>
        </button>`).join("")}
    </div>
    <div class="form-actions"><button class="secondary-btn" id="trip-settings-close">關閉</button></div>
  `);
  document.getElementById("trip-settings-close").onclick = closeModal;
  document.querySelectorAll(".settings-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const it = items.find((x) => x[0] === btn.dataset.key);
      closeModal();
      if (it && isOwner()) it[4]();
    });
  });
}
document.getElementById("trip-settings-btn").addEventListener("click", renderTripSettingsModal);

// ------------------------------------------------------------
// 邀請連結（可設定到期時間、次數上限，撤銷後可永久刪除，多組並存）
// 對照表存兩份：shortlinks/{code} 是給任何人用代碼查詢用的公開解析表（不可列出所有代碼）；
// trips/{tripId}/inviteLinks/{code} 是給統籌人在「管理成員與權限」列出/管理自己行程邀請連結用的鏡像資料。
// 兩份用同一組 code 當文件 ID，撤銷／改期限時會同時更新。
// ------------------------------------------------------------
async function createTripInviteLink({ label, expiresAt, maxUses } = {}) {
  if (isOffline()) return { code: null, error: "offline" };
  const tripId = state.tripId;
  const uid = currentUid();
  for (let i = 0; i < 6; i++) {
    const code = genShortCode();
    const payload = {
      type: "tripInvite",
      tripId,
      label: (label || "").trim() || null,
      createdAt: serverTimestamp(),
      createdBy: uid,
      expiresAt: expiresAt ? Timestamp.fromDate(expiresAt) : null,
      revoked: false,
      // 次數上限預設無限（null），由統籌人手動調整；核准編輯權限申請時前端會核對已核准人數，
      // 不是靠訪客端自行遞增計數，所以不需要後端也能可靠地擋住超過次數的核准。
      maxUses: maxUses || null,
      usedCount: 0,
    };
    try {
      const batch = rawWriteBatch(db);
      batch.set(doc(db, "shortlinks", code), payload);
      batch.set(doc(db, "trips", tripId, "inviteLinks", code), payload);
      await withTimeout(batch.commit(), STRICT_TIMEOUT_MS);
      return { code, error: null };
    } catch (err) {
      console.error("[inviteLinks] 建立邀請連結失敗", err);
      if (err && err.code === "timeout") return { code: null, error: "offline" };
      if (err && err.code === "permission-denied") {
        return { code: null, error: "permission-denied" };
      }
      // 其他錯誤（極少見的代碼剛好撞號）重新抽一組再試
    }
  }
  return { code: null, error: "unknown" };
}

async function loadInviteLinks() {
  if (!state.tripId) return [];
  try {
    const q = query(collection(db, "trips", state.tripId, "inviteLinks"), orderBy("createdAt", "desc"));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.error("[inviteLinks] 讀取邀請連結清單失敗", err);
    return null; // 讀取失敗（例如規則尚未更新）與「沒有任何連結」區分開來
  }
}

async function deleteInviteLink(code) {
  if (isOffline()) throw offlineError();
  const batch = rawWriteBatch(db);
  batch.delete(doc(db, "shortlinks", code));
  batch.delete(doc(db, "trips", state.tripId, "inviteLinks", code));
  await withTimeout(batch.commit(), STRICT_TIMEOUT_MS);
}

async function setInviteLinkExpiry(code, expiresAtDateOrNull) {
  if (isOffline()) throw offlineError();
  const value = expiresAtDateOrNull ? Timestamp.fromDate(expiresAtDateOrNull) : null;
  const batch = rawWriteBatch(db);
  batch.update(doc(db, "shortlinks", code), { expiresAt: value });
  batch.update(doc(db, "trips", state.tripId, "inviteLinks", code), { expiresAt: value });
  await withTimeout(batch.commit(), STRICT_TIMEOUT_MS);
}

// 次數上限：留空／null 代表無限次，統籌人可隨時調整，跟到期時間走同一套「手動調整」邏輯。
async function setInviteLinkMaxUses(code, maxUsesOrNull) {
  if (isOffline()) throw offlineError();
  const batch = rawWriteBatch(db);
  batch.update(doc(db, "shortlinks", code), { maxUses: maxUsesOrNull });
  batch.update(doc(db, "trips", state.tripId, "inviteLinks", code), { maxUses: maxUsesOrNull });
  await withTimeout(batch.commit(), STRICT_TIMEOUT_MS);
}

function inviteLinkStatus(link) {
  if (link.revoked) return "revoked";
  if (link.expiresAt) {
    const ms = link.expiresAt.toMillis ? link.expiresAt.toMillis() : new Date(link.expiresAt).getTime();
    if (ms <= Date.now()) return "expired";
  }
  return "active";
}
function isInviteLinkValid(data) {
  return inviteLinkStatus(data) === "active";
}
function inviteLinkStatusLabel(status) {
  if (status === "revoked") return "已撤銷";
  if (status === "expired") return "已過期";
  return "使用中";
}
// datetime-local <input> 的值（本地時間，無時區）轉成 Date 物件
function parseDatetimeLocal(value) {
  if (!value) return null;
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}
// Firestore Timestamp -> 填回 <input type=datetime-local> 需要的字串（本地時間）
function toDatetimeLocalValue(timestamp) {
  if (!timestamp) return "";
  const d = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// v21p19：邀請連結帶 ?openExternalBrowser=1 —— 在 LINE 裡點開時會自動改用手機預設瀏覽器，
// 避開 Google 不允許在 App 內建瀏覽器登入的限制。其他 App 會忽略這個參數，不影響使用。
function inviteUrlOf(code) {
  return `${window.location.origin}${window.location.pathname}?openExternalBrowser=1#/s/${code}`;
}

// 分享行程：只保留「邀請連結」這一種分享方式
async function renderShareTripModal() {
  if (!isOwner()) {
    openModal("分享此行程", `
      <p style="font-size:13px;color:var(--text-muted);margin-top:0;">邀請連結由統籌人建立與管理。若想邀請其他人加入，請聯絡統籌人取得邀請連結。</p>
      <div class="form-actions"><button class="primary-btn" id="share-close-btn">關閉</button></div>
    `);
    document.getElementById("share-close-btn").onclick = closeModal;
    return;
  }

  openModal("分享此行程", `<p style="color:var(--text-muted);">正在讀取邀請連結...</p>`);
  const links = await loadInviteLinks();
  if (links === null) {
    openModal("分享此行程", `
      <p style="color:var(--danger);">邀請連結載入失敗，請確認 Firestore Rules 是否已更新（inviteLinks 集合）。</p>
      <div class="form-actions"><button class="secondary-btn" id="share-close-btn">關閉</button></div>
    `);
    document.getElementById("share-close-btn").onclick = closeModal;
    return;
  }
  const active = links.filter((l) => inviteLinkStatus(l) === "active");

  openModal("分享此行程", `
    <p style="font-size:13px;color:var(--text-muted);margin-top:0;">把邀請連結傳給同行的人。對方打開後需先申請加入，經你核准並綁定成員身份後，才能看到行程內容。</p>
    <p style="font-size:12px;color:var(--danger);margin-top:-4px;">🔑 邀請連結就像鑰匙：知道連結的人都能送出加入申請。請只傳給要邀請的人；若不慎外流，請立即到「設定到期時間／刪除連結」撤銷並重建。</p>
    ${active.length ? active.map((l) => {
      const url = inviteUrlOf(l.id);
      const expiry = l.expiresAt ? `到期：${toDatetimeLocalValue(l.expiresAt).replace("T", " ")}` : "永久有效";
      return `
        <div class="invite-link-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:13px;">${escapeHtml(l.label || "（未命名連結）")}</strong>
            <span style="font-size:12px;color:var(--text-muted);">${escapeHtml(expiry)}</span>
          </div>
          <input type="text" readonly value="${escapeHtml(url)}" style="width:100%;margin-top:6px;font-size:12px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;">
          <button class="secondary-btn full-width copy-share-invite-btn" data-url="${escapeHtml(url)}" style="margin-top:8px;">📋 複製邀請連結</button>
        </div>`;
    }).join("") : `<p style="font-size:13px;color:var(--text-muted);">目前沒有可用的邀請連結，請先建立一組。</p>`}
    <button class="primary-btn full-width" id="create-share-invite-btn" style="margin-top:10px;">＋ 建立新的邀請連結（永久有效）</button>
    <button class="secondary-btn full-width" id="goto-invite-manage-btn" style="margin-top:8px;">⚙️ 設定到期時間／刪除連結</button>
    <div class="form-actions">
      ${navigator.share && active.length ? `<button class="secondary-btn" id="native-share-btn">📤 用系統分享</button>` : ""}
      <button class="primary-btn" id="share-close-btn">完成</button>
    </div>
  `);
  document.getElementById("share-close-btn").onclick = closeModal;
  document.querySelectorAll("#modal-box .copy-share-invite-btn").forEach((btn) => {
    btn.addEventListener("click", () => copyText(btn.dataset.url, "邀請連結已複製"));
  });
  document.getElementById("create-share-invite-btn").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "建立中...";
    const result = await createTripInviteLink({});
    if (!result.code) {
      toast(shortlinkErrorMessage(result.error));
      btn.disabled = false;
      btn.textContent = "＋ 建立新的邀請連結（永久有效）";
      return;
    }
    toast("已建立邀請連結");
    renderShareTripModal();
  });
  document.getElementById("goto-invite-manage-btn").addEventListener("click", () => {
    closeModal();
    renderManageMembersModal();
  });
  const nativeBtn = document.getElementById("native-share-btn");
  if (nativeBtn) {
    nativeBtn.addEventListener("click", () => {
      navigator.share({ title: state.trip?.name || "旅行行程", url: inviteUrlOf(active[0].id) }).catch(() => {});
    });
  }
}

document.getElementById("appearance-btn").addEventListener("click", renderAppearanceModal);

// 把目前畫面上實際生效的顏色讀出來（轉成 #rrggbb），讓「自訂」第一次開啟時是從目前主題微調，而不是從零開始
function snapshotCurrentPalette() {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const cs = getComputedStyle(document.documentElement);
  const out = {};
  PALETTE_FIELDS.forEach((f) => {
    probe.style.color = "";
    probe.style.color = cs.getPropertyValue(f.cssVar).trim();
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(probe).color);
    out[f.key] = m ? "#" + [m[1], m[2], m[3]].map((v) => (+v).toString(16).padStart(2, "0")).join("") : DEFAULT_CUSTOM_PALETTE[f.key];
  });
  probe.remove();
  return out;
}

function renderAppearanceModal() {
  const current = loadAppearance();

  openModal("外觀設定", `
    <p style="font-size:13px;color:var(--text-muted);margin-top:0;">這些設定只會套用在這台裝置／瀏覽器上，不會影響同行人看到的樣子。</p>

    <div class="form-row">
      <label>色彩主題</label>
      <div class="theme-swatch-grid" id="theme-swatch-grid">
        ${THEME_PRESETS.map((t) => `
          <button class="theme-swatch ${current.themeId === t.id ? "active" : ""}" data-theme="${escapeHtml(t.id)}">
            <span class="theme-swatch-dot" style="${t.id === "custom"
              ? "background:conic-gradient(#e5484d,#f5a524,#46a758,#2bb3d9,#8e4ec6,#e5484d);"
              : `background:linear-gradient(135deg,${t.c1} 50%,${t.c2} 50%);`}"></span>
            <span class="theme-swatch-label">${escapeHtml(t.name)}</span>
          </button>
        `).join("")}
      </div>
      <div class="palette-editor ${current.themeId === "custom" ? "" : "hidden"}" id="palette-editor">
        <p class="palette-hint">點色塊挑選顏色，畫面會即時變化；按「還原」可回到你這次打開時的顏色。</p>
        <div class="palette-grid">
          ${PALETTE_FIELDS.map((f) => `
            <label class="palette-item"><input type="color" data-key="${f.key}" value="${loadCustomPalette()[f.key]}"><span>${escapeHtml(f.label)}</span></label>
          `).join("")}
        </div>
        <div class="form-actions" style="margin-top:12px;justify-content:flex-start;gap:8px;">
          <select id="palette-base" aria-label="以哪個主題為起點">
            ${THEME_PRESETS.filter((t) => t.id !== "custom").map((t) => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join("")}
          </select>
          <button class="secondary-btn" id="palette-copy-btn" type="button">以此主題為起點</button>
          <button class="secondary-btn" id="palette-undo-btn" type="button">還原</button>
        </div>
      </div>
    </div>

    <div class="form-row">
      <label>文字大小</label>
      <div class="size-option-row" id="size-option-row">
        ${SIZE_PRESETS.map((s) => `
          <button class="size-option-btn ${current.sizeId === s.id ? "active" : ""}" data-size="${escapeHtml(s.id)}">${escapeHtml(s.name)}</button>
        `).join("")}
      </div>
    </div>

    <div class="form-actions">
      <button class="secondary-btn" id="appearance-reset-btn">恢復預設</button>
      <button class="primary-btn" id="appearance-close-btn">完成</button>
    </div>
  `);

  const applyAndSave = (patch) => {
    const settings = { ...loadAppearance(), ...patch };
    saveAppearance(settings);
    applyAppearance(settings);
  };
  const editor = document.getElementById("palette-editor");
  const paletteAtOpen = loadCustomPalette();
  const syncPickers = (p) => editor.querySelectorAll('input[type="color"]').forEach((i) => { i.value = p[i.dataset.key]; });

  document.querySelectorAll("#theme-swatch-grid .theme-swatch").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.theme;
      // 第一次選「自訂」（還沒存過色盤）時，以目前畫面的顏色當起點
      if (id === "custom" && !localStorage.getItem(LS_CUSTOM_PALETTE)) {
        const snap = snapshotCurrentPalette();
        saveCustomPalette(snap);
        syncPickers(snap);
      }
      applyAndSave({ themeId: id });
      editor.classList.toggle("hidden", id !== "custom");
      document.querySelectorAll("#theme-swatch-grid .theme-swatch").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  editor.querySelectorAll('input[type="color"]').forEach((input) => {
    input.addEventListener("input", () => {
      const p = { ...loadCustomPalette(), [input.dataset.key]: input.value };
      saveCustomPalette(p);
      applyAndSave({ themeId: "custom" });
    });
  });
  document.getElementById("palette-copy-btn").addEventListener("click", () => {
    // 先暫時套用選到的主題、讀出它的實際顏色，存成自訂色盤，再切回自訂
    const base = document.getElementById("palette-base").value;
    applyAppearance({ ...loadAppearance(), themeId: base });
    const snap = snapshotCurrentPalette();
    saveCustomPalette(snap);
    syncPickers(snap);
    applyAndSave({ themeId: "custom" });
  });
  document.getElementById("palette-undo-btn").addEventListener("click", () => {
    saveCustomPalette(paletteAtOpen);
    syncPickers(paletteAtOpen);
    applyAndSave({ themeId: "custom" });
  });
  document.querySelectorAll("#size-option-row .size-option-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyAndSave({ sizeId: btn.dataset.size });
      document.querySelectorAll("#size-option-row .size-option-btn").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  document.getElementById("appearance-reset-btn").addEventListener("click", () => {
    saveAppearance({ themeId: "auto", sizeId: "md" });
    applyAppearance({ themeId: "auto", sizeId: "md" });
    closeModal();
    renderAppearanceModal();
  });
  document.getElementById("appearance-close-btn").onclick = closeModal;
}

document.getElementById("menu-toggle-btn").addEventListener("click", () => {
  document.getElementById("menu-overlay").classList.remove("hidden");
  document.getElementById("trip-menu").classList.remove("hidden");
  document.getElementById("menu-toggle-btn").setAttribute("aria-expanded", "true");
});
document.getElementById("menu-close-btn").addEventListener("click", closeMenu);
document.getElementById("menu-home-btn").addEventListener("click", () => {
  closeMenu();
  navigate(""); // 回到旅行工作台／行程總覽，不登出、不清除目前行程資料
});
document.getElementById("menu-overlay").addEventListener("click", closeMenu);
function closeMenu() {
  document.getElementById("menu-overlay").classList.add("hidden");
  document.getElementById("trip-menu").classList.add("hidden");
  document.getElementById("menu-toggle-btn")?.setAttribute("aria-expanded", "false");
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !document.getElementById("trip-menu").classList.contains("hidden")) closeMenu();
});

function renderTripMenu() {
  const list = document.getElementById("trip-list");
  const trips = getMyTrips();
  if (!trips.length) {
    list.innerHTML = `<li style="color:var(--text-muted);cursor:default;">還沒有任何行程</li>`;
  } else {
    list.innerHTML = trips.map((t) => `
      <li class="${t.id === state.tripId ? "active" : ""}" data-tripid="${escapeHtml(t.id)}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(t.name)}</span>
        <span class="icon-btn remove-trip-btn" data-tripid="${escapeHtml(t.id)}" title="從清單移除" style="font-size:14px;">✕</span>
      </li>`).join("");
    list.querySelectorAll("li[data-tripid]").forEach((li) => {
      li.addEventListener("click", (e) => {
        if (e.target.classList.contains("remove-trip-btn")) return;
        navigate(`#/trip/${li.dataset.tripid}`);
        closeMenu();
      });
    });
    list.querySelectorAll(".remove-trip-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        removeMyTrip(btn.dataset.tripid);
        hideMyTrip(btn.dataset.tripid);
        renderTripMenu();
      });
    });
  }
}

document.getElementById("new-trip-btn").addEventListener("click", () => {
  closeMenu();
  renderNewTripModal();
});
// ------------------------------------------------------------
// v21p6：「離線與同步」面板
// ------------------------------------------------------------
function fmtDownloadInfo(dl) {
  if (!dl) return "尚未下載。出發前在有網路時按一次，離線時才能完整查看所有天數、景點、留言與記帳。";
  const when = new Date(dl.at).toLocaleString("zh-Hant-TW", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  return `上次下載：${when}（${dl.days} 天、${dl.spots} 個景點、${dl.wishes} 則留言、${dl.expenses} 筆記帳）。之後別人的新內容，開網頁時會自動更新進來。`;
}
function renderOfflineModal() {
  closeMenu();
  const canDownload = !!state.tripId && !!state.trip && canViewContent();
  openModal("📴 離線與同步", `
    <div id="offline-panel-status" class="offline-status"></div>
    <div class="offline-actions">
      <button class="primary-btn full-width" id="offline-sync-now">☁️ 立即同步</button>
      ${canDownload ? `
        <button class="secondary-btn full-width" id="offline-download">⬇️ 下載此行程供離線使用</button>
        <div class="offline-note" id="offline-dl-info">${escapeHtml(fmtDownloadInfo(getOfflineDownloads()[state.tripId]))}</div>` : `
        <div class="offline-note">先開啟某個行程，這裡才會出現「下載此行程」。</div>`}
      <button class="secondary-btn full-width" id="offline-toggle">${sync.manualOffline ? "🌐 結束離線模式（連線並同步）" : "📴 開啟離線模式（訊號很差時使用）"}</button>
      ${sync.failedCount > 0 ? `<button class="secondary-btn full-width" id="offline-clear-failed">我知道了，清除警示</button>` : ""}
    </div>
    <details class="offline-help">
      <summary>離線時可以做什麼？（點開查看）</summary>
      <ul>
        <li>可以照常查看行程、新增／修改景點與內容、許願池留言、記帳。變更會先存在這台裝置。</li>
        <li>恢復網路後，<b>請保持網頁開啟</b>，等狀態顯示「已同步」，其他人才看得到。若中途關掉網頁，下次再打開網站時會繼續上傳。</li>
        <li>離線時<b>無法</b>：建立邀請連結／同步代碼、管理成員與權限、核准編輯申請、自動查匯率（匯率可手動輸入）。</li>
        <li>這台裝置必須<b>先在有網路時開過該行程</b>，離線才看得到；建議出發前按「下載此行程」。</li>
        <li>離線時刪除整天、刪除景點、搬移／複製景點，需要先下載過該行程。</li>
        <li>圖片是外部網址，離線時通常不會顯示（除非瀏覽器剛好暫存過）。地圖連結需要網路才能開。</li>
        <li>⚠️ 兩個人都離線、又改到<b>同一個景點（或同一天）的內容區塊</b>時，後上傳的會覆蓋先上傳的。分開改不同景點、不同記帳明細不會互相影響。</li>
        <li>離線期間如果你的權限被統籌人調整，或行程被停用，恢復連線後那些變更可能被伺服器拒絕，畫面會還原並跳出警示。</li>
      </ul>
    </details>
    <div class="form-actions">
      <button class="secondary-btn" id="offline-close">關閉</button>
    </div>
    <div class="offline-danger">
      <button class="danger-btn small-btn" id="offline-clear-local">🧹 清除這台裝置的離線資料</button>
      <div class="offline-note">在公用電腦或借來的裝置上用完請按這個。尚未同步的變更會一併消失。</div>
    </div>
  `);
  updateSyncBadge();
  document.getElementById("offline-close").onclick = closeModal;
  document.getElementById("offline-sync-now").onclick = () => { syncNow(); };
  document.getElementById("offline-toggle").onclick = async () => {
    await setManualOffline(!sync.manualOffline);
    renderOfflineModal();
  };
  const clearFailed = document.getElementById("offline-clear-failed");
  if (clearFailed) clearFailed.onclick = () => { sync.failedCount = 0; updateSyncBadge(); renderOfflineModal(); };
  const dlBtn = document.getElementById("offline-download");
  if (dlBtn) {
    dlBtn.onclick = async () => {
      if (isOffline()) { toast("目前離線，需要網路才能下載"); return; }
      const info = document.getElementById("offline-dl-info");
      dlBtn.disabled = true;
      try {
        const stats = await withTimeout(downloadTripForOffline((st) => {
          const el = document.getElementById("offline-dl-info");
          if (el) el.textContent = `下載中…${st.days} 天、${st.spots} 個景點、${st.wishes} 則留言`;
        }), 60000);
        toast("✅ 已下載，這個行程可以離線查看了");
        const el = document.getElementById("offline-dl-info");
        if (el) el.textContent = fmtDownloadInfo({ at: Date.now(), ...stats });
      } catch (err) {
        console.error("[offline] 下載失敗", err);
        if (info) info.textContent = "下載失敗或逾時，請確認網路後再試一次。";
      }
      dlBtn.disabled = false;
    };
  }
  document.getElementById("offline-clear-local").onclick = () => {
    openConfirm(
      sync.hasPending
        ? "這台裝置還有「尚未同步」的變更，清除後會永久消失。確定要清除離線資料嗎？"
        : "會清除這台裝置上的離線行程資料（雲端資料不受影響），並重新載入網頁。確定嗎？",
      clearLocalOfflineData,
    );
  };
}
document.getElementById("sync-status-btn").addEventListener("click", renderOfflineModal);

// v21p18：「我的帳號」—— 顯示登入的 Google 帳號、登出；舊版匿名身份可在這裡綁定 Google。
function googleErrorMessage(err) {
  const code = err?.code || "";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return null; // 使用者自己關掉，不用提示
  if (code === "auth/popup-blocked") return "瀏覽器擋住了登入視窗，請允許此網站的彈出視窗後再試一次";
  if (code === "auth/unauthorized-domain") return "此網域尚未加入 Firebase 的「已授權網域」，請到 Firebase Authentication 設定新增";
  if (code === "auth/operation-not-allowed") return "Firebase 尚未啟用 Google 登入，請到 Authentication > Sign-in method 開啟";
  if (code === "auth/network-request-failed") return "網路連線失敗，請確認網路後再試";
  return "登入失敗：" + (err?.message || code || "未知錯誤");
}

// 偵測 App 內建瀏覽器（Google 會擋掉這類環境的登入）。回傳 App 名稱，不是的話回傳 null。
function detectInAppBrowser() {
  const ua = navigator.userAgent || "";
  if (/Line\//i.test(ua)) return "LINE";
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return "Facebook";
  if (/Instagram/i.test(ua)) return "Instagram";
  if (/MicroMessenger/i.test(ua)) return "微信";
  if (/KAKAOTALK/i.test(ua)) return "KakaoTalk";
  if (/Snapchat|Twitter|TikTok|musical_ly/i.test(ua)) return "此 App";
  if (/; wv\)/.test(ua)) return "此 App"; // Android WebView
  return null;
}

// 複製「乾淨」的目前網址（拿掉 openExternalBrowser，貼到瀏覽器用）
function cleanCurrentUrl() {
  const u = new URL(location.href);
  u.searchParams.delete("openExternalBrowser");
  return u.toString();
}

async function copyCurrentUrl() {
  const url = cleanCurrentUrl();
  try {
    await navigator.clipboard.writeText(url);
    toast("連結已複製，請貼到 Safari 或 Chrome 開啟");
  } catch (err) {
    console.error(err);
    prompt("請長按複製這個連結，再貼到 Safari 或 Chrome：", url);
  }
}

async function runGoogleSignIn(btn, force) {
  if (!force && detectInAppBrowser()) {
    toast("目前在 App 內建瀏覽器，Google 不允許在這裡登入。請改用 Safari 或 Chrome 開啟");
    return;
  }
  if (btn) btn.disabled = true;
  try {
    const res = await googleSignIn();
    if (res.redirecting) return; // iOS PWA redirect 登入中，頁面即將離開
    if (res.previousUid) {
      try { localStorage.setItem("tp_prev_anon_uid", res.previousUid); } catch { /* ignore */ }
    }
    location.reload(); // 保留網址 #，邀請連結不會掉
  } catch (err) {
    console.error(err);
    const msg = googleErrorMessage(err);
    if (msg) toast(msg);
    if (btn) btn.disabled = false;
  }
}

document.getElementById("show-uid-btn").addEventListener("click", () => {
  closeMenu();
  const user = auth.currentUser;
  if (!user) return toast("目前尚未登入");
  const uid = user.uid;
  let prevUid = null;
  try { prevUid = localStorage.getItem("tp_prev_anon_uid"); } catch { /* ignore */ }
  const anon = user.isAnonymous;
  const who = anon
    ? `<p style="font-size:13px;margin-top:0;">目前是<b>舊版匿名身份</b>（只存在這個瀏覽器）。建議綁定 Google 帳號：原本的行程與權限都會保留，之後換手機、換瀏覽器登入同一個 Google 帳號就能看到。</p>`
    : `<p style="font-size:14px;margin-top:0;">${escapeHtml(user.displayName || "")}<br><span style="color:var(--text-muted);font-size:13px;">${escapeHtml(user.email || "")}</span></p>`;
  openModal("我的帳號", `
    ${who}
    ${prevUid && !anon ? `<p style="font-size:12px;color:var(--text-muted);">這個 Google 帳號先前已在其他裝置使用過，所以已切換成該帳號。若舊的匿名身份（UID：<code style="word-break:break-all;">${escapeHtml(prevUid)}</code>）原本有行程權限，請統籌人把這個 UID 加到你的成員資料裡。</p>` : ""}
    <details style="margin:8px 0;"><summary style="font-size:12px;color:var(--text-muted);cursor:pointer;">我的 UID（統籌人需要手動綁定時才用得到）</summary>
      <div class="form-row" style="margin-top:6px;"><input type="text" id="device-uid-input" readonly value="${escapeHtml(uid)}"></div>
      <button class="secondary-btn small-btn" id="uid-copy-btn">複製 UID</button>
    </details>
    <div class="form-actions">
      <button class="secondary-btn" id="uid-close-btn">關閉</button>
      ${anon ? `<button class="primary-btn" id="account-google-btn">綁定 Google 帳號</button>` : `<button class="danger-btn secondary-btn" id="account-signout-btn">登出</button>`}
    </div>
  `);
  document.getElementById("uid-close-btn").onclick = closeModal;
  document.getElementById("uid-copy-btn").onclick = async () => {
    try {
      await navigator.clipboard.writeText(uid);
      toast("UID 已複製");
    } catch (err) {
      console.error(err);
      toast("無法自動複製，請長按或手動選取 UID");
    }
  };
  const gbtn = document.getElementById("account-google-btn");
  if (gbtn) gbtn.onclick = () => runGoogleSignIn(gbtn);
  const sbtn = document.getElementById("account-signout-btn");
  if (sbtn) sbtn.onclick = async () => {
    const warn = sync.hasPending ? "這台裝置還有「尚未同步」的變更，登出後會永久消失。確定要登出嗎？" : "確定要登出嗎？";
    if (!confirm(warn)) return;
    try { await appSignOut(); } catch (err) { console.error(err); }
    clearLocalOfflineData(); // 清掉本機離線快取（避免下一位登入者看到上一位的資料），並重新載入
  };
});

// 未登入時顯示的畫面
function renderLoginGate() {
  document.body.classList.add("logged-out");
  try {
    const redirectErr = sessionStorage.getItem("tp_redirect_auth_error");
    if (redirectErr) {
      sessionStorage.removeItem("tp_redirect_auth_error");
      setTimeout(() => toast(googleErrorMessage({ code: redirectErr, message: redirectErr }) || "登入失敗，請再試一次"), 300);
    }
  } catch { /* ignore */ }
  const root = document.getElementById("app-root");
  const viaInvite = /^#\/s\//.test(location.hash);
  const inApp = detectInAppBrowser();
  const intro = viaInvite ? "你收到了行程邀請。請先用 Google 帳號登入，再繼續加入行程。" : "請用 Google 帳號登入。同一個帳號在不同裝置都能看到自己的行程。";
  const body = inApp ? `
      <p style="color:var(--text-muted);">${intro}</p>
      <div style="text-align:left;background:var(--surface-muted);border-radius:var(--radius-md);padding:12px 14px;font-size:14px;line-height:1.7;margin:14px 0;">
        <b>目前是在 ${escapeHtml(inApp)} 的內建瀏覽器裡。</b><br>
        Google 不允許在這裡登入，請先改用手機瀏覽器開啟：<br>
        1. 點畫面角落的「⋯」或分享圖示<br>
        2. 選「用 Safari 開啟」或「以預設瀏覽器開啟」
      </div>
      <button class="primary-btn" id="copy-url-btn">複製連結</button>
      <div><button class="secondary-btn small-btn" id="login-google-btn" style="margin-top:14px;">仍要在這裡嘗試登入</button></div>`
    : `
      <p style="color:var(--text-muted);">${intro}</p>
      <button class="primary-btn" id="login-google-btn" style="margin-top:12px;">使用 Google 登入</button>`;
  root.innerHTML = `
    <div class="card" style="text-align:center;padding:40px 20px;max-width:420px;margin:40px auto;">
      <h3 style="margin-top:0;">🏖️ 旅行行程規劃工具</h3>
      ${body}
    </div>
  `;
  const btn = document.getElementById("login-google-btn");
  btn.onclick = () => runGoogleSignIn(btn, !!inApp);
  const copyBtn = document.getElementById("copy-url-btn");
  if (copyBtn) copyBtn.onclick = copyCurrentUrl;
}

document.getElementById("join-trip-btn").addEventListener("click", openJoinModal);
function openJoinModal() {
  closeMenu();
  openModal("用邀請連結或代碼加入行程", `
    <div class="form-row">
      <label>貼上統籌人傳給你的邀請連結或代碼</label>
      <input type="text" id="join-input" placeholder="https://.../#/s/ABCDEF234567 或 ABCDEF234567">
    </div>
    <div class="form-actions">
      <button class="secondary-btn" id="join-cancel">取消</button>
      <button class="primary-btn" id="join-confirm">加入</button>
    </div>
  `);
  document.getElementById("join-cancel").onclick = closeModal;
  document.getElementById("join-confirm").onclick = async () => {
    const raw = document.getElementById("join-input").value.trim();
    if (!raw) return;
    closeModal();
    await handleJoinInput(raw);
  };
  const joinInput = document.getElementById("join-input");
  joinInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) document.getElementById("join-confirm").click();
  });
  joinInput.focus();
}

async function handleJoinInput(raw) {
  // 完整的舊版行程連結：.../#/trip/xxxxxx（也支援單純貼 Firestore 行程 ID 的舊用法）
  let m = raw.match(/trip\/([a-zA-Z0-9]+)/);
  if (m) {
    navigate(`#/trip/${m[1]}`);
    return;
  }
  // 新版短連結格式：.../#/s/CODE，或直接貼 12 碼代碼。
  // 6 碼舊版代碼不再視為可加入行程的有效輸入；舊資料請由管理者清理。
  const shortPath = raw.match(/\/s\/([a-zA-Z0-9]+)/);
  const code = (shortPath ? shortPath[1] : raw).toUpperCase();
  if (shortPath && code.length === 6) {
    toast("6 碼舊版代碼已停止使用，請索取新的 12 碼邀請連結");
    return;
  }
  if (/^[A-Z0-9]{12}$/.test(code)) {
    navigate(`#/s/${code}`);
    return;
  }
  if (/^[A-Z0-9]{6}$/.test(raw)) {
    toast("6 碼舊版代碼已停止使用，請索取新的 12 碼邀請代碼");
    return;
  }
  // 長度看起來不像短代碼，當作行程 ID 直接嘗試
  navigate(`#/trip/${raw}`);
}

// ------------------------------------------------------------
// 短代碼／短連結（shortlinks 集合）
// 用一組 12 碼英數字代碼取代原本又長又難輸入的行程 ID／同步資料，
// 存一份對照資料在 Firestore 的 shortlinks/{code}，任何人都能用代碼查（get），
// 但無法列出所有代碼、也無法竄改或刪除已存在的代碼（見 README 的安全規則）。
// ------------------------------------------------------------
const SHORT_CODE_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // 排除容易看錯的 0/O/1/I/L
function genShortCode(len = 12) {
  // 使用 Web Crypto 產生不可預測的隨機索引，避免 Math.random() 可預測。
  const values = new Uint32Array(len);
  crypto.getRandomValues(values);
  let s = "";
  for (let i = 0; i < len; i++) s += SHORT_CODE_CHARS[values[i] % SHORT_CODE_CHARS.length];
  return s;
}
async function createShortlink(data, attempts = 6) {
  if (isOffline()) return { code: null, error: "offline" };
  for (let i = 0; i < attempts; i++) {
    const code = genShortCode();
    try {
      await withTimeout(rawSetDoc(doc(db, "shortlinks", code), { ...data, createdBy: currentUid(), createdAt: serverTimestamp() }), STRICT_TIMEOUT_MS);
      return { code, error: null };
    } catch (err) {
      console.error("[shortlinks] 建立代碼失敗", err);
      if (err && err.code === "timeout") return { code: null, error: "offline" };
      // 權限被拒（Firestore 規則沒開放）不管重試幾次結果都一樣，直接回報，不要浪費時間重試
      if (err && err.code === "permission-denied") {
        return { code: null, error: "permission-denied" };
      }
      // 其他錯誤（例如剛好撞到別人已經用過的代碼，極少見）就重新抽一組再試
    }
  }
  return { code: null, error: "unknown" };
}
async function getShortlinkData(code) {
  try {
    const snap = await getDoc(doc(db, "shortlinks", String(code).trim().toUpperCase()));
    if (!snap.exists()) return null;
    return snap.data();
  } catch (err) {
    console.error("[shortlinks] 查詢代碼失敗", err);
    return null;
  }
}
function shortlinkErrorMessage(error) {
  if (error === "offline") {
    return "目前離線或網路不穩，無法產生連結。請恢復網路後再試（連結必須先存到雲端，別人才打得開）。";
  }
  if (error === "permission-denied") {
    return "連結產生失敗：Firestore 安全規則可能還沒加上 shortlinks 那段設定。請到 Firebase 主控台 → Firestore Database → 規則分頁，確認內容包含 shortlinks 集合的規則（見 README「Part 3：設定 Firestore 安全規則」），改好後記得按「發布」，再回來試一次。";
  }
  return "連結產生失敗，請確認網路連線後再試一次。（可以打開瀏覽器開發者工具的 Console 分頁，看看有沒有更詳細的錯誤訊息）";
}
function copyText(text, successMsg) {
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(() => toast(successMsg));
  } else {
    toast("請手動複製");
  }
}

// ------------------------------------------------------------
// v21p17：「跨裝置同步清單」已移除，改由 syncMyTripsFromServer() 依 UID 自動偵測。
// 舊的 #/import/CODE 連結只提示一下，然後回到首頁。
// ------------------------------------------------------------
function importSyncCode() {
  toast("跨裝置同步清單已不需要：行程會依你的身分自動出現在清單中");
  navigate("");
}

// ------------------------------------------------------------
// 歡迎頁（尚未選擇行程）
// ------------------------------------------------------------
function renderWelcome() {
  const root = document.getElementById("app-root");
  const trips = getMyTrips();
  root.innerHTML = `
    <section class="welcome-hero card">
      <div class="welcome-hero-copy">
        <span class="welcome-eyebrow">YOUR TRAVEL WORKSPACE</span>
        <h2>把每一趟旅行，規劃得更從容。</h2>
        <p>集中管理行程、景點、旅費與同行夥伴，讓大家在同一個地方一起完成旅行規劃。</p>
        <div class="welcome-actions">
          <button id="welcome-new-trip" class="primary-btn">＋ 建立新行程</button>
          <button id="welcome-join-trip" class="secondary-btn">🔗 加入行程</button>
        </div>
      </div>
      <div class="welcome-hero-art" aria-hidden="true">✈️</div>
    </section>
    ${trips.length ? `
      <div class="dashboard-section-head"><div><span class="welcome-eyebrow">MY TRIPS</span><h3>我的旅行</h3></div><span>目前已加入 ${trips.length} 趟行程</span></div>
      <div class="trip-dashboard-grid">
        ${trips.map((t, i) => `<button type="button" class="trip-dashboard-card" data-tripid="${escapeHtml(t.id)}"><span class="trip-card-index">TRIP ${String(i+1).padStart(2,"0")}</span><strong>${escapeHtml(t.name || "未命名行程")}</strong><span class="trip-card-open">開啟行程 <span aria-hidden="true">→</span></span></button>`).join("")}
      </div>
    ` : `<div class="empty-hint dashboard-empty">目前還沒有行程，建立第一趟旅行或使用邀請連結加入朋友的行程吧！</div>`}
  `;
  document.getElementById("welcome-new-trip").addEventListener("click", renderNewTripModal);
  document.getElementById("welcome-join-trip").addEventListener("click", openJoinModal);
  root.querySelectorAll("[data-tripid]").forEach((el) => {
    el.addEventListener("click", () => navigate(`#/trip/${el.dataset.tripid}`));
  });
}

function renderLoading() {
  document.getElementById("app-root").innerHTML = `<div id="loading-screen"><p>載入中...</p></div>`;
}

// ------------------------------------------------------------
// 建立新行程 Modal（含動態成員名單）
// ------------------------------------------------------------
function renderNewTripModal() {
  let members = [
    { localId: "m1", name: "", permission: "owner" },
    { localId: "m2", name: "", permission: "editor" },
  ];

  function rowHtml(m, idx) {
    return `
      <div class="block-editor-row" data-row="${m.localId}">
        <input type="text" placeholder="成員姓名 / 暱稱" value="${escapeHtml(m.name)}" data-field="name" data-row="${m.localId}" style="flex:1;min-width:120px;padding:8px;border:1px solid var(--border);border-radius:8px;">
        <select data-field="permission" data-row="${m.localId}" style="padding:8px;border:1px solid var(--border);border-radius:8px;">
          <option value="owner" ${m.permission === "owner" ? "selected" : ""}>統籌人（可編輯+管理成員）</option>
          <option value="editor" ${m.permission === "editor" ? "selected" : ""}>可編輯行程</option>
          <option value="viewer" ${m.permission === "viewer" ? "selected" : ""}>僅可瀏覽</option>
        </select>
        <button class="icon-btn remove-member-row" data-row="${m.localId}" ${members.length <= 1 ? "disabled" : ""}>✕</button>
      </div>`;
  }

  function renderRows() {
    const wrap = document.getElementById("new-trip-members");
    wrap.innerHTML = members.map(rowHtml).join("");
    wrap.querySelectorAll("input[data-field=name]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const m = members.find((x) => x.localId === inp.dataset.row);
        m.name = inp.value;
      });
    });
    wrap.querySelectorAll("select[data-field=permission]").forEach((sel) => {
      sel.addEventListener("change", () => {
        const m = members.find((x) => x.localId === sel.dataset.row);
        m.permission = sel.value;
      });
    });
    wrap.querySelectorAll(".remove-member-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        members = members.filter((x) => x.localId !== btn.dataset.row);
        renderRows();
      });
    });
  }

  openModal("建立新行程", `
    <div class="form-row">
      <label>行程名稱</label>
      <input type="text" id="new-trip-name" placeholder="例如：東京六日遊">
    </div>
    <div class="form-row">
      <label>同行成員與權限（之後隨時可以在「管理成員」調整）</label>
      <div id="new-trip-members"></div>
      <button class="secondary-btn small-btn" id="add-member-row-btn" style="margin-top:4px;">＋ 新增成員</button>
    </div>
    <div class="form-actions">
      <button class="secondary-btn" id="new-trip-cancel">取消</button>
      <button class="primary-btn" id="new-trip-confirm">建立行程</button>
    </div>
  `);
  renderRows();
  document.getElementById("add-member-row-btn").addEventListener("click", () => {
    members.push({ localId: "m" + (members.length + 1) + "_" + Date.now(), name: "", permission: "editor" });
    renderRows();
  });
  document.getElementById("new-trip-cancel").onclick = closeModal;
  document.getElementById("new-trip-confirm").onclick = async () => {
    const name = document.getElementById("new-trip-name").value.trim();
    const validMembers = members.filter((m) => m.name.trim());
    if (!name) return toast("請輸入行程名稱");
    if (!validMembers.length) return toast("至少要有一位成員");
    const finalMembers = validMembers.map((m) => ({ id: newLocalId(), name: m.name.trim(), permission: m.permission }));
    closeModal();
    renderLoading();
    const tripId = await createTrip(name, finalMembers);
    navigate(`#/trip/${tripId}`);
  };
}

function permLabel(p) {
  if (p === "owner") return "統籌人";
  if (p === "editor") return "可編輯";
  return "唯讀";
}


function attachRequestAccessHandler(btn) {
  if (!btn) return;
  const input = document.getElementById("request-name-input"); // 只有「尚未加入」畫面才有
  btn.onclick = async () => {
    // 尚未加入的訪客：一定要填名字／暱稱，統籌人才知道是誰。已是唯讀成員：直接帶自己的成員名稱。
    const name = input ? input.value.trim() : (myMember()?.name || "");
    if (input && !name) {
      toast("請先輸入你的名字或暱稱");
      input.focus();
      return;
    }
    try {
      btn.disabled = true;
      await createEditAccessRequest(name);
    } catch (err) {
      console.error(err);
      toast(failMsg("申請送出失敗，請確認 Firebase 規則已更新"));
    }
    btn.disabled = false;
  };
  if (input) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) btn.click(); // isComposing：避免中文輸入法選字時的 Enter 誤送出
    });
  }
}

// ------------------------------------------------------------
// 未綁定成員身份者看到的畫面（不顯示任何天數／景點／記帳內容）
// ------------------------------------------------------------
let accessGateSeq = 0;
function renderAccessGate() {
  const seq = ++accessGateSeq;
  const root = document.getElementById("app-root");
  const viaInvite = !!(state.openedViaInvite && state.inviteCode);
  root.innerHTML = `
    <div class="card" style="text-align:center;padding:36px 20px;">
      <h3 style="margin-top:0;">${viaInvite ? "👋" : "🔒"} 您尚未加入此行程</h3>
      <p style="color:var(--text-muted);">為保護成員名單與 UID，只有已加入的成員才能查看行程內容。</p>
      <div id="access-gate-body"></div>
    </div>
  `;

  const nameFormHtml = (note) => `
    ${note ? `<p style="margin:0 0 6px;">${note}</p>` : ""}
    <p style="margin:0 0 4px;color:var(--text-muted);font-size:13px;">你是透過邀請連結進來的。請輸入你的名字或暱稱，送出申請後，統籌人核准就能加入。</p>
    <div style="display:flex;gap:8px;max-width:420px;margin:12px auto 0;">
      <input type="text" id="request-name-input" maxlength="${ACCESS_REQUEST_NAME_MAX}" placeholder="你的名字或暱稱" autocomplete="nickname" style="flex:1;min-width:0;padding:10px;border:1px solid var(--border);border-radius:8px;">
      <button class="primary-btn" id="request-edit-access-btn">送出申請</button>
    </div>`;
  const noInviteHtml = (note) => `
    ${note ? `<p style="margin:0 0 6px;">${note}</p>` : ""}
    <p style="margin:0;color:var(--text-muted);font-size:13px;">加入行程需要統籌人給的邀請連結。收到連結後直接點開，或貼在這裡：</p>
    <button class="secondary-btn" id="gate-join-btn" style="margin-top:12px;">🔗 用邀請連結或代碼加入行程</button>`;

  const paint = (status, requestedName) => {
    if (seq !== accessGateSeq) return; // 已經換到別的畫面
    const body = document.getElementById("access-gate-body");
    if (!body) return;
    if (status === "pending") {
      body.innerHTML = `
        <p style="margin:0 0 6px;font-size:16px;">✅ 已送出申請${requestedName ? `（${escapeHtml(requestedName)}）` : ""}</p>
        <p style="margin:0;color:var(--text-muted);font-size:13px;">等統籌人核准後，這個頁面會自動更新，不需要再按任何按鈕。你也可以直接通知統籌人到「管理成員與權限」審核。</p>`;
      return;
    }
    const note = status === "rejected" ? "你先前的申請未獲核准。"
      : status === "approved" ? "你先前的申請已核准，但目前不在成員名單內。" : "";
    body.innerHTML = viaInvite ? nameFormHtml(note) : noInviteHtml(note);
    if (viaInvite) attachRequestAccessHandler(document.getElementById("request-edit-access-btn"));
    else document.getElementById("gate-join-btn").onclick = openJoinModal;
  };
  paint("form");

  // 監聽自己的申請文件：送出後立刻顯示「等待核准」，被核准時自動載入行程。
  // （Rules 允許本人讀取自己的申請文件，不需要讀取行程主文件。）
  clearUnsub("myRequest");
  const uid = currentUid();
  if (!uid || !state.tripId) return;
  let sawNotApproved = false; // 只有「看到尚未核准 → 變成核准」才自動重載，避免舊的已核准紀錄造成無限重載
  listenerRegistry.subscribe(
    "myRequest", doc(db, "trips", state.tripId, "accessRequests", uid),
    (snap) => {
      if (seq !== accessGateSeq) return;
      const d = snap.exists() ? snap.data() : null;
      const status = d?.status || null;
      if (status === "approved") {
        if (sawNotApproved) {
          clearUnsub("myRequest");
          toast("統籌人已核准，正在載入行程…");
          state.tripId = null; // 讓 route() 重新載入行程（此時已有讀取權限）
          route();
          return;
        }
        paint("approved");
        return;
      }
      sawNotApproved = true;
      paint(status, d?.requestedName);
    },
    (err) => console.warn("[accessGate] 無法監聽申請狀態", err),
  );
}

function renderTripDeleted() {
  const root = document.getElementById("app-root");
  root.innerHTML = `
    <div class="card" style="text-align:center;padding:36px 20px;">
      <h3 style="margin-top:0;">🗑️ 此行程已被刪除</h3>
      <p style="color:var(--text-muted);">這個行程已被系統管理員刪除，無法再檢視或編輯。如果你認為這是誤刪，請聯絡系統管理員協助還原。</p>
    </div>
  `;
}

function renderTripDisabled() {
  const root = document.getElementById("app-root");
  root.innerHTML = `
    <div class="card" style="text-align:center;padding:36px 20px;">
      <h3 style="margin-top:0;">🚫 此行程已被系統管理員停用</h3>
      <p style="color:var(--text-muted);">暫時無法檢視或編輯此行程的內容（包含統籌人）。如果你認為這是誤判，請聯絡系統管理員。</p>
    </div>
  `;
}

// ------------------------------------------------------------
// 行程主頁（頂端 行程/記帳 分頁 + 天數 tabs + 當日內容）
// ------------------------------------------------------------
function buildDayMapUrl(spots) {
  const points = (spots || []).map((spot) => {
    if (typeof spot.lat === "number" && typeof spot.lng === "number") return `${spot.lat},${spot.lng}`;
    return (spot.placeName || spot.title || "").trim();
  }).filter(Boolean);
  if (!points.length) return null;
  const params = new URLSearchParams({ api: "1", travelmode: "driving", origin: points[0], destination: points[points.length - 1] });
  if (points.length > 2) params.set("waypoints", points.slice(1, -1).join("|"));
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

function renderTripHome() {
  const root = document.getElementById("app-root");
  const day = state.days.find((d) => d.id === state.currentDayId);

  root.innerHTML = `
    <div class="tabs">
      <button class="tab-btn ${state.tripSection === "itinerary" ? "active" : ""}" id="tab-itinerary">📅 行程</button>
      <button class="tab-btn ${state.tripSection === "expenses" ? "active" : ""}" id="tab-expenses">💰 記帳與分帳</button>
    </div>
    ${!canEditItinerary() ? `<div class="readonly-banner" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;"><span>你目前是唯讀身份，可以瀏覽行程與記帳內容，並在許願池留言，但無法新增或編輯行程內容與記帳。</span><button class="secondary-btn small-btn" id="request-edit-access-btn">申請編輯權限</button></div>` : ""}
    <div id="day-selector-wrap"></div>
    <div id="day-content"></div>
  `;

  attachRequestAccessHandler(document.getElementById("request-edit-access-btn"));

  document.getElementById("tab-itinerary").onclick = () => navigate(`#/trip/${state.tripId}${state.currentDayId ? "/day/" + state.currentDayId : ""}`);
  document.getElementById("tab-expenses").onclick = () => navigate(`#/trip/${state.tripId}/expenses`);

  renderDaySelector(document.getElementById("day-selector-wrap"), day);

  const contentEl = document.getElementById("day-content");
  if (!day) {
    contentEl.innerHTML = `<div class="empty-hint">${canEditItinerary() ? "還沒有任何天數，點上方「＋ 新增天數」開始規劃吧！" : "行程統籌人還沒有新增任何天數。"}</div>`;
    return;
  }

  contentEl.innerHTML = `
    <div class="card" id="day-header-card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div>
          <div style="font-weight:700;font-size:16px;">${escapeHtml(day.title)}</div>
          ${day.date ? `<div style="color:var(--text-muted);font-size:13px;margin-top:2px;">${escapeHtml(day.date)}</div>` : ""}
        </div>
        ${canEditItinerary() ? `
          <div style="display:flex;gap:6px;">
            <button class="secondary-btn small-btn" id="edit-day-meta-btn">編輯</button>
            <button class="danger-btn small-btn" id="delete-day-btn">刪除本日</button>
          </div>` : ""}
      </div>
      <div id="day-blocks" style="margin-top:12px;"></div>
    </div>
    <div class="section-head">
      <div class="section-title">時段 / 景點</div>
      ${canEditItinerary() ? `<button class="secondary-btn small-btn" id="travel-settings-btn">🧭 交通時間：${day.showTravel ? "開" : "關"}</button>` : ""}
    </div>
    <div id="spot-list"></div>
    ${canEditItinerary() ? `<button class="primary-btn full-width" id="add-spot-btn">＋ 新增時段／景點</button>` : ""}
  `;

  const dayMapUrl = buildDayMapUrl(state.spots);
  if (dayMapUrl) {
    const mapAction = document.createElement("a");
    mapAction.className = "secondary-btn day-map-action";
    mapAction.href = dayMapUrl;
    mapAction.target = "_blank";
    mapAction.rel = "noopener noreferrer";
    mapAction.textContent = "🗺️ 在 Google 地圖查看今日路線";
    document.getElementById("day-content").insertBefore(mapAction, document.getElementById("spot-list"));
  }

  renderContentBlocks(document.getElementById("day-blocks"), day.blocks || [], {
    editable: canEditItinerary(),
    onChange: (blocks) => updateDayBlocks(day.id, blocks, day.blocksVersion || 0),
  });

  if (canEditItinerary()) {
    document.getElementById("edit-day-meta-btn").addEventListener("click", () => renderEditDayMetaModal(day));
    document.getElementById("delete-day-btn").addEventListener("click", () => {
      openConfirm(`確定要刪除「${escapeHtml(day.title)}」整天的行程嗎？裡面的景點及許願池留言也會一併刪除。`, async () => {
        if (!ensureCacheComplete("刪除整天行程")) return;
        await deleteDay(day.id);
        state.currentDayId = null;
        navigate(`#/trip/${state.tripId}`);
        toast("已刪除");
      });
    });
    document.getElementById("add-spot-btn").addEventListener("click", () => renderAddSpotModal(day.id));
    document.getElementById("travel-settings-btn").addEventListener("click", () => openTravelSettingsModal(day.id));
  }

  const spotListEl = document.getElementById("spot-list");
  const canEdit = canEditItinerary();
  const segs = day.showTravel ? buildSegments(day, state.spots) : [];
  if (!state.spots.length) {
    spotListEl.innerHTML = `<div class="empty-hint">這天還沒有安排景點</div>`;
  } else {
    spotListEl.innerHTML = state.spots.map((s, i) => `
      <div class="spot-item" data-spotid="${escapeHtml(s.id)}" data-drag-index="${i}" title="可拖曳排序景點">
        ${canEdit ? `
          <div class="reorder-col">
            <button class="reorder-btn" data-move="up" data-idx="${i}" ${i === 0 ? "disabled" : ""}>▲</button>
            <button class="reorder-btn" data-move="down" data-idx="${i}" ${i === state.spots.length - 1 ? "disabled" : ""}>▼</button>
          </div>
        ` : ""}
        <div class="spot-time">${escapeHtml(s.time || "")}</div>
        <div class="spot-title" data-nav="${escapeHtml(s.id)}">${escapeHtml(s.title)}</div>
        <div data-nav="${escapeHtml(s.id)}">›</div>
      </div>${segs[i] ? travelRowHtml(segs[i], canEdit) : ""}`).join("");
    spotListEl.querySelectorAll("[data-seg-mode]").forEach((btn) => {
      btn.addEventListener("click", () => openSegmentModeModal(day.id, Number(btn.dataset.segMode)));
    });
    spotListEl.querySelectorAll("[data-seg-flight]").forEach((btn) => {
      btn.addEventListener("click", () => openFlightModal(day.id, Number(btn.dataset.segFlight)));
    });
    spotListEl.querySelectorAll("[data-seg-retry]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sg = segs[Number(btn.dataset.segRetry)];
        if (sg) { travelFailed.delete(segId(sg)); renderTripHome(); }
      });
    });
    spotListEl.querySelectorAll("[data-nav]").forEach((el) => {
      el.addEventListener("click", () => {
        navigate(`#/trip/${state.tripId}/day/${day.id}/spot/${el.dataset.nav}`);
      });
    });
    spotListEl.querySelectorAll(".reorder-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.idx);
        moveSpot(day.id, idx, btn.dataset.move === "up" ? -1 : 1);
      });
    });
    if (canEdit) enableDragReorder(spotListEl, ".spot-item", (from, to) => reorderSpotsByDrag(day.id, from, to));
    if (day.showTravel) {
      if (travelNeedsBetaNote(segs)) {
        spotListEl.insertAdjacentHTML("beforeend", `<div class="travel-note">⚠️ 走路、騎單車、騎機車的路線屬於 Google 的測試版資料，可能缺少完整的人行道或自行車道，請以現場為準。</div>`);
      }
      ensureTravelTimes(day, segs);
    }
  }
}

// ------------------------------------------------------------
function renderManageMembersModal() {
  if (!isOwner()) {
    toast("只有統籌人可以管理成員與權限");
    return;
  }
  let members = state.trip.members.map((m) => ({ ...m, uids: memberUids(m) }));
  const baseMembers = members.map((m) => ({ ...m, uids: [...m.uids] })); // 開窗當下快照，供儲存時 Transaction 合併
  const expandedUidPanels = new Set(); // 記住目前展開了哪些成員的「裝置(UID)管理」面板，避免每次 renderRows() 都收合

  // 保持舊版單一 uid 欄位與新版 uids 陣列同步，避免移除 UID 後又被 memberUids() 補回來
  function syncMemberUid(m) {
    m.uid = m.uids[0] || null;
  }

  function uidPanelBodyHtml(m) {
    const uids = m.uids;
    return `
      <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">改用 Google 登入後，同一個人在各裝置的 UID 都一樣，通常不需要手動處理。只有當同一個人換了另一個 Google 帳號（或要保留舊的匿名身份）時，才需要把另一個 UID 加進來共用權限。核准「編輯權限申請」時也會自動加進來。</div>
      ${uids.length ? uids.map((uid) => {
        const isProtectedOwnerUid = uid === state.trip.ownerUid;
        return `
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
          <code style="flex:1;font-size:11px;word-break:break-all;">${escapeHtml(uid)}</code>
          ${isProtectedOwnerUid
            ? `<span class="status-tag" title="目前登入中的統籌人身份，無法在此移除">目前登入的統籌人</span>`
            : `<button class="icon-btn remove-uid-btn" data-row="${escapeHtml(m.id)}" data-uid="${escapeHtml(uid)}" title="移除這個 UID">✕</button>`}
        </div>`;
      }).join("") : `<div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">尚未綁定任何裝置（UID）。</div>`}
      <div style="display:flex;gap:6px;margin-top:6px;">
        <input type="text" placeholder="手動貼上要加入的 UID" data-add-uid-input="${escapeHtml(m.id)}" style="flex:1;padding:6px 8px;font-size:12px;border:1px solid var(--border);border-radius:6px;">
        <button class="secondary-btn small-btn add-uid-btn" data-row="${escapeHtml(m.id)}">＋ 新增</button>
      </div>`;
  }

  function openMemberNameEditor(member) {
    const existing = document.getElementById("member-name-editor-overlay");
    if (existing) existing.remove();
    const overlay = document.createElement("div");
    overlay.id = "member-name-editor-overlay";
    overlay.style.cssText = "position:fixed;inset:0;z-index:120;background:rgba(20,25,22,.42);display:flex;align-items:center;justify-content:center;padding:20px;";
    overlay.innerHTML = `
      <div role="dialog" aria-modal="true" aria-label="修改成員名稱" style="width:100%;max-width:360px;background:var(--card-bg);color:var(--text);border-radius:16px;padding:20px;box-shadow:0 12px 40px rgba(0,0,0,.22);">
        <div class="modal-title">修改成員名稱</div>
        <div class="form-row"><label for="member-name-editor-input">成員名稱</label><input id="member-name-editor-input" type="text" maxlength="40" value="${escapeHtml(member.name || "")}" autocomplete="off"></div>
        <div class="form-actions">
          <button class="secondary-btn" id="member-name-editor-cancel">取消</button>
          <button class="primary-btn" id="member-name-editor-save">儲存</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const input = overlay.querySelector("#member-name-editor-input");
    const closeEditor = () => overlay.remove();
    overlay.addEventListener("click", (event) => { if (event.target === overlay) closeEditor(); });
    overlay.querySelector("#member-name-editor-cancel").onclick = closeEditor;
    overlay.querySelector("#member-name-editor-save").onclick = () => {
      const name = input.value.trim();
      if (!name) return toast("請輸入成員名稱");
      member.name = name;
      closeEditor();
      renderRows();
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") overlay.querySelector("#member-name-editor-save").click();
      if (event.key === "Escape") closeEditor();
    });
    requestAnimationFrame(() => { input.focus(); input.select(); });
  }

  function rowHtml(m) {
    const uidCount = m.uids.length;
    return `
      <div class="block-editor-row" data-row="${escapeHtml(m.id)}">
        <div style="display:flex;align-items:center;gap:6px;flex:1;min-width:100px;">
          <span style="flex:1;min-width:0;overflow-wrap:anywhere;">${escapeHtml(m.name || "未命名成員")}</span>
          <button type="button" class="icon-btn edit-member-name-btn" data-row="${escapeHtml(m.id)}" title="修改成員名稱" aria-label="修改成員名稱" style="display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;min-width:34px;min-height:34px;font-size:18px;cursor:pointer;">✏️</button>
        </div>
        <select data-field="permission" data-row="${escapeHtml(m.id)}" style="padding:8px;border:1px solid var(--border);border-radius:8px;">
          <option value="owner" ${m.permission === "owner" ? "selected" : ""}>統籌人</option>
          <option value="editor" ${m.permission === "editor" ? "selected" : ""}>可編輯</option>
          <option value="viewer" ${m.permission === "viewer" ? "selected" : ""}>唯讀</option>
        </select>
        <button class="icon-btn toggle-uid-btn" data-row="${escapeHtml(m.id)}" title="管理裝置（UID）">🔧${uidCount ? ` ${uidCount}` : ""}</button>
        <button class="icon-btn remove-member-row" data-row="${escapeHtml(m.id)}">✕</button>
      </div>
      <div class="member-uid-panel" data-uid-panel="${escapeHtml(m.id)}" style="display:none;">
        ${uidPanelBodyHtml(m)}
      </div>`;
  }
  function renderRows() {
    const wrap = document.getElementById("manage-members-wrap");
    wrap.innerHTML = members.map(rowHtml).join("");
    members.forEach((m) => {
      if (!expandedUidPanels.has(m.id)) return;
      const panel = wrap.querySelector(`[data-uid-panel="${escapeHtml(m.id)}"]`);
      if (panel) panel.style.display = "block";
    });

    wrap.querySelectorAll(".edit-member-name-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const member = members.find((x) => x.id === btn.dataset.row);
        if (member) openMemberNameEditor(member);
      });
    });
    wrap.querySelectorAll("select[data-field=permission]").forEach((sel) => {
      sel.addEventListener("change", () => {
        members.find((x) => x.id === sel.dataset.row).permission = sel.value;
      });
    });
    wrap.querySelectorAll(".remove-member-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (members.length <= 1) return toast("至少要保留一位成員");
        members = members.filter((x) => x.id !== btn.dataset.row);
        renderRows();
      });
    });
    wrap.querySelectorAll(".toggle-uid-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.row;
        if (expandedUidPanels.has(id)) expandedUidPanels.delete(id);
        else expandedUidPanels.add(id);
        renderRows();
      });
    });
    wrap.querySelectorAll(".remove-uid-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = members.find((x) => x.id === btn.dataset.row);
        if (!m) return;
        m.uids = m.uids.filter((u) => u !== btn.dataset.uid);
        syncMemberUid(m);
        expandedUidPanels.add(m.id);
        renderRows();
      });
    });
    wrap.querySelectorAll(".add-uid-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = members.find((x) => x.id === btn.dataset.row);
        const input = wrap.querySelector(`[data-add-uid-input="${btn.dataset.row}"]`);
        const value = (input.value || "").trim();
        if (!m || !value) return;
        const ownedByOther = members.find((x) => x.id !== m.id && x.uids.includes(value));
        if (ownedByOther) {
          toast(`這個 UID 已經綁定在「${escapeHtml(ownedByOther.name || "另一位成員")}」，請先從那邊移除`);
          return;
        }
        if (!m.uids.includes(value)) m.uids.push(value);
        syncMemberUid(m);
        expandedUidPanels.add(m.id);
        renderRows();
        toast("已加入，記得按下方「儲存」才會生效");
      });
    });
  }

  async function renderInviteLinksList() {
    const listWrap = document.getElementById("invite-links-list");
    if (!listWrap) return;
    listWrap.innerHTML = `<p style="color:var(--text-muted);font-size:13px;">載入中...</p>`;
    const links = await loadInviteLinks();
    if (links === null) {
      listWrap.innerHTML = `<p style="color:var(--danger);font-size:13px;">邀請連結清單載入失敗，請確認 Firestore Rules 是否已加入 inviteLinks 的規則。</p>`;
      return;
    }
    if (!links.length) {
      listWrap.innerHTML = `<p style="color:var(--text-muted);font-size:13px;">目前沒有任何邀請連結。</p>`;
      return;
    }
    listWrap.innerHTML = links.map((link) => {
      const status = inviteLinkStatus(link);
      const inviteUrl = inviteUrlOf(link.id);
      const usedCount = link.usedCount || 0;
      const usageText = link.maxUses ? `已核准 ${usedCount} ／ ${link.maxUses} 次` : `已核准 ${usedCount} 次（無限制）`;
      return `
        <div class="invite-link-card" data-invite-code="${escapeHtml(link.id)}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:13px;">${escapeHtml(link.label || "（未命名連結）")}</strong>
            <span class="status-tag status-${status}">${inviteLinkStatusLabel(status)}</span>
          </div>
          <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${escapeHtml(usageText)}</div>
          <div style="margin-top:7px;padding:7px 9px;background:var(--surface-muted,#F6F8F6);border-radius:6px;">
            <div style="font-size:10px;color:var(--text-muted);">12 碼代碼</div>
            <code style="font-size:16px;letter-spacing:2px;font-weight:700;word-break:break-all;">${escapeHtml(link.id)}</code>
          </div>
          <div style="margin-top:6px;font-size:11px;word-break:break-all;color:var(--text-muted);">${escapeHtml(inviteUrl)}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:8px;">
            <button class="secondary-btn small-btn copy-invite-btn" data-url="${escapeHtml(inviteUrl)}">📋 複製</button>
            <input type="datetime-local" class="invite-expiry-input" data-code="${escapeHtml(link.id)}" value="${toDatetimeLocalValue(link.expiresAt)}" style="padding:6px 8px;font-size:12px;border:1px solid var(--border);border-radius:6px;" ${status === "revoked" ? "disabled" : ""}>
            <button class="secondary-btn small-btn save-invite-expiry-btn" data-code="${escapeHtml(link.id)}" ${status === "revoked" ? "disabled" : ""}>更新到期時間</button>
            <input type="number" min="1" max="10000" class="invite-maxuses-input" data-code="${escapeHtml(link.id)}" value="${link.maxUses || ""}" placeholder="次數上限" style="width:110px;padding:6px 8px;font-size:12px;border:1px solid var(--border);border-radius:6px;" ${status === "revoked" ? "disabled" : ""}>
            <button class="secondary-btn small-btn save-invite-maxuses-btn" data-code="${escapeHtml(link.id)}" ${status === "revoked" ? "disabled" : ""}>更新次數上限</button>
            <button class="danger-btn small-btn delete-invite-btn" data-code="${escapeHtml(link.id)}">${status === "revoked" ? "刪除" : "撤銷並刪除"}</button>
          </div>
        </div>`;
    }).join("");

    listWrap.querySelectorAll(".copy-invite-btn").forEach((btn) => {
      btn.addEventListener("click", () => copyText(btn.dataset.url, "邀請連結已複製"));
    });
    listWrap.querySelectorAll(".save-invite-expiry-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const input = listWrap.querySelector(`.invite-expiry-input[data-code="${btn.dataset.code}"]`);
        const dateValue = parseDatetimeLocal(input.value);
        btn.disabled = true;
        try {
          await setInviteLinkExpiry(btn.dataset.code, dateValue);
          toast(dateValue ? "已更新到期時間" : "已設為永久有效");
          await renderInviteLinksList();
        } catch (err) {
          console.error(err);
          toast("更新失敗，請稍後再試");
          btn.disabled = false;
        }
      });
    });
    listWrap.querySelectorAll(".save-invite-maxuses-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const input = listWrap.querySelector(`.invite-maxuses-input[data-code="${btn.dataset.code}"]`);
        const raw = input.value.trim();
        const value = raw ? Math.max(1, Math.min(10000, parseInt(raw, 10) || 0)) : null;
        if (raw && !value) return toast("次數上限請輸入正整數");
        btn.disabled = true;
        try {
          await setInviteLinkMaxUses(btn.dataset.code, value);
          toast(value ? "已更新次數上限" : "已設為無限次");
          await renderInviteLinksList();
        } catch (err) {
          console.error(err);
          toast("更新失敗，請稍後再試");
          btn.disabled = false;
        }
      });
    });
    listWrap.querySelectorAll(".delete-invite-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const link = links.find((x) => x.id === btn.dataset.code);
        const status = link ? inviteLinkStatus(link) : "active";
        const msg = status === "active"
          ? "確定要撤銷並刪除這組邀請連結嗎？\n刪除後網址將立即失效，且無法恢復。"
          : "確定要永久刪除這組邀請連結嗎？\n刪除後無法恢復。";
        if (!confirm(msg)) return;
        btn.disabled = true;
        try {
          await deleteInviteLink(btn.dataset.code);
          toast("已刪除邀請連結，網址已失效");
          await renderInviteLinksList();
        } catch (err) {
          console.error(err);
          toast("刪除失敗，請稍後再試");
          btn.disabled = false;
        }
      });
    });
  }

  async function renderInviteLinksSection() {
    const wrap = document.getElementById("invite-links-wrap");
    wrap.innerHTML = `
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
        <input type="text" id="new-invite-label" placeholder="連結用途（選填，例如：家族群組）" style="flex:1;min-width:140px;padding:8px;border:1px solid var(--border);border-radius:8px;font-size:13px;">
        <input type="datetime-local" id="new-invite-expiry" style="padding:8px;border:1px solid var(--border);border-radius:8px;font-size:13px;">
        <input type="number" min="1" max="10000" id="new-invite-maxuses" placeholder="次數上限（留空=無限）" style="width:150px;padding:8px;border:1px solid var(--border);border-radius:8px;font-size:13px;">
        <button class="primary-btn small-btn" id="create-invite-btn">＋ 建立邀請連結</button>
      </div>
      <p style="font-size:11px;color:var(--text-muted);margin:0 0 10px;">到期時間與次數上限都留空表示無限制；建立後仍可隨時回來調整，也可以同時建立多組（例如分別給不同群組）。</p>
      <div id="invite-links-list"><p style="color:var(--text-muted);font-size:13px;">載入中...</p></div>
    `;
    document.getElementById("create-invite-btn").addEventListener("click", async () => {
      const btn = document.getElementById("create-invite-btn");
      const label = document.getElementById("new-invite-label").value;
      const expiresAt = parseDatetimeLocal(document.getElementById("new-invite-expiry").value);
      const maxUsesRaw = document.getElementById("new-invite-maxuses").value.trim();
      const maxUses = maxUsesRaw ? Math.max(1, Math.min(10000, parseInt(maxUsesRaw, 10) || 0)) : null;
      if (maxUsesRaw && !maxUses) return toast("次數上限請輸入正整數");
      btn.disabled = true;
      btn.textContent = "建立中...";
      try {
        const result = await createTripInviteLink({ label, expiresAt, maxUses });
        if (!result.code) {
          toast(shortlinkErrorMessage(result.error));
        } else {
          toast("已建立邀請連結");
          document.getElementById("new-invite-label").value = "";
          document.getElementById("new-invite-expiry").value = "";
          document.getElementById("new-invite-maxuses").value = "";
          await renderInviteLinksList();
        }
      } catch (err) {
        console.error(err);
        toast("建立邀請連結失敗");
      } finally {
        btn.disabled = false;
        btn.textContent = "＋ 建立邀請連結";
      }
    });
    await renderInviteLinksList();
  }

  openModal("管理成員與權限", `
    <div id="manage-members-wrap"></div>
    <button class="secondary-btn small-btn" id="manage-add-member-btn" style="margin-top:4px;">＋ 新增成員</button>
    <div style="border-top:1px dashed var(--border);margin-top:16px;padding-top:12px;">
      <h4 style="margin:0 0 8px;">編輯權限申請</h4>
      <div id="access-requests-wrap"><p style="color:var(--text-muted);font-size:13px;">載入中...</p></div>
    </div>
    <div style="border-top:1px dashed var(--border);margin-top:16px;padding-top:12px;">
      <h4 style="margin:0 0 8px;">邀請連結管理</h4>
      <div id="invite-links-wrap"><p style="color:var(--text-muted);font-size:13px;">載入中...</p></div>
    </div>
    <p style="font-size:12px;color:var(--text-muted);margin-top:12px;">
      提醒：移除成員不會刪除他過去留下的許願池留言或消費紀錄，但他將無法再用原本的身份登入。
    </p>
    <div class="form-actions">
      <button class="secondary-btn" id="manage-cancel">取消</button>
      <button class="primary-btn" id="manage-save">儲存</button>
    </div>
  `);
  renderRows();
  renderInviteLinksSection();

  // v21p10：核准／拒絕／清除申請後，只重新整理「編輯權限申請」這一區，不再關閉整個視窗。
  // 核准會在伺服器上新增成員或綁定 UID，所以上方的成員清單（本機暫存的 members）要一併對齊最新資料，
  // 否則之後按「儲存」會用舊清單覆蓋掉剛核准的人。使用者尚未儲存的編輯（改名、改權限、刪除）不會被動到。
  const knownServerIds = new Set(members.map((m) => m.id));
  async function syncMembersFromServer() {
    try {
      const snap = await getDoc(doc(db, "trips", state.tripId));
      if (!snap.exists()) return;
      const serverMembers = (snap.data().members || []).map((m) => ({ ...m, uids: memberUids(m) }));
      serverMembers.forEach((sm) => {
        const local = members.find((m) => m.id === sm.id);
        if (local) {
          const missing = sm.uids.filter((u) => !local.uids.includes(u));
          if (missing.length) {
            local.uids = [...local.uids, ...missing];
            local.permission = sm.permission;
            syncMemberUid(local);
          }
        } else if (!knownServerIds.has(sm.id)) {
          members.push({ ...sm });
        }
        knownServerIds.add(sm.id);
      });
      renderRows();
    } catch (err) {
      console.error("[members] 核准後同步成員清單失敗", err);
    }
  }
  async function loadRequestsSection() {
    const wrap = document.getElementById("access-requests-wrap");
    if (!wrap) return; // 視窗已被關閉
    try {
      const [pendingRequests, closedCount] = await Promise.all([
        loadAccessRequests(), countClosedAccessRequests(),
      ]);
      const tsOf = (r) => (r.createdAt && r.createdAt.seconds) || 0;
      const requests = pendingRequests.sort((x, y) => tsOf(y) - tsOf(x));
      // v21p5：待審清單最多顯示最新 20 筆，避免被灌爆時畫面卡死；並提供清理按鈕。
      const SHOW_MAX = 20;
      const shownRequests = requests.slice(0, SHOW_MAX);
      const cleanupBarHtml = (requests.length || closedCount) ? `
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
          ${closedCount ? `<button class="secondary-btn small-btn" data-purge-closed>🧹 清除已結案申請（${closedCount}）</button>` : ""}
          ${requests.length > 1 ? `<button class="secondary-btn small-btn" data-purge-pending style="color:var(--danger);">🗑️ 清除全部待審申請（${requests.length}）</button>` : ""}
        </div>
        ${requests.length > SHOW_MAX ? `<p style="font-size:12px;color:var(--danger);margin:0 0 8px;">⚠️ 待審申請共 ${requests.length} 筆，只顯示最新 ${SHOW_MAX} 筆。若不是預期中的人數，可能有人濫用邀請連結，建議撤銷該連結並清除待審申請。</p>` : ""}` : "";
      const bindCleanup = () => {
        const run = async (ids, label) => {
          try {
            await deleteAccessRequests(ids);
            toast(`已清除 ${ids.length} 筆${label}`);
            await loadRequestsSection();
          } catch (err) {
            console.error(err);
            toast("清除失敗，請確認 Firestore Rules 已更新到 v21p5");
          }
        };
        const closedBtn = wrap.querySelector("[data-purge-closed]");
        const pendingBtn = wrap.querySelector("[data-purge-pending]");
        if (closedBtn) closedBtn.onclick = async () => {
          if (!confirm(`確定清除 ${closedCount} 筆已結案（已核准／已拒絕）的申請紀錄嗎？不會影響已加入的成員。`)) return;
          try { run(await loadClosedAccessRequestIds(), "已結案申請"); }
          catch (err) { console.error(err); toast("清除失敗，請確認 Firestore Rules"); }
        };
        if (pendingBtn) pendingBtn.onclick = () => { if (confirm(`確定清除全部 ${requests.length} 筆待審申請嗎？被清除的人需要重新申請。`)) run(requests.map((r) => r.id), "待審申請"); };
      };
      if (!requests.length) {
        wrap.innerHTML = cleanupBarHtml + `<p style="color:var(--text-muted);font-size:13px;">目前沒有待審核申請。</p>`;
        bindCleanup();
        return;
      }
      const links = (await loadInviteLinks()) || [];
      const linkByCode = Object.fromEntries(links.map((l) => [l.id, l]));
      const candidates = members.filter((m) => m.permission !== "owner");
      wrap.innerHTML = cleanupBarHtml + shownRequests.map((r) => {
        const link = r.inviteCode ? linkByCode[r.inviteCode] : null;
        // 顯示用：讀 usedCount（已用 Transaction 原子維護），僅供參考；核准當下是否真的達到上限，
        // 一律以 approveAccessRequest() 在 Transaction 內重新讀到的最新資料為準。
        const approvedSoFar = link?.usedCount || 0;
        const atCap = link?.maxUses ? approvedSoFar >= link.maxUses : false;
        const reqName = String(r.requestedName || "").trim();
        // 申請人填的名字剛好等於某位現有成員時，預先選好那位成員（統籌人仍可改）。
        const nameMatch = reqName ? candidates.find((m) => String(m.name || "").trim().toLowerCase() === reqName.toLowerCase()) : null;
        const newLabel = reqName ? `「${escapeHtml(reqName)}」` : "新成員";
        return `
        <div class="card" style="padding:10px;margin-bottom:8px;">
          <div style="font-size:14px;font-weight:600;word-break:break-all;">${reqName ? `👤 ${escapeHtml(reqName)}` : "👤 （未填名稱）"}</div>
          <div style="font-size:12px;word-break:break-all;margin-top:2px;">UID：${escapeHtml(r.requestedUid)}</div>
          ${link ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">來源連結：${escapeHtml(link.label || "（未命名連結）")}${link.maxUses ? `　已核准 ${approvedSoFar} ／ ${link.maxUses} 次` : ""}</div>` : ""}
          ${atCap ? `<div style="font-size:11px;color:var(--danger);margin-top:2px;">⚠️ 這組連結已達你設定的次數上限，核准前會再次跟你確認。</div>` : ""}
          <div style="display:flex;gap:6px;align-items:center;margin-top:8px;">
            <select data-request-member="${escapeHtml(r.id)}" style="flex:1;padding:8px;border:1px solid var(--border);border-radius:8px;">
              <option value="">選擇要綁定的成員</option>
              <option value="${NEW_MEMBER_EDITOR}" ${!nameMatch && reqName ? "selected" : ""}>＋ 新增${newLabel}為成員（可編輯）</option>
              <option value="${NEW_MEMBER_VIEWER}">＋ 新增${newLabel}為成員（唯讀）</option>
              ${candidates.map((m) => `<option value="${escapeHtml(m.id)}" ${nameMatch && nameMatch.id === m.id ? "selected" : ""}>綁定到既有成員：${escapeHtml(m.name)}（${permLabel(m.permission)}）</option>`).join("")}
            </select>
            <button class="primary-btn small-btn" data-approve-request="${escapeHtml(r.id)}">核准</button>
            <button class="secondary-btn small-btn" data-reject-request="${escapeHtml(r.id)}">拒絕</button>
          </div>
        </div>`;
      }).join("");
      bindCleanup();
      wrap.querySelectorAll("[data-approve-request]").forEach((btn) => {
        btn.onclick = async () => {
          const req = requests.find((r) => r.id === btn.dataset.approveRequest);
          const select = wrap.querySelector(`[data-request-member="${req.id}"]`);
          if (!select.value) return toast("請先選擇要綁定的成員");
          try {
            btn.disabled = true;
            await approveAccessRequest(req.id, req.requestedUid, select.value);
            toast("已核准。對方的畫面會自動更新，若沒有請請對方重新整理");
            await syncMembersFromServer();
            await loadRequestsSection();
          } catch (err) {
            // 次數上限的判斷在 Transaction 內用最新資料重新核對，這裡才是唯一可信的「已達上限」時機；
            // 跳出確認後若統籌人仍要核准，會帶 overrideCap 重新呼叫一次。
            if (err && err.capReached) {
              const wantsOverride = confirm("這組邀請連結已達次數上限，仍要核准這筆申請嗎？（也可以先去下方調高次數上限）");
              if (wantsOverride) {
                try {
                  await approveAccessRequest(req.id, req.requestedUid, select.value, { overrideCap: true });
                  toast("已核准。對方的畫面會自動更新，若沒有請請對方重新整理");
                  await syncMembersFromServer();
                  await loadRequestsSection();
                  return;
                } catch (err2) {
                  console.error(err2);
                  toast(failMsg("核准失敗，請確認規則及成員資料"));
                }
              }
              btn.disabled = false;
              return;
            }
            console.error(err);
            toast(failMsg("核准失敗，請確認規則及成員資料"));
            btn.disabled = false;
          }
        };
      });
      wrap.querySelectorAll("[data-reject-request]").forEach((btn) => {
        btn.onclick = async () => {
          try {
            await rejectAccessRequest(btn.dataset.rejectRequest);
            toast("已拒絕申請");
            await loadRequestsSection();
          } catch (err) {
            console.error(err);
            toast("拒絕申請失敗");
          }
        };
      });
    } catch (err) {
      console.error(err);
      wrap.innerHTML = `<p style="color:var(--danger);font-size:13px;">申請資料載入失敗，請確認 Firestore Rules。</p>`;
    }
  }
  loadRequestsSection();
  document.getElementById("manage-add-member-btn").addEventListener("click", () => {
    members.push({ id: newLocalId(), name: "", permission: "editor", uid: null, uids: [] });
    renderRows();
  });
  document.getElementById("manage-cancel").onclick = closeModal;
  document.getElementById("manage-save").onclick = async () => {
    const cleaned = members.filter((m) => m.name.trim()).map((m) => ({ ...m, name: m.name.trim() }));
    if (!cleaned.length) return toast("至少要有一位成員");
    if (!cleaned.some((m) => m.permission === "owner")) {
      return toast("至少要有一位統籌人（owner）");
    }
    try {
      await updateTripMembers(cleaned, baseMembers);
      closeModal();
      toast("已更新成員設定");
    } catch (err) {
      console.error(err);
      toast(err.message || "成員設定儲存失敗，請確認統籌人資料");
    }
  };
}

// ------------------------------------------------------------
// 啟動
// ------------------------------------------------------------
authReady.then((user) => {
  if (!user) { renderLoginGate(); return; } // v21p18：未登入 → 顯示 Google 登入畫面
  if (user.isAnonymous) setTimeout(() => toast("建議到「☰ › 我的帳號」綁定 Google 帳號，換裝置也能看到行程"), 1500);
  if (sync.manualOffline) disableNetwork(db).catch(() => {}); // 上次開著離線模式，這次也維持
  updateSyncBadge();
  checkPending(); // 發現上次遺留、還沒上傳的變更
  route();
  syncMyTripsFromServer(true); // v21p17：依 UID 自動偵測我的行程
});
