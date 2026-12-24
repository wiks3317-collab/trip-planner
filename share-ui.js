// 邀請連結管理 UI（自 app.js 拆出，依賴注入）
// 安全預設：新邀請連結預設 7 天到期、最多核准 5 次；統籌人仍可在建立時或建立後
// 明確改成永久／無限次（傳 null），但「沒設定」不再等於永久有效。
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

// 分享行程：只保留「邀請連結」這一種分享方式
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
  const nativeBtn = document.getElementById("native-share-btn");
  if (nativeBtn) {
    nativeBtn.addEventListener("click", () => {
      navigator.share({ title: state.trip?.name || "旅行行程", url: inviteUrlOf(active[0].id) }).catch(() => {});
    });
  }
}

  return { createTripInviteLink, deleteInviteLink, inviteLinkStatus, inviteLinkStatusLabel, inviteUrlOf, isInviteLinkValid, loadInviteLinks, parseDatetimeLocal, renderShareTripModal, setInviteLinkExpiry, setInviteLinkMaxUses, toDatetimeLocalValue };
}
