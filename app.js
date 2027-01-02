// ============================================================
// 旅行行程規劃工具 - app.js
// 純前端 + Firebase Firestore（即時同步資料庫）
// ============================================================

import { db, auth, authReady, offlineCacheMode, googleSignIn, reauthenticateGoogle, appSignOut } from "./firebase-config.js?v=22p22";
import { escapeHtml, safeHttpUrl, safeMediaUrl, safeDecodeURIComponent } from "./html-utils.js?v=22p22";
import { planMemberAccess } from "./member-access.js?v=22p22";
import { buildIcs } from "./ics-export.js?v=22p22";
import { fetchExchangeRate } from "./currency.js?v=22p22";
import { createExpenseStore } from "./expense-store.js?v=22p22";
import { createItineraryStore } from "./itinerary-store.js?v=22p22";
import { createWishStore } from "./wish-store.js?v=22p22";
import { createListenerRegistry } from "./firestore-listeners.js?v=22p22";
import { placeToFields, spotToPlace } from "./place-utils.js?v=22p22";
import {
  THEME_PRESETS, STYLE_PRESETS, PALETTE_FIELDS, DEFAULT_CUSTOM_PALETTE, SIZE_PRESETS, LS_CUSTOM_PALETTE,
  loadAppearance, saveAppearance, loadCustomPalette, saveCustomPalette,
  applyAppearance, applyTripBackground,
} from "./appearance.js?v=22p22";
import { createSyncOffline } from "./sync-offline.js?v=22p22";
import { createTravelUi } from "./travel-ui.js?v=22p22";
import { createSpotUi } from "./spot-ui.js?v=22p22";
import { createExpensesUi } from "./expenses-ui.js?v=22p22";
import { endpointFor } from "./travel.js?v=22p22";
import { createSettingsUi } from "./settings-ui.js?v=22p22";
import { createShareUi, inviteDefaults } from "./share-ui.js?v=22p22";
import { isPublicToken, renderPublicTripHtml } from "./public-share.js?v=22p22";
import { createAuthUi } from "./auth-ui.js?v=22p22";
import { createTripHomeUi } from "./trip-home-ui.js?v=22p22";
import { createMembersUi } from "./members-ui.js?v=22p22";
import { normalizeEmail, memberEmailsOf, findMemberByEmail } from "./member-name.js?v=22p22";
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

