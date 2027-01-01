// 成員與權限管理 UI（自 app.js 拆出，依賴注入）
export function createMembersUi(deps) {
  const {
    NEW_MEMBER_EDITOR,
    NEW_MEMBER_VIEWER,
    approveAccessRequest,
    closeModal,
    copyText,
    countClosedAccessRequests,
    createTripInviteLink,
    db,
    deleteAccessRequests,
    deleteInviteLink,
    doc,
    ensureRecentAuth,
    escapeHtml,
    failMsg,
    getDoc,
    inviteDefaults,
    inviteLinkStatus,
    inviteLinkStatusLabel,
    inviteUrlOf,
    isOwner,
    loadAccessRequests,
    loadClosedAccessRequestIds,
    loadInviteLinks,
    memberUids,
    newLocalId,
    openModal,
    parseDatetimeLocal,
    permLabel,
    rejectAccessRequest,
    setInviteLinkExpiry,
    setInviteLinkMaxUses,
    shortlinkErrorMessage,
    state,
    toDatetimeLocalValue,
    toast,
    updateTripMembers,
  } = deps;

// ------------------------------------------------------------
function renderManageMembersModal() {
  if (!isOwner()) {
    toast("只有統籌人可以管理成員與權限");
    return;
  }
  let members = state.trip.members.map((m) => ({ ...m, uids: memberUids(m), emails: Array.isArray(m.emails) ? [...m.emails] : [] }));
  const baseMembers = members.map((m) => ({ ...m, uids: [...m.uids], emails: [...m.emails] })); // 開窗當下快照，供儲存時 Transaction 合併
  const expandedUidPanels = new Set(); // 記住目前展開了哪些成員的「裝置(UID)管理」面板，避免每次 renderRows() 都收合

  // 保持舊版單一 uid 欄位與新版 uids 陣列同步，避免移除 UID 後又被 memberUids() 補回來
  function syncMemberUid(m) {
    m.uid = m.uids[0] || null;
  }

  function uidPanelBodyHtml(m) {
    const uids = m.uids;
    return `
      <div class="u-font-size-12px u-color-var-text-muted u-margin-bottom-6px">改用 Google 登入後，同一個人在各裝置的 UID 都一樣，通常不需要手動處理。只有當同一個人換了另一個 Google 帳號（或要保留舊的匿名身份）時，才需要把另一個 UID 加進來共用權限。核准「加入申請」時也會自動加進來。</div>
      ${uids.length ? uids.map((uid) => {
        const isProtectedOwnerUid = uid === state.trip.ownerUid;
        return `
        <div class="u-display-flex u-align-items-center u-gap-6px u-margin-bottom-4px">
          <code class="u-flex-1 u-font-size-11px u-word-break-break-all">${escapeHtml(uid)}</code>
          ${isProtectedOwnerUid
            ? `<span class="status-tag" title="目前登入中的統籌人身份，無法在此移除">目前登入的統籌人</span>`
            : `<button class="icon-btn remove-uid-btn" data-row="${escapeHtml(m.id)}" data-uid="${escapeHtml(uid)}" title="移除這個 UID">✕</button>`}
        </div>`;
      }).join("") : `<div class="u-font-size-12px u-color-var-text-muted u-margin-bottom-6px">尚未綁定任何裝置（UID）。</div>`}
      <div class="u-display-flex u-gap-6px u-margin-top-6px">
        <input type="text" placeholder="手動貼上要加入的 UID" data-add-uid-input="${escapeHtml(m.id)}" class="u-flex-1 u-padding-6px-8px u-font-size-12px u-border-1px-solid-var-border u-border-radius-var-radius-input">
        <button class="secondary-btn small-btn add-uid-btn" data-row="${escapeHtml(m.id)}">＋ 新增</button>
      </div>`;
  }

  function openMemberNameEditor(member) {
    const existing = document.getElementById("member-name-editor-overlay");
    if (existing) existing.remove();
    const overlay = document.createElement("div");
    overlay.id = "member-name-editor-overlay";
    // 置中小對話框非全螢幕：上下 padding 加 safe-area，避免進狀態列／Home indicator 區
    overlay.style.cssText = "position:fixed;inset:0;z-index:120;background:rgba(20,25,22,.42);display:flex;align-items:center;justify-content:center;padding:calc(20px + env(safe-area-inset-top)) 20px calc(20px + env(safe-area-inset-bottom));";
    overlay.innerHTML = `
      <div role="dialog" aria-modal="true" aria-label="修改成員名稱" style="max-height:100%;overflow-y:auto;" class="u-width-100 u-max-width-360px u-background-var-card-bg u-color-var-text u-border-radius-var-radius-lg u-padding-20px u-box-shadow-0-12px-40px-rgba-0-0-0-22">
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
        <div class="u-display-flex u-align-items-center u-gap-6px u-flex-1 u-min-width-100px">
          <span class="u-flex-1 u-min-width-0 u-overflow-wrap-anywhere">${escapeHtml(m.name || "未命名成員")}</span>
          <button type="button" class="u-display-inline-flex u-align-items-center u-justify-content-center u-flex-0-0-auto u-min-width-34px u-min-height-34px u-font-size-18px u-cursor-pointer icon-btn edit-member-name-btn" data-row="${escapeHtml(m.id)}" title="修改成員名稱" aria-label="修改成員名稱">✏️</button>
        </div>
        <select data-field="permission" data-row="${escapeHtml(m.id)}" class="u-padding-8px u-border-1px-solid-var-border u-border-radius-var-radius-input">
          <option value="owner" ${m.permission === "owner" ? "selected" : ""}>統籌人</option>
          <option value="editor" ${m.permission === "editor" ? "selected" : ""}>可編輯</option>
          <option value="viewer" ${m.permission === "viewer" ? "selected" : ""}>唯讀</option>
        </select>
        <button class="icon-btn toggle-uid-btn" data-row="${escapeHtml(m.id)}" title="管理裝置（UID）">🔧${uidCount ? ` ${uidCount}` : ""}</button>
        <button class="icon-btn remove-member-row" data-row="${escapeHtml(m.id)}">✕</button>
      </div>
      ${m.permission !== "owner" ? `<div class="u-display-flex u-align-items-center u-gap-6px u-margin-top-6px">
        <span class="u-font-size-12px u-color-var-text-muted">📧 指派 Gmail</span>
        <input type="email" placeholder="對方的 Gmail（登入後自動加入，不用審核）" data-email-input="${escapeHtml(m.id)}" value="${escapeHtml((m.emails || [])[0] || "")}" autocomplete="off" class="u-flex-1 u-padding-6px-8px u-font-size-12px u-border-1px-solid-var-border u-border-radius-var-radius-input">
      </div>` : ""}
      <div class="u-display-none member-uid-panel" data-uid-panel="${escapeHtml(m.id)}">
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
    wrap.querySelectorAll("[data-email-input]").forEach((input) => {
      input.addEventListener("change", () => {
        const m = members.find((x) => x.id === input.dataset.emailInput);
        if (!m) return;
        const email = input.value.trim().toLowerCase();
        m.emails = email ? [email] : [];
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
    listWrap.innerHTML = `<p class="u-color-var-text-muted u-font-size-13px">載入中...</p>`;
    const links = await loadInviteLinks();
    if (links === null) {
      listWrap.innerHTML = `<p class="u-color-var-danger u-font-size-13px">邀請連結清單載入失敗，請確認 Firestore Rules 是否已加入 inviteLinks 的規則。</p>`;
      return;
    }
    if (!links.length) {
      listWrap.innerHTML = `<p class="u-color-var-text-muted u-font-size-13px">目前沒有任何邀請連結。</p>`;
      return;
    }
    listWrap.innerHTML = links.map((link) => {
      const status = inviteLinkStatus(link);
      const inviteUrl = inviteUrlOf(link.id);
      const usedCount = link.usedCount || 0;
      const usageText = link.maxUses ? `已核准 ${usedCount} ／ ${link.maxUses} 次` : `已核准 ${usedCount} 次（無限制）`;
      return `
        <div class="invite-link-card" data-invite-code="${escapeHtml(link.id)}">
          <div class="u-display-flex u-justify-content-space-between u-align-items-center u-gap-8px u-flex-wrap-wrap">
            <strong class="u-font-size-13px">${escapeHtml(link.label || "（未命名連結）")}</strong>
            <span class="status-tag status-${status}">${inviteLinkStatusLabel(status)}</span>
          </div>
          <div class="u-font-size-11px u-color-var-text-muted u-margin-top-2px">${escapeHtml(usageText)}</div>
          <div class="u-margin-top-7px u-padding-7px-9px u-background-var-surface-muted-f6f8f6 u-border-radius-var-radius-sm">
            <div class="u-font-size-10px u-color-var-text-muted">12 碼代碼</div>
            <code class="u-font-size-16px u-letter-spacing-2px u-font-weight-700 u-word-break-break-all">${escapeHtml(link.id)}</code>
          </div>
          <div class="u-margin-top-6px u-font-size-11px u-word-break-break-all u-color-var-text-muted">${escapeHtml(inviteUrl)}</div>
          <div class="u-display-flex u-gap-6px u-flex-wrap-wrap u-align-items-center u-margin-top-8px">
            <button class="secondary-btn small-btn copy-invite-btn" data-url="${escapeHtml(inviteUrl)}">📋 複製</button>
            <input type="datetime-local" class="u-padding-6px-8px u-font-size-12px u-border-1px-solid-var-border u-border-radius-var-radius-input invite-expiry-input" data-code="${escapeHtml(link.id)}" value="${toDatetimeLocalValue(link.expiresAt)}"  ${status === "revoked" ? "disabled" : ""}>
            <button class="secondary-btn small-btn save-invite-expiry-btn" data-code="${escapeHtml(link.id)}" ${status === "revoked" ? "disabled" : ""}>更新到期時間</button>
            <input type="number" min="1" max="10000" class="u-width-110px u-padding-6px-8px u-font-size-12px u-border-1px-solid-var-border u-border-radius-var-radius-input invite-maxuses-input" data-code="${escapeHtml(link.id)}" value="${link.maxUses || ""}" placeholder="次數上限"  ${status === "revoked" ? "disabled" : ""}>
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
    // 安全預設：7 天到期、最多核准 5 次（已預填）；統籌人可改，清空才表示永久／無限次。
    const defaults = inviteDefaults();
    wrap.innerHTML = `
      <div class="u-display-flex u-gap-6px u-flex-wrap-wrap u-margin-bottom-6px">
        <input type="text" id="new-invite-label" placeholder="連結用途（選填，例如：家族群組）" class="u-flex-1 u-min-width-140px u-padding-8px u-border-1px-solid-var-border u-border-radius-var-radius-input u-font-size-13px">
        <input type="datetime-local" id="new-invite-expiry" value="${toDatetimeLocalValue(defaults.expiresAt)}" aria-label="邀請連結到期時間（預設 7 天後）" class="u-padding-8px u-border-1px-solid-var-border u-border-radius-var-radius-input u-font-size-13px">
        <input type="number" min="1" max="10000" id="new-invite-maxuses" value="${defaults.maxUses}" placeholder="次數上限（預設 5）" aria-label="邀請連結使用次數上限（預設 5 次）" class="u-width-150px u-padding-8px u-border-1px-solid-var-border u-border-radius-var-radius-input u-font-size-13px">
        <button class="primary-btn small-btn" id="create-invite-btn">＋ 建立邀請連結</button>
      </div>
      <p class="u-font-size-11px u-color-var-text-muted u-margin-0-0-10px">預設 7 天到期、最多核准 5 次；可自行調整，清空欄位才表示永久有效／無限次。建立後仍可隨時回來調整，也可以同時建立多組（例如分別給不同群組）。</p>
      <div id="invite-links-list"><p class="u-color-var-text-muted u-font-size-13px">載入中...</p></div>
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
          const nextDefaults = inviteDefaults();
          document.getElementById("new-invite-label").value = "";
          document.getElementById("new-invite-expiry").value = toDatetimeLocalValue(nextDefaults.expiresAt);
          document.getElementById("new-invite-maxuses").value = nextDefaults.maxUses;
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
    <button class="u-margin-top-4px secondary-btn small-btn" id="manage-add-member-btn">＋ 新增成員</button>
    <div class="u-border-top-1px-dashed-var-border u-margin-top-16px u-padding-top-12px">
      <h4 class="u-margin-0-0-8px">加入申請（新成員預設唯讀，之後可再升級為可編輯）</h4>
      <div id="access-requests-wrap"><p class="u-color-var-text-muted u-font-size-13px">載入中...</p></div>
    </div>
    <div class="u-border-top-1px-dashed-var-border u-margin-top-16px u-padding-top-12px">
      <h4 class="u-margin-0-0-8px">邀請連結管理</h4>
      <div id="invite-links-wrap"><p class="u-color-var-text-muted u-font-size-13px">載入中...</p></div>
    </div>
    <p class="u-font-size-12px u-color-var-text-muted u-margin-top-12px">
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
        <div class="u-display-flex u-gap-6px u-flex-wrap-wrap u-margin-bottom-8px">
          ${closedCount ? `<button class="secondary-btn small-btn" data-purge-closed>🧹 清除已結案申請（${closedCount}）</button>` : ""}
          ${requests.length> 1 ? `<button class="u-color-var-danger secondary-btn small-btn" data-purge-pending>🗑️ 清除全部待審申請（${requests.length}）</button>` : ""}
        </div>
        ${requests.length> SHOW_MAX ? `<p class="u-font-size-12px u-color-var-danger u-margin-0-0-8px">⚠️ 待審申請共 ${requests.length} 筆，只顯示最新 ${SHOW_MAX} 筆。若不是預期中的人數，可能有人濫用邀請連結，建議撤銷該連結並清除待審申請。</p>` : ""}` : "";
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
        wrap.innerHTML = cleanupBarHtml + `<p class="u-color-var-text-muted u-font-size-13px">目前沒有待審核申請。</p>`;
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
        const atCap = link?.maxUses ? approvedSoFar>= link.maxUses : false;
        const reqName = String(r.requestedName || "").trim();
        const reqEmail = String(r.requestedEmail || "").trim();
        // 申請人填的名字剛好等於某位現有成員時，預先選好那位成員（統籌人仍可改）。
        const nameMatch = reqName ? candidates.find((m) => String(m.name || "").trim().toLowerCase() === reqName.toLowerCase()) : null;
        const newLabel = reqName ? `「${escapeHtml(reqName)}」` : "新成員";
        return `
        <div class="u-padding-10px u-margin-bottom-8px card">
          <div class="u-font-size-14px u-font-weight-600 u-word-break-break-all">${reqName ? `👤 ${escapeHtml(reqName)}` : "👤 （未填名稱）"}</div>
          <div class="u-font-size-12px u-word-break-break-all u-margin-top-2px">✉️ ${reqEmail ? escapeHtml(reqEmail) : "（舊申請未提供 email，請核對 UID）"}</div>
          <div class="u-font-size-12px u-word-break-break-all u-margin-top-2px">UID：${escapeHtml(r.requestedUid)}</div>
          ${link ? `<div class="u-font-size-11px u-color-var-text-muted u-margin-top-2px">來源連結：${escapeHtml(link.label || "（未命名連結）")}${link.maxUses ? `　已核准 ${approvedSoFar} ／ ${link.maxUses} 次` : ""}</div>` : ""}
          ${atCap ? `<div class="u-font-size-11px u-color-var-danger u-margin-top-2px">⚠️ 這組連結已達你設定的次數上限，核准前會再次跟你確認。</div>` : ""}
          <div class="u-display-flex u-gap-6px u-align-items-center u-margin-top-8px">
            <select data-request-member="${escapeHtml(r.id)}" class="u-flex-1 u-padding-8px u-border-1px-solid-var-border u-border-radius-var-radius-input">
              <option value="">選擇要綁定的成員</option>
              <option value="${NEW_MEMBER_VIEWER}" ${!nameMatch && reqName ? "selected" : ""}>＋ 新增${newLabel}為成員（唯讀，預設）</option>
              <option value="${NEW_MEMBER_EDITOR}">＋ 新增${newLabel}為成員（可編輯）</option>
              ${candidates.map((m) => {
                const isUpgrade = m.uids.includes(r.requestedUid) && m.permission === "viewer";
                return `<option value="${escapeHtml(m.id)}" ${nameMatch && nameMatch.id === m.id ? "selected" : ""}>${isUpgrade ? `升級既有成員：${escapeHtml(m.name)}（唯讀 → 可編輯）` : `綁定到既有成員：${escapeHtml(m.name)}（${permLabel(m.permission)}，權限不變）`}</option>`;
              }).join("")}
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
            if (err && err.cancelled) { btn.disabled = false; return; }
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
      wrap.innerHTML = `<p class="u-color-var-danger u-font-size-13px">申請資料載入失敗，請確認 Firestore Rules。</p>`;
    }
  }
  loadRequestsSection();
  document.getElementById("manage-add-member-btn").addEventListener("click", () => {
    members.push({ id: newLocalId(), name: "", permission: "viewer", uid: null, uids: [] }); // 新成員預設唯讀，統籌人可再升級
    renderRows();
  });
  document.getElementById("manage-cancel").onclick = closeModal;
  document.getElementById("manage-save").onclick = async () => {
    // 指派 Gmail 驗證：格式正確、不可重複指派給兩位成員。
    const emailOwner = new Map();
    for (const m of members) {
      const email = (m.emails || [])[0] || "";
      if (!email) continue;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast(`「${m.name || "成員"}」的 Gmail 格式不正確`);
      if (emailOwner.has(email)) return toast(`這個 Gmail 已指派給「${emailOwner.get(email)}」，不可重複指派`);
      emailOwner.set(email, m.name || "成員");
    }
    const cleaned = members.filter((m) => m.name.trim()).map((m) => ({ ...m, name: m.name.trim() }));
    if (!cleaned.length) return toast("至少要有一位成員");
    if (!cleaned.some((m) => m.permission === "owner")) {
      return toast("至少要有一位統籌人（owner）");
    }
    // 移除成員／變更權限／移除 UID 屬於高風險操作：儲存前先重新驗證 Google 登入。
    // 只改名稱或新增成員欄位不要求驗證，避免日常操作被打擾。
    const baseById = new Map(baseMembers.map((m) => [m.id, m]));
    const highRisk = baseMembers.some((b) => !cleaned.some((m) => m.id === b.id))
      || cleaned.some((m) => {
        const b = baseById.get(m.id);
        if (!b) return (m.emails || []).length > 0; // 新指派 Gmail 也需重新驗證
        return m.permission !== b.permission
          || memberUids(b).some((u) => !memberUids(m).includes(u))
          || JSON.stringify(m.emails || []) !== JSON.stringify(b.emails || []);
      });
    if (highRisk && !(await ensureRecentAuth("移除成員／變更權限"))) return;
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

  return { renderManageMembersModal };
}
