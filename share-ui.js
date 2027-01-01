// 邀請連結管理 UI（自 app.js 拆出，依賴注入）
// 安全預設：新邀請連結預設 7 天到期、最多核准 5 次；統籌人仍可在建立時或建立後
// 明確改成永久／無限次（傳 null），但「沒設定」不再等於永久有效。
import { buildPublicSnapshot, genPublicToken, publicShareUrl } from "./public-share.js?v=22p20";

export const INVITE_DEFAULT_DAYS = 7;
export const INVITE_DEFAULT_MAX_USES = 5;
export function inviteDefaults(now = new Date()) {
  return {
    expiresAt: new Date(now.getTime() + INVITE_DEFAULT_DAYS * 24 * 60 * 60 * 1000),
    maxUses: INVITE_DEFAULT_MAX_USES,
  };
}
export function createShareUi(deps) {
  const {
    STRICT_TIMEOUT_MS,
    Timestamp,
    closeModal,
    collection,
    copyText,
    currentUid,
    db,
    doc,
    escapeHtml,
    genShortCode,
    getDoc,
    getDocs,
    isOffline,
    isOwner,
    offlineError,
    openModal,
    orderBy,
    query,
    rawWriteBatch,
    renderManageMembersModal,
    serverTimestamp,
    shortlinkErrorMessage,
    state,
    toast,
    withTimeout,
  } = deps;

// ------------------------------------------------------------
// 邀請連結（可設定到期時間、次數上限，撤銷後可永久刪除，多組並存）
// 對照表存兩份：shortlinks/{code} 是給任何人用代碼查詢用的公開解析表（不可列出所有代碼）；
// trips/{tripId}/inviteLinks/{code} 是給統籌人在「管理成員與權限」列出/管理自己行程邀請連結用的鏡像資料。
// 兩份用同一組 code 當文件 ID，撤銷／改期限時會同時更新。
// ------------------------------------------------------------
async function createTripInviteLink({ label, expiresAt, maxUses } = {}) {
  // undefined = 套用安全預設（7 天／5 次）；null = 統籌人明確選擇永久／無限次。
  const defaults = inviteDefaults();
  if (expiresAt === undefined) expiresAt = defaults.expiresAt;
  if (maxUses === undefined) maxUses = defaults.maxUses;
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
      // 次數上限預設 5 次（見上方 inviteDefaults）；核准申請時在 Transaction 內核對已核准人數，
      // 不是靠訪客端自行遞增計數，所以不需要後端也能可靠地擋住超過次數的核准。
      // Rules 的 canRequestAccess 也會擋下已用完連結的新申請。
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

// 次數上限：統籌人可隨時調整；明確清空（null）代表無限次，跟到期時間走同一套「手動調整」邏輯。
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
  if (link.maxUses != null && (link.usedCount || 0) >= link.maxUses) return "exhausted";
  return "active";
}
function isInviteLinkValid(data) {
  return inviteLinkStatus(data) === "active";
}
function inviteLinkStatusLabel(status) {
  if (status === "revoked") return "已撤銷";
  if (status === "expired") return "已過期";
  if (status === "exhausted") return "已用完";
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


// ------------------------------------------------------------
// 唯讀分享連結（公開快照 publicTrips/{token}）
// 不用登入、不用申請核准即可看行程；快照只含標題／天數／景點／時間／備註，
// 不含記帳與成員個資。統籌人端開啟分享視窗或行程內容變動時同步快照。
// 鏡像 trips/{tripId}/publicShare/current 只存 token，供統籌人找回目前連結。
// ------------------------------------------------------------
async function loadPublicShare() {
  if (!state.tripId || typeof getDoc !== "function") return null;
  try {
    const snap = await getDoc(doc(db, "trips", state.tripId, "publicShare", "current"));
    return snap.exists() ? snap.data() : null;
  } catch (err) {
    console.error("[publicShare] 讀取唯讀分享狀態失敗", err);
    return null;
  }
}

async function fetchDaysWithSpots() {
  const daysSnap = await getDocs(query(collection(db, "trips", state.tripId, "days"), orderBy("order", "asc")));
  const days = [];
  for (const d of daysSnap.docs) {
    const spotsSnap = await getDocs(query(collection(db, "trips", state.tripId, "days", d.id, "spots"), orderBy("order", "asc")));
    days.push({ id: d.id, ...d.data(), spots: spotsSnap.docs.map((x) => ({ id: x.id, ...x.data() })) });
  }
  return days;
}

async function writePublicSnapshot(token) {
  const daysWithSpots = await fetchDaysWithSpots();
  const snapshot = buildPublicSnapshot({
    tripId: state.tripId, ownerUid: currentUid(), trip: state.trip, daysWithSpots,
  });
  const batch = rawWriteBatch(db);
  batch.set(doc(db, "publicTrips", token), { ...snapshot, updatedAt: serverTimestamp() });
  batch.set(doc(db, "trips", state.tripId, "publicShare", "current"), {
    token, enabled: true, updatedAt: serverTimestamp(),
  });
  await withTimeout(batch.commit(), STRICT_TIMEOUT_MS);
  return snapshot;
}

async function enablePublicShare() {
  if (isOffline()) return { token: null, error: "offline" };
  try {
    const token = genPublicToken();
    await writePublicSnapshot(token);
    return { token, error: null };
  } catch (err) {
    console.error("[publicShare] 建立唯讀分享失敗", err);
    return { token: null, error: err?.code || "unknown" };
  }
}

async function disablePublicShare() {
  const current = await loadPublicShare();
  const batch = rawWriteBatch(db);
  if (current?.token) batch.delete(doc(db, "publicTrips", current.token));
  batch.delete(doc(db, "trips", state.tripId, "publicShare", "current"));
  await withTimeout(batch.commit(), STRICT_TIMEOUT_MS);
}

async function resetPublicShare() {
  const current = await loadPublicShare();
  const result = await enablePublicShare();
  if (result.token && current?.token && current.token !== result.token) {
    const batch = rawWriteBatch(db);
    batch.delete(doc(db, "publicTrips", current.token));
    await withTimeout(batch.commit(), STRICT_TIMEOUT_MS).catch(() => {});
  }
  return result;
}

// 行程內容變動時由統籌人端同步快照（app.js debounce 呼叫）；未開啟分享時不做事。
let publicSyncInFlight = false;
async function syncPublicShareSnapshot() {
  if (publicSyncInFlight || isOffline() || !state.tripId || !isOwner()) return;
  publicSyncInFlight = true;
  try {
    const current = await loadPublicShare();
    if (current?.enabled && current.token) await writePublicSnapshot(current.token);
  } catch (err) {
    console.warn("[publicShare] 快照同步失敗（不影響行程本身）", err);
  } finally {
    publicSyncInFlight = false;
  }
}

function publicUrlOf(token) {
  return publicShareUrl(token, window.location.origin, window.location.pathname);
}

// 分享行程：邀請連結（申請核准加入）＋唯讀分享連結（免登入查看）
async function renderShareTripModal() {
  if (!isOwner()) {
    openModal("分享此行程", `
      <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">邀請連結由統籌人建立與管理。若想邀請其他人加入，請聯絡統籌人取得邀請連結。</p>
      <div class="form-actions"><button class="primary-btn" id="share-close-btn">關閉</button></div>
    `);
    document.getElementById("share-close-btn").onclick = closeModal;
    return;
  }

  openModal("分享此行程", `<p class="u-color-var-text-muted">正在讀取邀請連結...</p>`);
  const links = await loadInviteLinks();
  if (links === null) {
    openModal("分享此行程", `
      <p class="u-color-var-danger">邀請連結載入失敗，請確認 Firestore Rules 是否已更新（inviteLinks 集合）。</p>
      <div class="form-actions"><button class="secondary-btn" id="share-close-btn">關閉</button></div>
    `);
    document.getElementById("share-close-btn").onclick = closeModal;
    return;
  }
  const active = links.filter((l) => inviteLinkStatus(l) === "active");
  const publicShare = await loadPublicShare();
  if (publicShare?.enabled && publicShare.token) syncPublicShareSnapshot();

  openModal("分享此行程", `
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">把邀請連結傳給同行的人。對方打開後需先申請加入，經你核准並綁定成員身份後，才能看到行程內容。</p>
    <p class="u-font-size-12px u-color-var-danger u-margin-top-4px-2">🔑 邀請連結就像鑰匙：知道連結的人都能送出加入申請。請只傳給要邀請的人；若不慎外流，請立即到「設定到期時間／刪除連結」撤銷並重建。</p>
    ${active.length ? active.map((l) => {
      const url = inviteUrlOf(l.id);
      const expiry = l.expiresAt ? `到期：${toDatetimeLocalValue(l.expiresAt).replace("T", " ")}` : "永久有效";
      const usage = l.maxUses ? `已核准 ${l.usedCount || 0}／${l.maxUses} 次` : "次數無限制";
      return `
        <div class="invite-link-card">
          <div class="u-display-flex u-justify-content-space-between u-align-items-center u-gap-8px u-flex-wrap-wrap">
            <strong class="u-font-size-13px">${escapeHtml(l.label || "（未命名連結）")}</strong>
            <span class="u-font-size-12px u-color-var-text-muted">${escapeHtml(expiry)}・${escapeHtml(usage)}</span>
          </div>
          <input type="text" readonly value="${escapeHtml(url)}" class="u-width-100 u-margin-top-6px u-font-size-12px u-padding-6px-8px u-border-1px-solid-var-border u-border-radius-var-radius-input">
          <button class="u-margin-top-8px secondary-btn full-width copy-share-invite-btn" data-url="${escapeHtml(url)}">📋 複製邀請連結</button>
        </div>`;
    }).join("") : `<p class="u-font-size-13px u-color-var-text-muted">目前沒有可用的邀請連結，請先建立一組。</p>`}
    <hr class="public-share-divider">
    <p class="u-font-size-13px u-margin-top-0"><strong>👀 唯讀分享連結</strong></p>
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">不用登入、不用申請核准，打開就能看行程（標題、天數、景點、時間、備註）。看不到記帳與成員資料，也不能編輯。關閉或重設後舊連結立即失效。</p>
    ${publicShare?.enabled && publicShare.token ? `
      <input type="text" readonly value="${escapeHtml(publicUrlOf(publicShare.token))}" class="u-width-100 u-font-size-12px u-padding-6px-8px u-border-1px-solid-var-border u-border-radius-var-radius-input">
      <button class="u-margin-top-8px secondary-btn full-width" id="copy-public-share-btn" data-url="${escapeHtml(publicUrlOf(publicShare.token))}">📋 複製唯讀連結</button>
      <div class="u-display-flex u-gap-8px u-margin-top-8px">
        <button class="secondary-btn" id="reset-public-share-btn">🔄 重設連結</button>
        <button class="danger-btn" id="disable-public-share-btn">關閉唯讀分享</button>
      </div>` : `
      <button class="primary-btn full-width" id="enable-public-share-btn">開啟唯讀分享連結</button>`}
    <button class="u-margin-top-10px primary-btn full-width" id="create-share-invite-btn">＋ 建立新的邀請連結（預設 7 天・最多 5 次）</button>
    <button class="u-margin-top-8px secondary-btn full-width" id="goto-invite-manage-btn">⚙️ 設定到期時間／刪除連結</button>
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
      btn.textContent = "＋ 建立新的邀請連結（預設 7 天・最多 5 次）";
      return;
    }
    toast("已建立邀請連結");
    renderShareTripModal();
  });
  document.getElementById("goto-invite-manage-btn").addEventListener("click", () => {
    closeModal();
    renderManageMembersModal();
  });
  const publicBtn = document.getElementById("enable-public-share-btn");
  if (publicBtn) publicBtn.addEventListener("click", async () => {
    publicBtn.disabled = true; publicBtn.textContent = "建立中...";
    const result = await enablePublicShare();
    if (!result.token) { toast(shortlinkErrorMessage(result.error)); renderShareTripModal(); return; }
    toast("唯讀分享連結已開啟"); renderShareTripModal();
  });
  const copyPublicBtn = document.getElementById("copy-public-share-btn");
  if (copyPublicBtn) copyPublicBtn.addEventListener("click", () => copyText(copyPublicBtn.dataset.url, "唯讀連結已複製"));
  const resetPublicBtn = document.getElementById("reset-public-share-btn");
  if (resetPublicBtn) resetPublicBtn.addEventListener("click", async () => {
    resetPublicBtn.disabled = true;
    const result = await resetPublicShare();
    toast(result.token ? "已重設，舊連結失效" : shortlinkErrorMessage(result.error));
    renderShareTripModal();
  });
  const disablePublicBtn = document.getElementById("disable-public-share-btn");
  if (disablePublicBtn) disablePublicBtn.addEventListener("click", async () => {
    disablePublicBtn.disabled = true;
    try { await disablePublicShare(); toast("唯讀分享已關閉"); }
    catch (err) { toast(shortlinkErrorMessage(err?.code)); }
    renderShareTripModal();
  });
  const nativeBtn = document.getElementById("native-share-btn");
  if (nativeBtn) {
    nativeBtn.addEventListener("click", () => {
      navigator.share({ title: state.trip?.name || "旅行行程", url: inviteUrlOf(active[0].id) }).catch(() => {});
    });
  }
}

  return { createTripInviteLink, deleteInviteLink, disablePublicShare, enablePublicShare, loadPublicShare, publicUrlOf, resetPublicShare, syncPublicShareSnapshot, inviteLinkStatus, inviteLinkStatusLabel, inviteUrlOf, isInviteLinkValid, loadInviteLinks, parseDatetimeLocal, renderShareTripModal, setInviteLinkExpiry, setInviteLinkMaxUses, toDatetimeLocalValue };
}