const ACCESS_REQUEST_NAME_MAX = 20;
const NEW_MEMBER_EDITOR = "__new_editor__";
const NEW_MEMBER_VIEWER = "__new_viewer__";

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
  memberBindings: [], // Gmail 認領綁定 [{uid, memberId, email}]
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
  placeBias, renderAddDayModal, renderTripHome: (...a) => renderTripHome(...a), selectDay, moveDay, updateDayMeta, updateSpotMeta,
});
const {
  renderExpensesPage, renderBackgroundSettingsModal, renderCurrencySettingsModal,
} = createExpensesUi({
  state, toast, openModal, closeModal, openConfirm, navigate, myMember, canViewContent,
  canManageExpense, fmtMoney, fmtCurrencyAmt, todayStr, tripCurrencies, tripFxRates,
  refreshFxRate, saveTripFxRate, addExpense, updateExpense, deleteExpense,
  updateTripBackground, updateTripCurrencies, updateTripBudget, canEditItinerary,
});
const { closeMenu, renderTripMenu } = createSettingsUi({
  DEFAULT_CUSTOM_PALETTE, LS_CUSTOM_PALETTE, PALETTE_FIELDS, SIZE_PRESETS, STYLE_PRESETS, THEME_PRESETS, applyAppearance, canViewContent, clearLocalOfflineData, closeModal, downloadTripForOffline, escapeHtml, getMyTrips, getOfflineDownloads, hideMyTrip, isOffline, isOwner, loadAppearance, loadCustomPalette, navigate, openConfirm, openModal, removeMyTrip, renderBackgroundSettingsModal, renderCurrencySettingsModal, renderManageMembersModal: (...a) => renderManageMembersModal(...a), renderNewTripModal: (...a) => renderNewTripModal(...a), renderShareTripModal: (...a) => renderShareTripModal(...a), saveAppearance, saveCustomPalette, setManualOffline, state, sync, syncNow, toast, updateSyncBadge, withTimeout,
});
const { createTripInviteLink, deleteInviteLink, syncPublicShareSnapshot, inviteLinkStatus, inviteLinkStatusLabel, inviteUrlOf, isInviteLinkValid, loadInviteLinks, parseDatetimeLocal, renderShareTripModal, setInviteLinkExpiry, setInviteLinkMaxUses, toDatetimeLocalValue } = createShareUi({
  STRICT_TIMEOUT_MS, Timestamp, closeModal, collection, copyText: (...a) => copyText(...a), currentUid, db, doc, escapeHtml, genShortCode: (...a) => genShortCode(...a), getDoc, getDocs, isOffline, isOwner, offlineError, openModal, orderBy, query, rawWriteBatch, renderManageMembersModal: (...a) => renderManageMembersModal(...a), serverTimestamp, shortlinkErrorMessage: (...a) => shortlinkErrorMessage(...a), state, toast, withTimeout,
});
const { attachRequestAccessHandler, copyText, genShortCode, getShortlinkData, importSyncCode, permLabel, renderAccessGate, renderLoading, renderLoginGate, renderNewTripModal, renderTripDeleted, renderTripDisabled, renderWelcome, shortlinkErrorMessage } = createAuthUi({
  ACCESS_REQUEST_NAME_MAX, STRICT_TIMEOUT_MS, appSignOut, auth, clearLocalOfflineData, clearUnsub, closeMenu: (...a) => closeMenu(...a), closeModal, createEditAccessRequest, createTrip, currentUid, db, doc, escapeHtml, failMsg, getDoc, getMyTrips, googleSignIn, isOffline, listenerRegistry, myMember, navigate, newLocalId, openModal, rawSetDoc, route, serverTimestamp, state, sync, toast, withTimeout,
});
const { renderTripHome } = createTripHomeUi({
  attachRequestAccessHandler: (...a) => attachRequestAccessHandler(...a), buildSegments, canEditItinerary, deleteDay, enableDragReorder, ensureCacheComplete, ensureTravelTimes, escapeHtml, moveSpot, navigate, openConfirm, openFlightModal, openSegmentModeModal, openTravelSettingsModal, renderAddSpotModal, renderContentBlocks, renderDaySelector, renderEditDayMetaModal, reorderSpotsByDrag, segId, state, toast, travelFailed, travelNeedsBetaNote, travelRowHtml, updateDayBlocks,
});
const { renderManageMembersModal } = createMembersUi({
  NEW_MEMBER_EDITOR, NEW_MEMBER_VIEWER, approveAccessRequest, closeModal, copyText: (...a) => copyText(...a), countClosedAccessRequests, createTripInviteLink: (...a) => createTripInviteLink(...a), db, deleteAccessRequests, deleteInviteLink: (...a) => deleteInviteLink(...a), doc, escapeHtml, failMsg, getDoc, inviteLinkStatus: (...a) => inviteLinkStatus(...a), inviteLinkStatusLabel: (...a) => inviteLinkStatusLabel(...a), inviteUrlOf: (...a) => inviteUrlOf(...a), isOwner, loadAccessRequests, loadClosedAccessRequestIds, loadInviteLinks: (...a) => loadInviteLinks(...a), memberUids, newLocalId, openModal, parseDatetimeLocal: (...a) => parseDatetimeLocal(...a), permLabel: (...a) => permLabel(...a), rejectAccessRequest, setInviteLinkExpiry: (...a) => setInviteLinkExpiry(...a), setInviteLinkMaxUses: (...a) => setInviteLinkMaxUses(...a), shortlinkErrorMessage: (...a) => shortlinkErrorMessage(...a), state, toDatetimeLocalValue: (...a) => toDatetimeLocalValue(...a), toast, updateTripMembers, ensureRecentAuth, inviteDefaults,
});

function clearUnsub(key) { listenerRegistry.clear(key); }
function clearAllUnsub() { listenerRegistry.clearAll(); }

function myMember() {
  if (!state.trip || !currentUid()) return null;
  // 權限以 Firebase Authentication 的 UID 綁定，不再採用前端自行選擇的 memberId。
  const byUid = (state.trip.members || []).find((m) => memberUids(m).includes(currentUid()));
  if (byUid) return byUid;
  // Gmail 預先指派認領後、綁定尚未合併進 members 前，以登入 email 對照。
  return findMemberByEmail(state.trip.members, auth.currentUser?.email);
}

// Gmail 預先指派認領：統籌人已把登入 email 指派給某成員欄位時，
// 自動把目前 UID 寫入 access 並建立綁定紀錄，不需送申請／等審核。
// Rules 驗證 emailInvites/{email} 存在且權限一致，無法冒領。
async function claimEmailInvite(tripId) {
  const uid = currentUid();
  const email = normalizeEmail(auth.currentUser?.email);
  if (!uid || !email || isOffline()) return false;
  try {
    const inviteRef = doc(db, "trips", tripId, "emailInvites", email);
    const snap = await getDoc(inviteRef);
    if (!snap.exists()) return false;
    const invite = snap.data();
    if (!invite.memberId || !["editor", "viewer"].includes(invite.permission)) return false;
    const batch = rawWriteBatch(db);
    batch.update(doc(db, "trips", tripId), { [`access.${uid}`]: invite.permission });
    batch.set(doc(db, "trips", tripId, "memberBindings", uid), {
      memberId: invite.memberId, email, claimedAt: serverTimestamp(),
    });
    batch.update(inviteRef, { claimedBy: uid, claimedAt: serverTimestamp() });
    await batch.commit();
    toast("已依統籌人指派的 Gmail 自動加入行程");
    return true;
  } catch (err) {
    console.warn("[emailInvite] 自動認領失敗，改走申請流程", err);
    return false;
  }
}

// 載入 Gmail 認領綁定，把 UID 合併進對應成員（顯示名稱／建立者對照用）。
async function loadMemberBindings(tripId) {
  try {
    const snap = await getDocs(collection(db, "trips", tripId, "memberBindings"));
    state.memberBindings = snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
  } catch (err) {
    state.memberBindings = [];
  }
  mergeMemberBindings();
}
function mergeMemberBindings() {
  if (!state.trip || !state.memberBindings.length) return;
  state.trip.members = (state.trip.members || []).map((m) => {
    const bound = state.memberBindings.filter((b) => b.memberId === m.id).map((b) => b.uid);
    if (!bound.length) return m;
    const uids = [...new Set([...memberUids(m), ...bound])];
    return { ...m, uids, uid: uids[0] || null };
  });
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
  if (parts[0] === "public" && parts[1]) {
    result.publicToken = safeDecodeURIComponent(parts[1]);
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

  if (r.publicToken) {
    renderPublicTrip(r.publicToken);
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


// ------------------------------------------------------------
// 唯讀分享頁（#/public/TOKEN）：免登入，只讀 publicTrips/{token} 快照。
// ------------------------------------------------------------
let publicRenderSeq = 0;
async function renderPublicTrip(token) {
  const seq = ++publicRenderSeq;
  clearAllUnsub();
  state.tripId = null;
  state.trip = null;
  applyTripBackground(null);
  hideSpotPanel();
  const root = document.getElementById("app-root");
  const titleEl = document.getElementById("header-trip-name");
  if (titleEl) titleEl.textContent = "旅行行程（唯讀分享）";
  if (!isPublicToken(token)) {
    root.innerHTML = `<div class="card public-trip"><h2>連結無效</h2><p class="empty-hint">這組唯讀分享連結格式不正確，請確認是否完整複製。</p></div>`;
    return;
  }
  root.innerHTML = `<div id="loading-screen"><p>載入行程中...</p></div>`;
  try {
    const snap = await getDoc(doc(db, "publicTrips", token));
    if (seq !== publicRenderSeq) return;
    if (!snap.exists()) {
      root.innerHTML = `<div class="card public-trip"><h2>連結已失效</h2><p class="empty-hint">統籌人可能已關閉或重設唯讀分享，請向對方索取新的連結。</p></div>`;
      return;
    }
    const snapshot = snap.data();
    if (titleEl) titleEl.textContent = snapshot.title || "旅行行程";
    let selectedDay = 0;
    const draw = () => { root.innerHTML = renderPublicTripHtml(snapshot, escapeHtml, selectedDay); };
    draw();
    root.querySelectorAll(".public-day-chip").forEach((btn) => {
      btn.addEventListener("click", () => { selectedDay = Number(btn.dataset.day) || 0; draw(); bindChips(); });
    });
    function bindChips() {
      root.querySelectorAll(".public-day-chip").forEach((btn) => {
        btn.addEventListener("click", () => { selectedDay = Number(btn.dataset.day) || 0; draw(); bindChips(); });
      });
    }
  } catch (err) {
    console.error("[publicShare] 載入唯讀行程失敗", err);
    if (seq !== publicRenderSeq) return;
    root.innerHTML = `<div class="card public-trip"><h2>載入失敗</h2><p class="empty-hint">請確認網路連線後重新整理；若持續失敗，可能是 Firestore Rules 尚未更新（publicTrips 集合）。</p></div>`;
  }
}

// 統籌人端：行程內容變動後 debounce 同步公開快照（未開啟分享時 sync 內部直接略過）。
let publicSyncTimer = null;
function schedulePublicSync() {
  if (!isOwner()) return;
  clearTimeout(publicSyncTimer);
  publicSyncTimer = setTimeout(() => syncPublicShareSnapshot(), 3000);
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
    toast(status === "revoked" ? "這組邀請連結已被統籌人撤銷，請索取新的邀請連結" : status === "exhausted" ? "這組邀請連結已達使用次數上限，請索取新的邀請連結" : "這組邀請連結已過期，請索取新的邀請連結");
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
        // Gmail 已被統籌人預先指派時自動認領，成功就直接重新載入行程。
        if (await claimEmailInvite(tripId)) {
          // 必須 await：route() 等這次 loadTrip 結束後才渲染；
          // 若不 await，第二次載入完成時沒人觸發渲染，畫面會卡在「載入中」。
          if (loadSequence === tripLoadSequence && state.tripId === tripId) await loadTrip(tripId);
          return;
        }
        if (loadSequence !== tripLoadSequence || state.tripId !== tripId) return;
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
  loadMemberBindings(tripId);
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
    mergeMemberBindings();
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
// 高風險操作（移除成員／改權限／核准加入／刪除行程）要求 15 分鐘內重新驗證過 Google 登入。
// 前端先檢查 auth_time 並引導重新驗證；Firestore Rules 的 recentlyAuthenticated() 是最後防線
// （成員／權限／deleted 變更時要求 auth_time 在 15 分鐘內）。
const RECENT_AUTH_WINDOW_MS = 14 * 60 * 1000; // 比 Rules 的 15 分鐘略短，留緩衝
async function ensureRecentAuth(actionLabel) {
  const user = auth.currentUser;
  if (!user) { toast("請先登入"); return false; }
  try {
    const token = await user.getIdTokenResult();
    const authTimeMs = Date.parse(token.authTime || "");
    if (authTimeMs && Date.now() - authTimeMs < RECENT_AUTH_WINDOW_MS) return true;
  } catch { /* 讀不到就直接走重新驗證 */ }
  if (!confirm(`「${actionLabel}」屬於高風險操作，需要重新驗證 Google 登入身份。要現在驗證嗎？`)) return false;
  try {
    const r = await reauthenticateGoogle();
    if (r.redirecting) {
      toast("已前往 Google 重新驗證；回來後請重新執行一次操作");
      return false;
    }
    return true;
  } catch (err) {
    console.error("[auth] 重新驗證失敗", err);
    toast(err?.code === "auth/popup-closed-by-user" || err?.code === "auth/cancelled-popup-request"
      ? "已取消重新驗證，操作未執行"
      : "重新驗證失敗，操作未執行，請稍後再試");
    return false;
  }
}

async function updateTripMembers(members, baseMembers = []) {
  if (isOffline()) throw new Error("目前離線，管理成員與權限需要網路連線，請恢復網路後再儲存");
  const tripRef = doc(db, "trips", state.tripId);
  const baseById = new Map((baseMembers || []).map((m) => [m.id, m]));
  // 先取最新的認領綁定；讀取失敗就中止，避免用舊資料把撤銷的人加回去。
  const bindingSnap = await getDocs(collection(db, "trips", state.tripId, "memberBindings"));
  const bindings = bindingSnap.docs.map((d) => ({ uid: d.id, ...d.data() }));
  let dropUids = [];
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
      // 改名時把舊名記進 previousNames，讓 authorId/authorUid 對不到目前成員的
      // 舊許願池留言也能以舊名快照對照到這位成員、顯示新名。
      const previousNames = new Set([
        ...(Array.isArray(server?.previousNames) ? server.previousNames : []),
        ...(Array.isArray(local.previousNames) ? local.previousNames : []),
        ...(Array.isArray(base?.previousNames) ? base.previousNames : []),
      ].filter((n) => typeof n === "string" && n.trim()));
      if (base?.name && base.name.trim() && base.name.trim() !== local.name.trim()) {
        previousNames.add(base.name.trim());
      }
      previousNames.delete(local.name.trim());
      if (previousNames.size) local.previousNames = [...previousNames].slice(-10);
      else delete local.previousNames;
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
    const plan = planMemberAccess({ merged, baseMembers, bindings, ownerUid });
    dropUids = plan.dropUids;
    const access = {};
    plan.members.forEach((m) => {
      memberUids(m).forEach((uid) => { if (uid) access[uid] = m.permission; });
    });
    // 權限表、Gmail 指派、認領綁定同一個 transaction 寫入：全部成功或全部不動。
    tx.update(tripRef, { members: plan.members, access, ownerUid, authModelVersion: 2 });
    plan.setInvites.forEach(([email, invite]) => {
      tx.set(doc(db, "trips", state.tripId, "emailInvites", email), {
        email, memberId: invite.memberId, permission: invite.permission, createdAt: serverTimestamp(),
      });
    });
    plan.deleteEmails.forEach((email) => tx.delete(doc(db, "trips", state.tripId, "emailInvites", email)));
    plan.dropUids.forEach((uid) => tx.delete(doc(db, "trips", state.tripId, "memberBindings", uid)));
  });
  state.memberBindings = bindings.filter((b) => !dropUids.includes(b.uid));
}

async function createEditAccessRequest(requestedName) {
  const uid = currentUid();
  if (!uid || !state.tripId || canEditItinerary()) return false;
  if (isOffline()) { toast("目前離線，請恢復網路後再申請"); return false; }
  const name = String(requestedName || "").trim().slice(0, ACCESS_REQUEST_NAME_MAX);
  // 申請者 email：取自 Google 登入帳號，讓統籌人審核時能核對身份（不只看自填名字）。
  // Rules 會驗證 requestedEmail 必須等於登入 token 的 email，無法冒填別人的。
  const requestedEmail = String(auth.currentUser?.email || "").trim().slice(0, 254);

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
      ...(requestedEmail ? { requestedEmail } : {}),
    });
  } else {
    await setDoc(requestRef, {
      requestedUid: uid,
      status: "pending",
      createdAt: serverTimestamp(),
      inviteCode: state.openedViaInvite ? (state.inviteCode || null) : null,
      ...(name ? { requestedName: name } : {}),
      ...(requestedEmail ? { requestedEmail } : {}),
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

// options.overrideCap：統籌人在畫面上確認「已達次數上限仍要核准」後，帶 true 重新呼叫一次。
// 次數上限的判斷與遞增都在同一個 Transaction 內完成（見下方 shortlinkRef／mirrorRef），
// 避免兩筆申請「同時」被核准時各自依據舊的 usedCount 誤判成「還沒到上限」而一起超額通過。
async function approveAccessRequest(requestId, requestedUid, memberId, { overrideCap = false } = {}) {
  if (!state.tripId || !requestedUid || !memberId) {
    throw new Error("缺少核准申請所需資料");
  }
  if (isOffline()) throw new Error("目前離線，核准申請需要網路連線");
  // 核准 = 授予成員身份／權限，屬於高風險操作，先重新驗證（15 分鐘內驗證過則直接通過，
  // 連續核准多筆不會重複跳驗證）。取消驗證時丟出帶 cancelled 標記的錯誤，UI 不當成失敗。
  if (!(await ensureRecentAuth("核准加入申請"))) {
    const cancelled = new Error("已取消重新驗證，未核准申請");
    cancelled.cancelled = true;
    throw cancelled;
  }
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
      // 新成員預設唯讀：綁定到既有成員欄位時保留該欄位原本的權限（預設 viewer，
      // 統籌人若事先把欄位設成 editor 才會是 editor），不再自動升級。
      // 唯一例外：申請者本來就是唯讀成員、這次是「申請編輯權限」，核准即升級 editor。
      const alreadyMember = !!(trip.access && requestedUid in trip.access);
      if (alreadyMember && latestTarget.permission === "viewer") {
        latestTarget.permission = "editor";
      } else if (!["editor", "viewer"].includes(latestTarget.permission)) {
        latestTarget.permission = "viewer";
      }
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

async function exportIcs() {
  if (!state.trip || !canViewContent()) return toast("請先開啟一個行程");
  try {
    const list = async (...path) => (await getDocs(query(collection(db, "trips", state.tripId, ...path), orderBy("order")))).docs.map((d) => ({ id: d.id, ...d.data() }));
    const days = await list("days");
    for (const day of days) day.spots = await list("days", day.id, "spots");
    const { count, text } = buildIcs(days);
    if (!count) return toast("沒有可匯出的景點（天數需要先設定日期）");
    const url = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
    Object.assign(document.createElement("a"), { href: url, download: `${state.trip.name || "行程"}.ics` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    console.error(err);
    toast("匯出失敗，請稍後再試");
  }
}
document.getElementById("ics-btn")?.addEventListener("click", exportIcs);

async function updateTripBudget(budgetTWD) {
  await updateDoc(doc(db, "trips", state.tripId), { budgetTWD });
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
    schedulePublicSync();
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
function moveDay(idx, delta, days) {
  return itineraryStore.moveDay(state.tripId, days || state.days, idx, delta);
}

function subscribeSpots(dayId) {
  clearUnsub("spots");
  const tripId = state.tripId;
  const q = query(collection(db, "trips", tripId, "days", dayId, "spots"), orderBy("order", "asc"));
  listenerRegistry.subscribe("spots", q, (snap) => {
    if (state.tripId !== tripId || state.currentDayId !== dayId) return;
    state.spots = sortByOrder(snap.docs.map((d) => ({ id: d.id, ...d.data(SNAP_OPTS) })));
    schedulePublicSync();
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


// ------------------------------------------------------------
// 啟動
// ------------------------------------------------------------
authReady.then((user) => {
  if (!user && parseHash().publicToken) { route(); return; } // 唯讀分享免登入
  if (!user) { renderLoginGate(); return; } // v21p18：未登入 → 顯示 Google 登入畫面
  if (user.isAnonymous) setTimeout(() => toast("建議到「☰ › 我的帳號」綁定 Google 帳號，換裝置也能看到行程"), 1500);
  if (sync.manualOffline) disableNetwork(db).catch(() => {}); // 上次開著離線模式，這次也維持
  updateSyncBadge();
  checkPending(); // 發現上次遺留、還沒上傳的變更
  route();
  syncMyTripsFromServer(true); // v21p17：依 UID 自動偵測我的行程
});
