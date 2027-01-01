// ============================================================
// 管理員後台 - admin.js
// 與一般使用者頁面（app.js）完全分開的獨立程式。
// 這裡不會、也不需要引用 app.js 的任何東西（複製了少數幾個同名的小工具函式，
// 例如 escapeHtml／renderBlockView，避免兩邊互相依賴）。
// ============================================================

import { db, auth, adminSignIn, adminReauthenticate, adminSignOut, onAuthStateChanged } from "./admin-firebase-config.js?v=22p19";
import { escapeHtml, safeMediaUrl } from "./html-utils.js?v=22p19";
import { resolveWishAuthorName } from "./member-name.js?v=22p19";
import {
  collection, doc, getDoc, getDocs, updateDoc, query, orderBy, serverTimestamp, writeBatch, runTransaction, limit, Timestamp,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

const root = document.getElementById("admin-root");

let currentUser = null;
let tripsCache = [];
let adminCanEdit = false;
let adminCanManageMembers = false;
let lastSignInAt = 0;
let detailCtx = null;

// ------------------------------------------------------------
// 小工具（獨立複製一份，不依賴 app.js）
// ------------------------------------------------------------

// 產生本機唯一 id（與 app.js 的 newLocalId 相同做法；先前漏了定義，新增成員時會出錯）
function newLocalId() {
  return doc(collection(db, "_ids")).id;
}

function fmtDate(ts) {
  try {
    if (!ts) return "（無資料）";
    const d = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
    return d.toLocaleString("zh-Hant-TW", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "（無資料）";
  }
}

function fmtMoney(cents) {
  const v = Math.round(cents || 0) / 100;
  return v.toLocaleString("zh-Hant-TW", { maximumFractionDigits: 0 });
}

function permissionLabel(p) {
  if (p === "owner") return "統籌人";
  if (p === "editor") return "可編輯";
  if (p === "viewer") return "唯讀";
  return p || "—";
}

// 內容區塊（文字／圖片／表格）唯讀渲染，對應 app.js 的 renderBlockView，
// 只給管理後台的唯讀檢視用，沒有任何編輯功能。
function renderBlockView(block) {
  if (!block) return "";
  if (block.type === "text") {
    return `<div class="admin-block-text">${escapeHtml(block.content)}</div>`;
  }
  if (block.type === "image") {
    const imageUrl = safeMediaUrl(block.url);
    return imageUrl ? `<figure class="admin-block-image"><img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(block.caption || "")}" loading="lazy" referrerpolicy="no-referrer">${block.caption ? `<figcaption>${escapeHtml(block.caption)}</figcaption>` : ""}</figure>` : `<div class="admin-muted">圖片網址無效或格式不支援</div>`;
  }
  if (block.type === "table") {
    const rows = block.rows || [];
    return `<div class="admin-block-table"><table>${rows.map((row, ri) => `<tr>${row.map((c) => ri === 0 ? `<th scope="col">${escapeHtml(c)}</th>` : `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</table></div>`;
  }
  return "";
}

function render(html) {
  root.innerHTML = html;
}

// ------------------------------------------------------------
// 登入前／非管理員畫面
// ------------------------------------------------------------
function renderSignedOut() {
  render(`
    <div class="admin-card">
      <h1>行程規劃工具 · 管理後台</h1>
      <p class="admin-muted">這裡只給系統管理員使用，一般行程請直接用行程連結開啟，不需要從這裡登入。</p>
      <button id="admin-signin-btn" class="admin-primary-btn">使用 Google 帳號登入</button>
    </div>
  `);
  document.getElementById("admin-signin-btn").onclick = async () => {
    try {
      await adminSignIn();
    } catch (err) {
      console.error(err);
      render(`
        <div class="admin-card">
          <h1>登入失敗</h1>
          <p class="admin-muted">${escapeHtml(err.message || String(err))}</p>
          <button id="admin-retry-btn" class="admin-secondary-btn">重試</button>
        </div>
      `);
      document.getElementById("admin-retry-btn").onclick = () => renderSignedOut();
    }
  };
}

function renderNotAdmin(user) {
  render(`
    <div class="admin-card">
      <h1>沒有管理員權限</h1>
      <p class="admin-muted">
        已用 Google 帳號「${escapeHtml(user.email || "")}」登入，
        但這個帳號的 UID 還沒被加進 <code>admins</code> 集合，所以無法查看管理後台。
      </p>
      <p>你的 UID（把這串貼到 Firebase Console 的 <code>admins</code> 集合，當作文件 ID）：</p>
      <div class="admin-uid-box">${escapeHtml(user.uid)}</div>
      <button id="admin-signout-btn" class="admin-secondary-btn">登出</button>
    </div>
  `);
  document.getElementById("admin-signout-btn").onclick = () => adminSignOut();
}

// ------------------------------------------------------------
// 行程清單（摘要）
// ------------------------------------------------------------
function dashboardShellHtml(user) {
  return `
    <div class="admin-card">
      <div class="admin-topbar">
        <div>
          <h1>管理後台</h1>
          <p class="admin-muted">登入身份：${escapeHtml(user.email || user.uid)}</p>
        </div>
        <button id="admin-signout-btn" class="admin-secondary-btn">登出</button>
      </div>
      <div class="u-margin-8px-0 admin-row-actions"><button class="admin-secondary-btn" data-act="audit">📜 稽核紀錄</button><button class="admin-secondary-btn" data-act="backup-all" id="admin-backup-btn">💾 匯出全部行程備份</button></div>
      ${adminCanEdit ? `<div class="u-border-top-1px-dashed-var-border-dce3dc u-margin-14px-0 u-padding-top-12px"><strong>🧹 舊版 6 碼連結清理</strong><p class="u-margin-4px-0-8px admin-muted">舊版邀請／跨裝置同步代碼不再使用。由於跨裝置同步代碼沒有隸屬特定行程，系統不會列出全部同步資料；請貼上已知的 6 碼代碼後刪除。舊版邀請連結則會在個別行程內直接顯示。</p><div class="admin-row-actions"><input id="legacy-shortlink-code" aria-label="舊版 6 碼代碼" maxlength="6" placeholder="輸入舊版 6 碼代碼" class="u-padding-8px-10px u-border-1px-solid-var-border-dce3dc u-border-radius-var-radius-input u-font-inherit u-text-transform-uppercase u-letter-spacing-2px u-width-190px"><button class="admin-secondary-btn" data-act="legacy-shortlink-delete">🗑️ 刪除舊版連結</button></div></div>` : ""}
      <p class="admin-muted">
        「檢視內容」會用管理員身份直接顯示天數、景點、許願池留言與記帳明細，不需要先加入該行程。
        「停用」會讓所有成員（含統籌人）都無法再檢視或編輯行程內容，只有管理員能恢復。
      </p>
      <div class="u-margin-8px-0 admin-row-actions"><input id="admin-search" type="search" aria-label="搜尋行程名稱或 ID" placeholder="搜尋行程名稱或 ID" class="u-flex-1 u-min-width-160px u-padding-8px-10px u-border-1px-solid-var-border-dce3dc u-border-radius-var-radius-input u-font-inherit"><select id="admin-filter" aria-label="依狀態篩選行程" class="u-padding-8px u-border-radius-var-radius-input u-border-1px-solid-var-border-dce3dc u-font-inherit"><option value="all">全部</option><option value="active">啟用中</option><option value="disabled">已停用</option><option value="deleted">已刪除</option></select></div>
      <div id="admin-trips-status" class="admin-muted hidden"></div>
      <div class="admin-table-scroll">
        <table class="admin-table" id="admin-trips-table">
          <thead>
            <tr>
              <th scope="col">行程名稱</th>
              <th scope="col">成員數</th>
              <th scope="col">建立時間</th>
              <th scope="col">狀態</th>
              <th scope="col">行程 ID</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody id="admin-trips-tbody"></tbody>
        </table>
      </div>
    </div>
  `;
}

function showTripList(user) {
  render(dashboardShellHtml(user));
  document.getElementById("admin-signout-btn").onclick = () => adminSignOut();
  renderTripsTable();
}

function renderTripsTable() {
  const tbodyEl = document.getElementById("admin-trips-tbody");
  if (!tbodyEl) return;
  const searchEl = document.getElementById("admin-search");
  const filterEl = document.getElementById("admin-filter");
  if (searchEl && !searchEl.dataset.bound) {
    searchEl.dataset.bound = "1";
    searchEl.oninput = renderTripsTable;
    filterEl.onchange = renderTripsTable;
  }
  const kw = (searchEl?.value || "").trim().toLowerCase();
  const st = filterEl?.value || "all";
  const rows = tripsCache.filter((t) =>
    (st === "deleted" ? t.deleted === true : t.deleted !== true && (st === "all" || (st === "disabled") === (t.disabled === true))) &&
    (!kw || (t.name || "").toLowerCase().includes(kw) || t.id.toLowerCase().includes(kw)));
  tbodyEl.innerHTML = rows.map((t) => `
    <tr>
      <td data-label="行程名稱">${escapeHtml(t.name || "（未命名）")}<div class="u-font-size-12px admin-muted">統籌人：${escapeHtml(ownerNames(t))}</div></td>
      <td data-label="成員數">${Array.isArray(t.members) ? t.members.length : "—"}</td>
      <td data-label="建立時間">${fmtDate(t.createdAt)}</td>
      <td data-label="狀態">${t.deleted === true ? '<span class="admin-badge admin-badge-disabled">已刪除</span>' : t.disabled === true ? '<span class="admin-badge admin-badge-disabled">已停用</span>' : '<span class="admin-badge admin-badge-active">啟用中</span>'}</td>
      <td data-label="行程 ID"><code>${escapeHtml(t.id)}</code></td>
      <td data-label="操作" class="admin-row-actions">
        <button class="admin-link-btn" data-action="detail" data-tripid="${escapeHtml(t.id)}">檢視內容</button>
        <a class="admin-link" href="./index.html#/trip/${encodeURIComponent(t.id)}" target="_blank" rel="noopener">開啟行程 →</a>
        ${t.deleted === true ? "" : `<button class="admin-link-btn admin-danger" data-action="toggle" data-tripid="${escapeHtml(t.id)}">${t.disabled === true ? "恢復啟用" : "停用"}</button>`}
        ${adminCanEdit ? `<button class="admin-link-btn admin-danger" data-action="softdel" data-tripid="${escapeHtml(t.id)}">${t.deleted === true ? "還原" : "刪除"}</button>` : ""}
      </td>
    </tr>
  `).join("");

  tbodyEl.querySelectorAll('[data-action="detail"]').forEach((btn) => {
    btn.onclick = () => showTripDetail(btn.dataset.tripid);
  });
  tbodyEl.querySelectorAll('[data-action="toggle"]').forEach((btn) => {
    btn.onclick = () => toggleTripDisabled(btn.dataset.tripid).then(() => renderTripsTable());
  });
  tbodyEl.querySelectorAll('[data-action="softdel"]').forEach((btn) => {
    btn.onclick = () => toggleTripDeleted(btn.dataset.tripid).then(() => renderTripsTable());
  });
}

async function renderDashboard(user) {
  currentUser = user;
  render(dashboardShellHtml(user));
  document.getElementById("admin-signout-btn").onclick = () => adminSignOut();

  const statusEl = document.getElementById("admin-trips-status");
  statusEl.classList.remove("hidden");
  statusEl.textContent = "載入行程清單中...";

  try {
    const snap = await getDocs(collection(db, "trips"));
    tripsCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    tripsCache.sort((a, b) => {
      const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
      const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
      return tb - ta;
    });

    if (tripsCache.length === 0) {
      statusEl.textContent = "目前 Firestore 裡還沒有任何行程。";
      return;
    }

    statusEl.classList.add("hidden");
    renderTripsTable();
  } catch (err) {
    console.error(err);
    statusEl.classList.remove("hidden");
    statusEl.textContent = "載入行程清單失敗：" + (err.message || String(err)) +
      "（如果剛部署新的 firestore.rules，請確認已在 Firebase Console 按「發布」）";
  }
}

// ------------------------------------------------------------
// 停用／恢復啟用
// ------------------------------------------------------------
async function toggleTripDisabled(tripId) {
  const trip = tripsCache.find((t) => t.id === tripId);
  if (!trip) return false;
  const nextDisabled = trip.disabled !== true;
  const confirmMsg = nextDisabled
    ? `確定要停用行程「${trip.name || tripId}」嗎？\n停用後，所有成員（含統籌人）都無法再檢視或編輯內容，只有管理員能恢復。`
    : `確定要恢復啟用行程「${trip.name || tripId}」嗎？\n恢復後，原本的成員與權限會照舊生效。`;
  if (!window.confirm(confirmMsg)) return false;

  try {
    let reason = "";
    if (nextDisabled) {
      const input = window.prompt("停用原因（選填，會顯示在管理後台）：", "");
      if (input === null) return false;
      reason = input.trim().slice(0, 300);
    }
    const upd = nextDisabled
      ? { disabled: true, disabledAt: serverTimestamp(), disabledBy: currentUser?.uid || null, disabledReason: reason }
      : { disabled: false, disabledAt: null, disabledBy: currentUser?.uid || null, disabledReason: "" };
    await commitWithAudit(tripId, nextDisabled ? "disable" : "enable", { reason }, (b) => b.update(doc(db, "trips", tripId), upd));
    Object.assign(trip, upd);
    return true;
  } catch (err) {
    console.error(err);
    window.alert("操作失敗：" + (err.message || String(err)));
    return false;
  }
}

// ------------------------------------------------------------
// 行程完整內容（唯讀檢視）
// ------------------------------------------------------------
function ownerNames(trip) {
  return (trip.members || []).filter((m) => m.permission === "owner").map((m) => m.name || "（未命名）").join("、") || "—";
}

// ------------------------------------------------------------
// 稽核紀錄：所有管理員的寫入都跟一筆 adminAuditLogs 放在同一個 batch 裡一起提交
// ------------------------------------------------------------
// 刪除行程／改成員與 UID 屬於高風險操作，Rules 要求 15 分鐘內重新登入過。
// 這裡先在前端擋一次、給清楚的提示，真正的把關仍在 Rules（recentlyAuthenticated()）。
async function ensureRecentLogin(actionLabel) {
  if (Date.now() - lastSignInAt < 14 * 60 * 1000) return true;
  if (!window.confirm(`「${actionLabel}」屬於高風險操作，需要重新驗證身份。要現在用 Google 帳號重新登入一次嗎？`)) return false;
  try {
    const user = await adminReauthenticate();
    lastSignInAt = Date.now();
    return true;
  } catch (err) {
    console.error(err);
    window.alert("重新登入失敗：" + (err.message || String(err)));
    return false;
  }
}

async function commitWithAudit(tripId, action, detail, build) {
  const batch = writeBatch(db);
  build(batch);
  batch.set(doc(collection(db, "adminAuditLogs")), {
    adminUid: currentUser?.uid || null,
    adminEmail: currentUser?.email || null,
    tripId,
    action,
    detail: detail || {},
    createdAt: serverTimestamp(),
  });
  await batch.commit();
}

function canonicalMemberSnapshot(members) {
  // 只比較「成員編輯器實際管理」的欄位，避免 Firestore 中其他無關欄位、
  // 欄位順序或舊資料格式差異造成假的 MEMBERS_CONFLICT。
  return (Array.isArray(members) ? members : []).map((m) => ({
    id: String(m?.id || ""),
    name: String(m?.name || ""),
    permission: String(m?.permission || ""),
    uids: memberUidList(m),
  })).sort((a, b) => a.id.localeCompare(b.id));
}

function sameMemberSnapshot(a, b) {
  return JSON.stringify(canonicalMemberSnapshot(a)) === JSON.stringify(canonicalMemberSnapshot(b));
}


const btn = (act, label, data = {}, danger = false) =>
  `<button class="admin-link-btn${danger ? " admin-danger" : ""}" data-act="${act}" ${Object.entries(data).map(([k, v]) => `data-${k}="${escapeHtml(v)}"`).join(" ")}>${label}</button>`;

function renderMembersSection(trip) {
  const members = trip.members || [];
  return `
    <h2 class="admin-section-title">👥 成員與權限</h2>
    ${members.length === 0 ? `<p class="admin-muted">沒有成員資料。</p>` : `
      <div class="admin-table-scroll"><table class="admin-table">
        <thead><tr><th scope="col">名稱</th><th scope="col">權限</th><th scope="col">綁定 UID</th></tr></thead>
        <tbody>
          ${members.map((m) => {
            const uids = Array.isArray(m.uids) ? m.uids : (m.uid ? [m.uid] : []);
            return `<tr><td data-label="名稱">${escapeHtml(m.name || "（未命名）")}</td><td data-label="權限">${escapeHtml(permissionLabel(m.permission))}</td><td data-label="綁定 UID"><code class="u-font-size-11px">${uids.map(escapeHtml).join("<br>") || "—"}</code></td></tr>`;
          }).join("")}
        </tbody>
      </table></div>
    `}
  `;
}

// ------------------------------------------------------------
// 邀請連結管理（管理員後台）
// ------------------------------------------------------------
function inviteStatus(link) {
  if (link.revoked) return "revoked";
  if (link.expiresAt) {
    const ms = typeof link.expiresAt.toMillis === "function" ? link.expiresAt.toMillis() : new Date(link.expiresAt).getTime();
    if (ms <= Date.now()) return "expired";
  }
  if (link.maxUses != null && (link.usedCount || 0) >= link.maxUses) return "exhausted";
  return "active";
}
function inviteStatusLabel(status) {
  return status === "revoked" ? "已撤銷" : status === "expired" ? "已過期" : status === "exhausted" ? "已用完" : "使用中";
}
function inviteCodeIsLegacy(code) { return String(code || "").length === 6; }
function adminInviteUrl(code) { return `${window.location.origin}${window.location.pathname.replace(/admin\.html$/i, "index.html")}?openExternalBrowser=1#/s/${code}`; }
function parseAdminDatetimeLocal(value) { if (!value) return null; const d = new Date(value); return isNaN(d.getTime()) ? null : d; }
function adminDatetimeValue(ts) {
  if (!ts) return "";
  const d = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
async function loadAdminInviteLinks(tripId) {
  const snap = await getDocs(query(collection(db, "trips", tripId, "inviteLinks"), orderBy("createdAt", "desc")));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
async function loadAdminInviteRequests(tripId) {
  try {
    const snap = await getDocs(collection(db, "trips", tripId, "accessRequests"));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) {
    console.warn("[admin invite] 無法讀取 accessRequests", e);
    return [];
  }
}
// v21p5：清理申請紀錄（Rules 要求 adminEditor + 15 分鐘內重新登入）。scope：closed=已結案、all=全部。
async function purgeAdminAccessRequests(tripId, scope) {
  if (!adminCanEdit) throw new Error("沒有清理權限");
  const list = (detailCtx?.inviteRequests || []).filter((r) => scope === "all" || r.status !== "pending");
  if (!list.length) return 0;
  for (let i = 0; i < list.length; i += 200) {
    const batch = writeBatch(db);
    list.slice(i, i + 200).forEach((r) => batch.delete(doc(db, "trips", tripId, "accessRequests", r.id)));
    if (i === 0) {
      batch.set(doc(collection(db, "adminAuditLogs")), {
        adminUid: currentUser?.uid || null, adminEmail: currentUser?.email || null, tripId,
        action: "access-requests-purge", detail: { scope, count: list.length }, createdAt: serverTimestamp()
      });
    }
    await batch.commit();
  }
  return list.length;
}
async function updateAdminInviteLink(tripId, code, patch, action, detail) {
  if (!adminCanEdit) throw new Error("沒有邀請連結編輯權限");
  const batch = writeBatch(db);
  batch.update(doc(db, "shortlinks", code), patch);
  batch.update(doc(db, "trips", tripId, "inviteLinks", code), patch);
  batch.set(doc(collection(db, "adminAuditLogs")), {
    adminUid: currentUser?.uid || null, adminEmail: currentUser?.email || null,
    tripId, action, detail: { code, ...detail }, createdAt: serverTimestamp()
  });
  await batch.commit();
}
async function deleteAdminInviteLink(tripId, code) {
  if (!adminCanEdit) throw new Error("沒有邀請連結刪除權限");
  const batch = writeBatch(db);
  batch.delete(doc(db, "shortlinks", code));
  batch.delete(doc(db, "trips", tripId, "inviteLinks", code));
  batch.set(doc(collection(db, "adminAuditLogs")), {
    adminUid: currentUser?.uid || null, adminEmail: currentUser?.email || null,
    tripId, action: "invite-delete", detail: { code, legacy: inviteCodeIsLegacy(code) }, createdAt: serverTimestamp()
  });
  await batch.commit();
}
async function deleteKnownShortlink(code) {
  if (!adminCanEdit) throw new Error("沒有舊版連結刪除權限");
  const normalized = String(code || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(normalized)) throw new Error("舊版連結代碼必須是 6 碼英數字");
  const ref = doc(db, "shortlinks", normalized);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("找不到這組 6 碼連結，可能已刪除或從未存在");
  const data = snap.data() || {};
  if (!["tripInvite", "sync"].includes(data.type)) throw new Error("這組代碼不是可清理的邀請／同步連結");
  const batch = writeBatch(db);
  batch.delete(ref);
  if (data.type === "tripInvite" && data.tripId) batch.delete(doc(db, "trips", data.tripId, "inviteLinks", normalized));
  if (data.type === "sync") {
    batch.set(doc(collection(db, "adminAuditLogs")), { adminUid: currentUser?.uid || null, adminEmail: currentUser?.email || null, tripId: "(shortlinks)", action: "legacy-sync-delete", detail: { code: normalized }, createdAt: serverTimestamp() });
  } else {
    batch.set(doc(collection(db, "adminAuditLogs")), { adminUid: currentUser?.uid || null, adminEmail: currentUser?.email || null, tripId: data.tripId || "", action: "legacy-invite-delete", detail: { code: normalized }, createdAt: serverTimestamp() });
  }
  await batch.commit();
}

// 安全預設與主程式一致：7 天到期、最多核准 5 次；明確傳 null 才表示永久／無限次。
const ADMIN_INVITE_DEFAULT_DAYS = 7;
const ADMIN_INVITE_DEFAULT_MAX_USES = 5;
function adminInviteDefaults() {
  return {
    expiresAt: new Date(Date.now() + ADMIN_INVITE_DEFAULT_DAYS * 24 * 60 * 60 * 1000),
    maxUses: ADMIN_INVITE_DEFAULT_MAX_USES,
  };
}
async function createAdminInviteLink(tripId, { label, expiresAt, maxUses } = {}) {
  const defaults = adminInviteDefaults();
  if (expiresAt === undefined) expiresAt = defaults.expiresAt;
  if (maxUses === undefined) maxUses = defaults.maxUses;
  if (!adminCanEdit) throw new Error("沒有邀請連結建立權限");
  if (!(await ensureRecentLogin("建立邀請連結"))) throw new Error("CANCELLED");
  const cleanLabel = String(label || "").trim().slice(0, 200);
  const value = expiresAt ? Timestamp.fromDate(expiresAt) : null;
  for (let i = 0; i < 6; i++) {
    const code = genAdminShortCode(12);
    const payload = {
      type: "tripInvite", tripId, createdBy: currentUser?.uid || "", createdAt: serverTimestamp(),
      label: cleanLabel, expiresAt: value, revoked: false, maxUses: maxUses || null, usedCount: 0
    };
    const batch = writeBatch(db);
    batch.set(doc(db, "shortlinks", code), payload);
    batch.set(doc(db, "trips", tripId, "inviteLinks", code), payload);
    batch.set(doc(collection(db, "adminAuditLogs")), {
      adminUid: currentUser?.uid || null, adminEmail: currentUser?.email || null, tripId,
      action: "invite-create", detail: { code, label: cleanLabel, expiresAt: expiresAt ? expiresAt.toISOString() : null, maxUses: maxUses || null },
      createdAt: serverTimestamp()
    });
    try { await batch.commit(); return code; }
    catch (err) { if (err?.code === "permission-denied") throw err; }
  }
  throw new Error("無法產生唯一的 12 碼邀請代碼");
}

function genAdminShortCode(len = 12) {
  const chars = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const values = new Uint32Array(len); crypto.getRandomValues(values);
  return Array.from(values, (v) => chars[v % chars.length]).join("");
}

function renderAdminInviteLinksSection(trip, links, requests) {
  const defaults = adminInviteDefaults();
  const defaultExpiryValue = adminDatetimeValue(defaults.expiresAt);
  const counts = {};
  requests.filter(r => r.status === "approved" && r.inviteCode).forEach(r => { counts[r.inviteCode] = (counts[r.inviteCode] || 0) + 1; });
  const pendingN = requests.filter(r => r.status === "pending").length, closedN = requests.length - pendingN;
  const purgeHtml = (adminCanEdit && requests.length) ? `<div class="u-margin-8px-0 admin-row-actions">
      <span class="admin-muted">加入申請：待審 ${pendingN} 筆、已結案 ${closedN} 筆</span>
      ${closedN ? btn("requests-purge", `🧹 清除已結案（${closedN}）`, { scope: "closed" }) : ""}
      ${pendingN ? btn("requests-purge", `🗑️ 清除全部申請（${requests.length}）`, { scope: "all" }, true) : ""}
    </div>` : "";
  if (!links.length) return `<h2 class="admin-section-title">🔗 邀請連結</h2>
    ${purgeHtml}
    ${adminCanEdit ? `<div class="u-margin-8px-0-12px admin-row-actions">
      <input id="admin-new-invite-label" aria-label="邀請連結用途（選填）" placeholder="連結用途（選填）" class="u-flex-1 u-min-width-150px u-padding-8px-10px u-border-1px-solid-var-border u-border-radius-var-radius-input u-font-inherit">
      <input id="admin-new-invite-expiry" type="datetime-local" value="${defaultExpiryValue}" aria-label="邀請連結到期時間（預設 7 天後，清空=永久）" class="u-padding-8px u-border-1px-solid-var-border u-border-radius-var-radius-input">
      <input id="admin-new-invite-maxuses" type="number" value="${defaults.maxUses}" aria-label="邀請連結使用次數上限（預設 5 次，清空=無限）" min="1" max="10000" placeholder="次數上限（預設 5）" class="u-width-170px u-padding-8px-10px u-border-1px-solid-var-border u-border-radius-var-radius-input">
      <button class="admin-primary-btn" data-act="invite-create">＋ 建立邀請連結</button>
    </div>` : ""}
    <p class="admin-muted">目前沒有邀請連結。</p>`;
  return `<h2 class="admin-section-title">🔗 邀請連結</h2>
    <p class="admin-muted">邀請代碼一律由系統隨機產生 12 碼，介面不提供手動編輯代碼。具編輯權限者可建立、調整到期時間／次數上限或永久刪除；所有建立與修改操作均寫入稽核紀錄。6 碼連結會標示為舊版，建議逐一清除。</p>
    ${purgeHtml}
    ${adminCanEdit ? `<div class="u-margin-8px-0-12px admin-row-actions">
      <input id="admin-new-invite-label" aria-label="邀請連結用途（選填）" placeholder="連結用途（選填）" class="u-flex-1 u-min-width-150px u-padding-8px-10px u-border-1px-solid-var-border u-border-radius-var-radius-input u-font-inherit">
      <input id="admin-new-invite-expiry" type="datetime-local" value="${defaultExpiryValue}" aria-label="邀請連結到期時間（預設 7 天後，清空=永久）" class="u-padding-8px u-border-1px-solid-var-border u-border-radius-var-radius-input">
      <input id="admin-new-invite-maxuses" type="number" value="${defaults.maxUses}" aria-label="邀請連結使用次數上限（預設 5 次，清空=無限）" min="1" max="10000" placeholder="次數上限（預設 5）" class="u-width-170px u-padding-8px-10px u-border-1px-solid-var-border u-border-radius-var-radius-input">
      <button class="admin-primary-btn" data-act="invite-create">＋ 建立邀請連結</button>
    </div>` : ""}
    <div class="admin-table-scroll"><table class="admin-table">
      <thead><tr><th scope="col">連結用途</th><th scope="col">版本／狀態</th><th scope="col">到期時間</th><th scope="col">使用次數</th><th scope="col">建立時間</th><th scope="col">12 碼代碼／連結</th><th scope="col">操作</th></tr></thead><tbody>
      ${links.map(l => {
        const status=inviteStatus(l), used=counts[l.id] || 0, remain=l.maxUses ? Math.max(0, l.maxUses-used) : null;
        const legacy=inviteCodeIsLegacy(l.id);
        return `<tr>
          <td data-label="連結用途">${escapeHtml(l.label || "（未命名）")}<div class="u-font-size-11px admin-muted"><code>${escapeHtml(l.id)}</code></div></td>
          <td data-label="版本／狀態">${legacy ? '<span class="admin-badge admin-badge-disabled">舊版 6 碼</span> ' : '<span class="admin-badge admin-badge-active">新版 12 碼</span> '}<span class="admin-badge ${status === "active" ? "admin-badge-active" : "admin-badge-disabled"}">${inviteStatusLabel(status)}</span></td>
          <td data-label="到期時間">${l.expiresAt ? fmtDate(l.expiresAt) : "永久"}</td>
          <td data-label="使用次數">${used}${l.maxUses ? ` / ${l.maxUses}（剩 ${remain}）` : "（無限制）"}</td>
          <td data-label="建立時間">${fmtDate(l.createdAt)}</td>
          <td class="admin-url-cell" data-label="12 碼代碼"><code class="u-font-size-13px u-letter-spacing-1-5px">${escapeHtml(l.id)}</code><div class="u-font-size-11px u-word-break-break-all u-margin-top-4px admin-muted">${escapeHtml(adminInviteUrl(l.id))}</div></td>
          <td data-label="操作" class="admin-row-actions">${adminCanEdit ? btn("invite-edit", "編輯", { code:l.id }) : ""}${adminCanEdit ? btn("invite-delete", legacy ? "刪除舊版" : "撤銷並刪除", { code:l.id }, true) : ""}</td>
        </tr>`;
      }).join("")}</tbody></table></div>`;
}

// ------------------------------------------------------------
// 行程內容載入（許願池留言預設不載入，點開才讀，匯出時才全部讀）
// ------------------------------------------------------------
async function loadWishes(tripId, dayId, spotId) {
  const snap = await getDocs(query(collection(db, "trips", tripId, "days", dayId, "spots", spotId, "wishes"), orderBy("createdAt", "desc")));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function loadTripTree(tripId, withWishes) {
  const daysSnap = await getDocs(query(collection(db, "trips", tripId, "days"), orderBy("order", "asc")));
  const days = await Promise.all(daysSnap.docs.map(async (d) => {
    const spotsSnap = await getDocs(query(collection(db, "trips", tripId, "days", d.id, "spots"), orderBy("order", "asc")));
    const spots = await Promise.all(spotsSnap.docs.map(async (s) => {
      const spot = { id: s.id, ...s.data() };
      if (withWishes) spot.wishes = await loadWishes(tripId, d.id, s.id);
      return spot;
    }));
    return { id: d.id, ...d.data(), spots };
  }));
  const expSnap = await getDocs(query(collection(db, "trips", tripId, "expenses"), orderBy("date", "asc")));
  return { days, expenses: expSnap.docs.map((d) => ({ id: d.id, ...d.data() })) };
}

function renderBlocksAdmin(blocks, dayId, spotId) {
  return (blocks || []).map((b, i) => `
    <div>${renderBlockView(b)}${adminCanEdit ? `<div class="admin-row-actions">${b.type === "text" ? btn("block-edit", "編輯文字", { day: dayId, spot: spotId || "", idx: i }) : ""}${btn("block-del", "移除區塊", { day: dayId, spot: spotId || "", idx: i }, true)}</div>` : ""}</div>
  `).join("");
}

function wishesHtml(wishes, dayId, spotId) {
  if (!wishes.length) return `<p class="admin-muted">沒有許願池留言。</p>`;
  return wishes.map((w) => `
    <div class="admin-wish">
      <div class="admin-wish-meta">${escapeHtml(resolveWishAuthorName(w, detailCtx?.trip?.members))}　${fmtDate(w.createdAt)}</div>
      ${w.text ? `<div>${escapeHtml(w.text)}</div>` : ""}
      ${safeMediaUrl(w.imageUrl) ? `<img src="${escapeHtml(safeMediaUrl(w.imageUrl))}" loading="lazy" referrerpolicy="no-referrer" class="u-max-width-160px u-border-radius-var-radius-sm u-margin-top-4px">` : ""}
      ${adminCanEdit ? btn("wish-del", "刪除留言", { day: dayId, spot: spotId, wish: w.id }, true) : ""}
    </div>
  `).join("");
}

async function showTripDetail(tripId) {
  const trip = tripsCache.find((t) => t.id === tripId);
  if (!trip) return;
  const back = `<button id="admin-back-btn" class="u-margin-bottom-12px admin-secondary-btn">← 回到行程清單</button>`;
  render(`<div class="admin-card">${back}<h1>${escapeHtml(trip.name || "（未命名）")}</h1><p class="admin-muted">載入內容中...</p></div>`);
  document.getElementById("admin-back-btn").onclick = () => showTripList(currentUser);

  try {
    const tree = await loadTripTree(tripId, false);
    const inviteLinks = await loadAdminInviteLinks(tripId);
    const inviteRequests = await loadAdminInviteRequests(tripId);
    detailCtx = { tripId, trip, tree, inviteLinks, inviteRequests };
    const memberNameById = {};
    (trip.members || []).forEach((m) => { memberNameById[m.id] = m.name; });
    const disabled = trip.disabled === true;

    render(`
      <div class="admin-card">
        ${back}
        <div class="admin-topbar">
          <div>
            <h1>${escapeHtml(trip.name || "（未命名）")}</h1>
            <p class="admin-muted">行程 ID：<code>${escapeHtml(trip.id)}</code>　建立時間：${fmtDate(trip.createdAt)}</p>
            ${disabled && trip.disabledReason ? `<p class="admin-muted">停用原因：${escapeHtml(trip.disabledReason)}</p>` : ""}
            ${trip.deleted === true ? `<p class="u-color-var-danger-b3402a admin-muted">🗑️ 此行程已被刪除（一般使用者看不到，資料仍保留）${trip.deletedReason ? `　原因：${escapeHtml(trip.deletedReason)}` : ""}</p>` : ""}
          </div>
          <div class="u-text-align-right">
            <span class="admin-badge ${disabled ? "admin-badge-disabled" : "admin-badge-active"}">${disabled ? "已停用" : "啟用中"}</span><br/>
            <button id="admin-toggle-btn" class="u-margin-top-8px admin-secondary-btn">${disabled ? "恢復啟用" : "停用此行程"}</button>
          </div>
        </div>
        <div class="u-margin-8px-0 admin-row-actions">${btn("export", "⬇ 匯出 JSON")}${adminCanEdit ? btn("import", "⬆ 匯入為新行程") : ""}${adminCanEdit ? btn("rename", "✏️ 修改行程名稱") : ""}${adminCanManageMembers ? btn("mem-edit", "🔑 編輯成員權限／UID") : ""}${adminCanEdit ? btn(trip.deleted === true ? "restore-trip" : "delete-trip", trip.deleted === true ? "♻️ 還原此行程" : "🗑️ 刪除此行程", {}, trip.deleted !== true) : ""}</div>
        <p class="admin-muted">${adminCanEdit ? "你的帳號具有編輯權限，所有修改都會寫入稽核紀錄。" : "目前是唯讀檢視（此帳號的 admins 文件尚未設定 canEdit: true）。"}</p>

        ${renderMembersSection(trip)}
        ${renderAdminInviteLinksSection(trip, detailCtx.inviteLinks || [], detailCtx.inviteRequests || [])}

        <h2 class="admin-section-title">📅 天數與景點</h2>
        ${tree.days.length === 0 ? `<p class="admin-muted">目前沒有任何天數。</p>` : tree.days.map((day) => `
          <div class="admin-day-block">
            <h3>${escapeHtml(day.title || "（未命名天數）")}${day.date ? `　${escapeHtml(day.date)}` : ""}</h3>
            ${(day.blocks || []).length ? `<div class="admin-blocks">${renderBlocksAdmin(day.blocks, day.id, "")}</div>` : ""}
            ${day.spots.length === 0 ? `<p class="u-margin-left-12px admin-muted">（沒有景點）</p>` : day.spots.map((spot) => `
              <div class="admin-spot-block">
                <h4>${escapeHtml(spot.title || "（未命名景點）")}${spot.time ? `　${escapeHtml(spot.time)}` : ""}</h4>
                ${adminCanEdit ? `<div class="admin-row-actions">${btn("spot-edit", "編輯名稱／時間", { day: day.id, spot: spot.id })}${btn("spot-del", "刪除景點", { day: day.id, spot: spot.id }, true)}</div>` : ""}
                ${(spot.blocks || []).length ? `<div class="admin-blocks">${renderBlocksAdmin(spot.blocks, day.id, spot.id)}</div>` : ""}
                <div class="admin-wishes">${btn("wishes", "載入許願池留言", { day: day.id, spot: spot.id })}<div id="wishes-${escapeHtml(spot.id)}"></div></div>
              </div>
            `).join("")}
          </div>
        `).join("")}

        <h2 class="admin-section-title">💰 記帳明細</h2>
        ${tree.expenses.length === 0 ? `<p class="admin-muted">目前沒有任何記帳明細。</p>` : `
          <div class="admin-table-scroll"><table class="admin-table">
            <thead><tr><th scope="col">日期</th><th scope="col">項目</th><th scope="col">金額</th><th scope="col">付款人</th><th scope="col">分攤對象</th><th scope="col">備註</th>${adminCanEdit ? "<th></th>" : ""}</tr></thead>
            <tbody>
              ${tree.expenses.map((e) => `
                <tr>
                  <td data-label="日期">${escapeHtml(e.date || "")}</td>
                  <td data-label="項目">${escapeHtml(e.title || "")}</td>
                  <td data-label="金額">${fmtMoney(e.amountCents)} ${escapeHtml(e.currency || "")}</td>
                  <td data-label="付款人">${escapeHtml(memberNameById[e.payerId] || e.payerId || "")}</td>
                  <td data-label="分攤對象">${(e.splitWith || []).map((id) => escapeHtml(memberNameById[id] || id) + (e.shares?.[id] > 1 ? `×${Number(e.shares[id])}` : "")).join("、")}</td>
                  <td data-label="備註">${escapeHtml(e.note || "")}</td>
                  ${adminCanEdit ? `<td data-label="操作">${btn("exp-del", "刪除", { exp: e.id }, true)}</td>` : ""}
                </tr>
              `).join("")}
            </tbody>
          </table></div>
        `}
      </div>
    `);
    document.getElementById("admin-back-btn").onclick = () => showTripList(currentUser);
    document.getElementById("admin-toggle-btn").onclick = async () => {
      const ok = await toggleTripDisabled(tripId);
      if (ok) showTripDetail(tripId);
    };
  } catch (err) {
    console.error(err);
    render(`<div class="admin-card">${back}<p class="admin-muted">載入行程內容失敗：${escapeHtml(err.message || String(err))}</p></div>`);
    document.getElementById("admin-back-btn").onclick = () => showTripList(currentUser);
  }
}

// ------------------------------------------------------------
// 匯出 JSON（也會留下稽核紀錄）
// ------------------------------------------------------------
// 匯出全部（未刪除）行程的完整內容，當成免費、手動的備份方式。
// Firestore 的「排程自動匯出」需要升級到付費方案（Blaze），這裡改用純讀取達到同樣效果，
// 差別只是要手動點擊執行，建議自己抓固定頻率（例如每週）手動做一次。
async function exportAllTrips() {
  const btn2 = document.getElementById("admin-backup-btn");
  const targets = tripsCache.filter((t) => t.deleted !== true);
  if (!targets.length) return window.alert("目前沒有可備份的行程");
  if (!window.confirm(`即將讀取並匯出 ${targets.length} 個行程的完整內容，行程數量多時會花一點時間，確定嗎？`)) return;
  if (btn2) { btn2.disabled = true; btn2.textContent = "備份中...0/" + targets.length; }
  const result = [];
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    try {
      const tree = await loadTripTree(t.id, true);
      result.push({ trip: t, days: tree.days, expenses: tree.expenses });
    } catch (err) {
      console.error("備份失敗：", t.id, err);
      result.push({ trip: t, error: String(err?.message || err) });
    }
    if (btn2) btn2.textContent = `備份中...${i + 1}/${targets.length}`;
  }
  const json = JSON.stringify({ exportedAt: new Date().toISOString(), tripCount: result.length, trips: result }, function (k, v) {
    const raw = this[k];
    return raw && typeof raw.toDate === "function" ? raw.toDate().toISOString() : v;
  }, 2);
  await commitWithAudit("(all)", "backup-all", { tripCount: result.length }, () => {});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  a.download = `trips-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  if (btn2) { btn2.disabled = false; btn2.textContent = "💾 匯出全部行程備份"; }
}

async function importTripAsNew() {
  if (!adminCanEdit || !currentUser?.uid) return;
  const input = document.createElement("input");
  input.type = "file"; input.accept = "application/json,.json";
  input.onchange = async () => {
    const file = input.files?.[0]; if (!file) return;
    try {
      const payload = JSON.parse(await file.text());
      const source = payload.trip || payload;
      if (!source || typeof source.name !== "string" || !Array.isArray(payload.days)) throw new Error("JSON 格式不正確");
      const newTripRef = doc(collection(db, "trips"));
      const ownerUid = currentUser.uid;
      const members = [{ id: "member_" + ownerUid.slice(0, 12), name: "匯入者", permission: "owner", uid: ownerUid, uids: [ownerUid] }];
      const access = { [ownerUid]: "owner" };
      const cleanTrip = { name: source.name.slice(0, 200), members, ownerUid, access, authModelVersion: 2, createdAt: serverTimestamp(), importedAt: serverTimestamp(), importedFrom: detailCtx?.tripId || null };
      const batch = writeBatch(db); batch.set(newTripRef, cleanTrip);
      let count = 1;
      for (const day of payload.days) {
        const dayRef = day.id ? doc(newTripRef, "days", day.id) : doc(collection(newTripRef, "days"));
        const dayData = { ...day }; delete dayData.id; delete dayData.spots;
        batch.set(dayRef, dayData); count++;
        for (const spot of (day.spots || [])) {
          const spotRef = spot.id ? doc(dayRef, "spots", spot.id) : doc(collection(dayRef, "spots"));
          const spotData = { ...spot }; delete spotData.id; const wishes = Array.isArray(spotData.wishes) ? spotData.wishes : []; delete spotData.wishes;
          batch.set(spotRef, spotData); count++;
          for (const wish of wishes) { const wr = wish.id ? doc(spotRef, "wishes", wish.id) : doc(collection(spotRef, "wishes")); const wd = { ...wish }; delete wd.id; wd.authorUid = ownerUid; batch.set(wr, wd); count++; }
        }
      }
      for (const expense of (payload.expenses || [])) { const er = expense.id ? doc(newTripRef, "expenses", expense.id) : doc(collection(newTripRef, "expenses")); const ed = { ...expense }; delete ed.id; ed.createdByUid = ownerUid; batch.set(er, ed); count++; }
      if (count > 450) throw new Error("匯入資料過多，請拆分後再匯入（單次限制 450 筆）");
      batch.set(doc(collection(db, "adminAuditLogs")), { adminUid: ownerUid, adminEmail: currentUser.email || null, tripId: newTripRef.id, action: "import", detail: { sourceTripId: detailCtx?.tripId || null, count }, createdAt: serverTimestamp() });
      await batch.commit();
      tripsCache.unshift({ id: newTripRef.id, ...cleanTrip });
      window.alert("已匯入為新行程，原成員 UID 已清除，匯入者為統籌人。");
      await showTripDetail(newTripRef.id);
    } catch (err) { console.error(err); window.alert("匯入失敗：" + (err.message || String(err))); }
  };
  input.click();
}

async function exportTrip() {
  const { tripId, trip } = detailCtx;
  const tree = await loadTripTree(tripId, true);
  const payload = { exportedAt: new Date().toISOString(), trip: { ...trip }, days: tree.days, expenses: tree.expenses };
  const json = JSON.stringify(payload, function (k, v) {
    const raw = this[k];
    return raw && typeof raw.toDate === "function" ? raw.toDate().toISOString() : v;
  }, 2);
  await commitWithAudit(tripId, "export", { days: tree.days.length, expenses: tree.expenses.length }, () => {});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  a.download = `trip-${tripId}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ------------------------------------------------------------
// 稽核紀錄檢視（最近 100 筆）
// ------------------------------------------------------------
async function showAuditLog() {
  const back = `<button id="admin-back-btn" class="u-margin-bottom-12px admin-secondary-btn">← 回到行程清單</button>`;
  render(`<div class="admin-card">${back}<p class="admin-muted">載入稽核紀錄中...</p></div>`);
  document.getElementById("admin-back-btn").onclick = () => showTripList(currentUser);
  try {
    const snap = await getDocs(query(collection(db, "adminAuditLogs"), orderBy("createdAt", "desc"), limit(100)));
    const logs = snap.docs.map((d) => d.data());
    render(`
      <div class="admin-card">
        ${back}
        <h1>稽核紀錄</h1>
        <p class="admin-muted">最近 ${logs.length} 筆管理員操作（只能新增、不能修改或刪除）。</p>
        <div class="admin-table-scroll"><table class="admin-table">
          <thead><tr><th scope="col">時間</th><th scope="col">管理員</th><th scope="col">動作</th><th scope="col">行程 ID</th><th scope="col">內容</th></tr></thead>
          <tbody>${logs.map((l) => `<tr><td data-label="時間">${fmtDate(l.createdAt)}</td><td data-label="管理員">${escapeHtml(l.adminEmail || l.adminUid || "")}</td><td data-label="動作">${escapeHtml(l.action || "")}</td><td data-label="行程 ID"><code>${escapeHtml(l.tripId || "")}</code></td><td data-label="內容" class="u-font-size-12px u-max-width-220px u-white-space-normal u-word-break-break-all">${escapeHtml(JSON.stringify(l.detail || {}))}</td></tr>`).join("")}</tbody>
        </table></div>
      </div>
    `);
    document.getElementById("admin-back-btn").onclick = () => showTripList(currentUser);
  } catch (err) {
    console.error(err);
    render(`<div class="admin-card">${back}<p class="admin-muted">載入失敗：${escapeHtml(err.message || String(err))}</p></div>`);
    document.getElementById("admin-back-btn").onclick = () => showTripList(currentUser);
  }
}

// ------------------------------------------------------------
// 詳細頁的按鈕事件（事件委派）
// ------------------------------------------------------------
async function onRootClick(e) {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const d = el.dataset;
  try {
    if (d.act === "audit") return await showAuditLog();
    if (d.act === "backup-all") return await exportAllTrips();
    if (d.act === "legacy-shortlink-delete") {
      if (!adminCanEdit) return;
      const input = document.getElementById("legacy-shortlink-code");
      const code = (input?.value || "").trim().toUpperCase();
      if (!/^[A-Z0-9]{6}$/.test(code)) return window.alert("請輸入 6 碼舊版代碼");
      if (!window.confirm(`確定要永久刪除舊版代碼「${code}」嗎？此動作無法復原。`)) return;
      await deleteKnownShortlink(code);
      input.value = "";
      return window.alert("已刪除舊版連結；若原本是邀請連結，其行程內鏡像也已一併刪除。");
    }
    if (d.act.startsWith("mem-")) return await onMemberAction(d);
    if (d.act === "invite-create") {
      if (!adminCanEdit || !detailCtx) return;
      const label = document.getElementById("admin-new-invite-label")?.value || "";
      const expiryRaw = document.getElementById("admin-new-invite-expiry")?.value || "";
      const expiry = expiryRaw ? parseAdminDatetimeLocal(expiryRaw) : null;
      if (expiryRaw && !expiry) return window.alert("到期時間格式不正確");
      const maxRaw = (document.getElementById("admin-new-invite-maxuses")?.value || "").trim();
      const maxUses = maxRaw ? Math.max(1, Math.min(10000, parseInt(maxRaw, 10) || 0)) : null;
      if (maxRaw && !maxUses) return window.alert("次數上限請輸入正整數");
      el.disabled = true;
      try {
        await createAdminInviteLink(detailCtx.tripId, { label, expiresAt: expiry, maxUses });
        await showTripDetail(detailCtx.tripId);
      } catch (err) {
        if (err?.message !== "CANCELLED") window.alert("建立邀請連結失敗：" + (err?.message || String(err)));
        el.disabled = false;
      }
      return;
    }
    if (!detailCtx) return;
    const { tripId, trip, tree } = detailCtx;
    if (d.act === "export") return await exportTrip();
    if (d.act === "import") return await importTripAsNew();
    if (d.act === "requests-purge") {
      if (!adminCanEdit) return;
      const all = d.scope === "all";
      if (!window.confirm(all ? "確定清除這個行程「全部」加入申請（含待審）嗎？不影響已加入的成員。" : "確定清除已結案（已核准／已拒絕）的加入申請嗎？不影響已加入的成員。")) return;
      if (!(await ensureRecentLogin("清除加入申請"))) return;
      try {
        const n = await purgeAdminAccessRequests(tripId, d.scope);
        window.alert(`已清除 ${n} 筆申請紀錄，並寫入稽核紀錄。`);
      } catch (err) {
        console.error(err);
        window.alert("清除失敗：" + (err.message || String(err)) + "\n請確認 Firestore Rules 已更新到 v21p5。");
        return;
      }
      await showTripDetail(tripId);
      return;
    }
    if (d.act === "invite-delete" || d.act === "invite-edit") {
      if (!adminCanEdit) return;
      const link = (detailCtx.inviteLinks || []).find(x => x.id === d.code);
      if (!link) return window.alert("找不到這組邀請連結，請重新整理。");
      if (d.act === "invite-delete") {
        const legacy = inviteCodeIsLegacy(d.code);
        const msg = legacy ? `確定永久刪除舊版 6 碼邀請連結「${d.code}」嗎？` : `確定要撤銷並永久刪除邀請連結「${d.code}」嗎？`;
        if (!window.confirm(msg + "\n刪除後網址立即失效，且無法恢復。")) return;
        await deleteAdminInviteLink(tripId, d.code);
      } else {
        const expiry = window.prompt("到期時間（YYYY-MM-DDTHH:mm，留空=永久）", adminDatetimeValue(link.expiresAt));
        if (expiry === null) return;
        const date = parseAdminDatetimeLocal(expiry.trim());
        if (expiry.trim() && !date) return window.alert("到期時間格式不正確");
        const maxRaw = window.prompt("次數上限（留空=無限制）", link.maxUses ? String(link.maxUses) : "");
        if (maxRaw === null) return;
        const maxUses = maxRaw.trim() ? Math.max(1, Math.min(10000, parseInt(maxRaw, 10) || 0)) : null;
        if (maxRaw.trim() && !maxUses) return window.alert("次數上限請輸入正整數");
        const label = window.prompt("連結用途／標籤（可留空）", link.label || "");
        if (label === null) return;
        await updateAdminInviteLink(tripId, d.code, { expiresAt: date, maxUses, label: label.trim().slice(0, 200), updatedAt: serverTimestamp() }, "invite-update", { expiresAt: date ? date.toISOString() : null, maxUses, label: label.trim().slice(0, 200) });
      }
      await showTripDetail(tripId);
      return;
    }
    if (d.act === "wishes") {
      el.disabled = true;
      el.textContent = "載入中...";
      const wishes = await loadWishes(tripId, d.day, d.spot);
      document.getElementById(`wishes-${d.spot}`).innerHTML = wishesHtml(wishes, d.day, d.spot);
      el.remove();
      return;
    }
    if (!adminCanEdit) return;

    const day = tree.days.find((x) => x.id === d.day);
    const spot = day?.spots.find((x) => x.id === d.spot);
    const dayRef = () => doc(db, "trips", tripId, "days", d.day);
    const spotRef = () => doc(db, "trips", tripId, "days", d.day, "spots", d.spot);

    if (d.act === "rename") {
      const input = window.prompt("新的行程名稱（1～200 字）", trip.name || "");
      if (input === null) return;
      const name = input.trim();
      if (!name || name.length > 200) return window.alert("名稱長度必須在 1～200 字之間");
      await commitWithAudit(tripId, "rename", { from: trip.name || "", to: name }, (b) => b.update(doc(db, "trips", tripId), { name }));
      trip.name = name;
    } else if (d.act === "spot-edit") {
      const title = window.prompt("景點名稱", spot?.title || "");
      if (title === null) return;
      const time = window.prompt("時間（可留空）", spot?.time || "");
      if (time === null) return;
      if (title.length > 500) return window.alert("名稱太長（上限 500 字）");
      await commitWithAudit(tripId, "spot-edit", { dayId: d.day, spotId: d.spot, fromTitle: spot?.title || "", toTitle: title.trim() }, (b) => b.update(spotRef(), { title: title.trim(), time: time.trim() }));
    } else if (d.act === "spot-del") {
      if (!window.confirm(`確定要刪除景點「${spot?.title || ""}」與它的所有留言嗎？此動作無法復原（建議先匯出 JSON）。`)) return;
      const wishes = await loadWishes(tripId, d.day, d.spot);
      if (wishes.length > 400) return window.alert("留言超過 400 則，請先個別刪除留言再刪景點");
      await commitWithAudit(tripId, "spot-delete", { dayId: d.day, spotId: d.spot, title: spot?.title || "", wishes: wishes.length }, (b) => {
        wishes.forEach((w) => b.delete(doc(db, "trips", tripId, "days", d.day, "spots", d.spot, "wishes", w.id)));
        b.delete(spotRef());
      });
    } else if (d.act === "wish-del") {
      if (!window.confirm("確定要刪除這則留言嗎？")) return;
      await commitWithAudit(tripId, "wish-delete", { dayId: d.day, spotId: d.spot, wishId: d.wish }, (b) => b.delete(doc(db, "trips", tripId, "days", d.day, "spots", d.spot, "wishes", d.wish)));
    } else if (d.act === "exp-del") {
      const exp = tree.expenses.find((x) => x.id === d.exp);
      if (!window.confirm(`確定要刪除記帳「${exp?.title || ""}」嗎？`)) return;
      await commitWithAudit(tripId, "expense-delete", { expenseId: d.exp, title: exp?.title || "", amountCents: exp?.amountCents ?? null }, (b) => b.delete(doc(db, "trips", tripId, "expenses", d.exp)));
    } else if (d.act === "block-edit" || d.act === "block-del") {
      const owner = d.spot ? spot : day;
      const blocks = [...(owner?.blocks || [])];
      const i = Number(d.idx);
      if (!blocks[i]) return;
      if (d.act === "block-edit") {
        const text = window.prompt("編輯文字內容", blocks[i].content || "");
        if (text === null) return;
        blocks[i] = { ...blocks[i], content: text };
      } else {
        if (!window.confirm("確定要移除這個內容區塊嗎？")) return;
        blocks.splice(i, 1);
      }
      await commitWithAudit(tripId, d.act, { dayId: d.day, spotId: d.spot || null, index: i }, (b) => b.update(d.spot ? spotRef() : dayRef(), { blocks }));
    } else if (d.act === "delete-trip" || d.act === "restore-trip") {
      if (!(await toggleTripDeleted(tripId))) return;
    } else {
      return;
    }
    await showTripDetail(tripId);
  } catch (err) {
    console.error(err);
    window.alert("操作失敗：" + (err.message || String(err)));
  }
}
root.addEventListener("click", onRootClick);

// ------------------------------------------------------------
// 行程軟刪除／還原（資料保留，只是一般使用者看不到）
// ------------------------------------------------------------
async function toggleTripDeleted(tripId) {
  const trip = tripsCache.find((t) => t.id === tripId);
  if (!trip || !adminCanEdit) return false;
  const nextLabel = trip.deleted === true ? "還原行程" : "刪除行程";
  if (!(await ensureRecentLogin(nextLabel))) return false;
  const next = trip.deleted !== true;
  const name = trip.name || tripId;
  const msg = next
    ? `確定要刪除行程「${name}」嗎？\n刪除後所有成員（含統籌人）都看不到這個行程，但資料會保留，之後可在「已刪除」分類還原。建議先匯出 JSON。`
    : `確定要還原行程「${name}」嗎？\n還原後原本的成員與權限照舊生效。`;
  if (!window.confirm(msg)) return false;
  let reason = "";
  if (next) {
    const input = window.prompt("刪除原因（選填）：", "");
    if (input === null) return false;
    reason = input.trim().slice(0, 300);
  }
  const upd = next
    ? { deleted: true, deletedAt: serverTimestamp(), deletedBy: currentUser?.uid || null, deletedReason: reason }
    : { deleted: false, deletedAt: null, deletedBy: currentUser?.uid || null, deletedReason: "" };
  try {
    await commitWithAudit(tripId, next ? "trip-delete" : "trip-restore", { reason }, (b) => b.update(doc(db, "trips", tripId), upd));
    Object.assign(trip, upd);
    return true;
  } catch (err) {
    console.error(err);
    window.alert("操作失敗：" + (err.message || String(err)));
    return false;
  }
}

// ------------------------------------------------------------
// 成員權限與 UID 編輯（需要 admins/{uid}.canManageMembers = true）
// ------------------------------------------------------------
let memberDraft = null;

function memberUidList(m) {
  let raw = m?.uids;
  if (typeof raw === "string") {
    try { const p = JSON.parse(raw); raw = Array.isArray(p) ? p : [raw]; } catch { raw = raw.trim() ? [raw] : []; }
  }
  const values = Array.isArray(raw) ? [...raw] : [];
  if (m?.uid && !values.includes(m.uid)) values.unshift(m.uid);
  return [...new Set(values.filter((u) => typeof u === "string" && u.trim()))];
}

async function openMemberEditor(tripId) {
  const trip = tripsCache.find((t) => t.id === tripId);
  const snap = await getDoc(doc(db, "trips", tripId));
  if (!trip || !snap.exists()) return window.alert("找不到這個行程");
  Object.assign(trip, snap.data());
  if (trip.authModelVersion !== 2 || !trip.access || !trip.ownerUid) {
    return window.alert("這是舊版行程（尚未完成身份銜接），請先由統籌人完成資料銜接，再用管理後台調整成員。");
  }
  memberDraft = {
    tripId, trip,
    // 儲存正規化快照，而不是直接保存 Firestore 原始 JSON。
    // 這可避免舊資料欄位順序／uid 與 uids 共存等格式差異造成誤判。
    origJson: JSON.stringify(canonicalMemberSnapshot(trip.members || [])),
    members: (trip.members || []).map((m) => ({ ...m, uids: memberUidList(m) })),
  };
  renderMemberEditor();
}

function renderMemberEditor() {
  const { trip, members } = memberDraft;
  render(`
    <div class="admin-card">
      <button class="u-margin-bottom-12px admin-secondary-btn" data-act="mem-cancel">← 取消，回到行程</button>
      <h1>編輯成員權限與 UID</h1>
      <p class="admin-muted">行程：${escapeHtml(trip.name || "")}。行程必須恰有一位統籌人，且統籌人至少綁定一個 UID；同一個 UID 只能屬於一位成員。選擇「統籌人」會自動把原統籌人降為可編輯。所有變更都會寫入稽核紀錄。</p>
      ${members.map((m, i) => `
        <div class="admin-day-block">
          <div class="u-align-items-center u-margin-bottom-8px admin-row-actions">
            <input data-act="mem-name" aria-label="成員姓名／暱稱" data-idx="${i}" value="${escapeHtml(m.name || "")}" placeholder="成員姓名／暱稱" class="u-flex-1 u-min-width-180px u-padding-8px-10px u-border-1px-solid-var-border-dce3dc u-border-radius-var-radius-input u-font-inherit">
            ${members.length > 1 ? btn("mem-del", "移除成員", { idx: i }, true) : ""}
          </div>
          <label class="admin-muted">權限
            <select data-act="mem-perm" aria-label="成員權限" data-idx="${i}" class="u-padding-6px u-border-radius-var-radius-input u-border-1px-solid-var-border-dce3dc u-font-inherit">
              ${["owner", "editor", "viewer"].map((p) => `<option value="${p}" ${m.permission === p ? "selected" : ""}>${permissionLabel(p)}</option>`).join("")}
            </select>
          </label>
          ${m.uids.length ? m.uids.map((u, j) => `<div class="u-margin-6px-0 admin-uid-box">${escapeHtml(u)}　${btn("mem-uid-del", "移除", { idx: i, pos: j }, true)}</div>`).join("") : `<p class="admin-muted">尚未綁定任何 UID</p>`}
          <div class="admin-row-actions">
            <input id="mem-uid-input-${i}" aria-label="要新增的 UID" placeholder="貼上要新增的 UID" class="u-flex-1 u-min-width-200px u-padding-8px-10px u-border-1px-solid-var-border-dce3dc u-border-radius-var-radius-input u-font-inherit">
            <button class="admin-secondary-btn" data-act="mem-uid-add" data-idx="${i}">新增 UID</button>
          </div>
        </div>
      `).join("")}
      <button class="admin-secondary-btn" data-act="mem-add">＋ 新增成員</button>
      <button class="admin-primary-btn" data-act="mem-save">儲存變更</button>
    </div>
  `);
  document.querySelectorAll('[data-act="mem-name"]').forEach((el) => {
    el.addEventListener("input", () => {
      const m = members[Number(el.dataset.idx)];
      if (m) m.name = el.value;
    });
  });
}

async function onMemberAction(d) {
  if (!adminCanManageMembers) return;
  if (d.act === "mem-edit") return detailCtx ? await openMemberEditor(detailCtx.tripId) : undefined;
  if (!memberDraft) return;
  const { tripId, trip, members } = memberDraft;
  if (d.act === "mem-cancel") { memberDraft = null; return await showTripDetail(tripId); }
  if (d.act === "mem-add") {
    if (members.length >= 100) return window.alert("單一行程最多 100 位成員");
    members.push({ id: newLocalId(), name: "", permission: "viewer", uids: [] });
    return renderMemberEditor();
  }
  if (d.act === "mem-del") {
    const idx = Number(d.idx);
    if (members.length <= 1) return window.alert("至少要保留一位成員");
    if (members[idx]?.permission === "owner") return window.alert("請先將統籌人改為其他成員後，再移除這位成員");
    members.splice(idx, 1);
    return renderMemberEditor();
  }
  if (d.act === "mem-uid-del") {
    members[Number(d.idx)].uids.splice(Number(d.pos), 1);
    return renderMemberEditor();
  }
  if (d.act === "mem-uid-add") {
    const uid = (document.getElementById(`mem-uid-input-${d.idx}`)?.value || "").trim();
    if (!/^[A-Za-z0-9:_.-]{6,128}$/.test(uid)) return window.alert("UID 格式看起來不對（只允許英數與 : _ . -，長度 6～128）");
    const dup = members.find((x) => x.uids.includes(uid));
    if (dup) return window.alert(`這個 UID 已經綁定在「${dup.name || "（未命名）"}」身上`);
    members[Number(d.idx)].uids.push(uid);
    return renderMemberEditor();
  }
  if (d.act === "mem-save") {
    if (!(await ensureRecentLogin("更新成員權限與 UID"))) return;
    const blankName = members.find((m) => !String(m.name || "").trim());
    if (blankName) return window.alert("每位成員都需要填寫名稱");
    const duplicateIds = new Set();
    for (const m of members) { if (duplicateIds.has(m.id)) return window.alert("成員 ID 發生重複，請取消後重新開啟編輯頁面"); duplicateIds.add(m.id); }
    const owners = members.filter((m) => m.permission === "owner");
    if (owners.length !== 1) return window.alert("行程必須恰有一位統籌人");
    if (!owners[0].uids.length) return window.alert("統籌人至少要綁定一個 UID");
    const ownerUid = owners[0].uids.includes(trip.ownerUid) ? trip.ownerUid : owners[0].uids[0];
    const access = {};
    members.forEach((m) => m.uids.forEach((u) => { access[u] = m.permission; }));

    const orig = JSON.parse(memberDraft.origJson);
    const changes = members.map((m) => {
      const o = orig.find((x) => x.id === m.id) || {};
      const ou = memberUidList(o);
      return { name: m.name || "", memberId: m.id, nameFrom: o.name || "", nameTo: m.name || "", from: o.permission || null, to: m.permission, added: m.uids.filter((u) => !ou.includes(u)), removed: ou.filter((u) => !m.uids.includes(u)) };
    }).filter((c) => c.from !== c.to || c.added.length || c.removed.length || c.nameFrom !== c.nameTo);
    if (!changes.length) return window.alert("沒有任何變更");

    const ownerChanged = ownerUid !== trip.ownerUid;
    if (!window.confirm(`即將套用 ${changes.length} 位成員的變更${ownerChanged ? "，並且更換統籌人" : ""}。確定嗎？`)) return;

    const newMembers = members.map((m) => {
      const out = { ...m, uids: [...m.uids], uid: m.uids[0] || null };
      // 改名時記錄舊名，讓對不到 authorId/authorUid 的舊許願池留言也能顯示新名。
      const o = orig.find((x) => x.id === m.id);
      const previousNames = new Set((Array.isArray(m.previousNames) ? m.previousNames : [])
        .filter((n) => typeof n === "string" && n.trim()));
      if (o?.name && o.name.trim() && o.name.trim() !== m.name.trim()) previousNames.add(o.name.trim());
      previousNames.delete(m.name.trim());
      if (previousNames.size) out.previousNames = [...previousNames].slice(-10);
      else delete out.previousNames;
      return out;
    });
    const tripRef = doc(db, "trips", tripId);
    const auditRef = doc(collection(db, "adminAuditLogs"));
    try {
      await runTransaction(db, async (tx) => {
        const fresh = await tx.get(tripRef);
        if (!fresh.exists()) throw new Error("行程不存在，請重新整理後再操作");
        const latest = fresh.data() || {};
        if (!sameMemberSnapshot(latest.members || [], JSON.parse(memberDraft.origJson))) {
          throw new Error("MEMBERS_CONFLICT");
        }
        const latestOwners = (latest.members || []).filter((m) => m.permission === "owner");
        if (latestOwners.length !== 1) throw new Error("目前行程的統籌人資料已異常，請先檢查行程資料");
        tx.update(tripRef, { members: newMembers, access, ownerUid });
        tx.set(auditRef, {
          adminUid: currentUser?.uid || null,
          adminEmail: currentUser?.email || null,
          tripId,
          action: "members-update",
          detail: { changes, ownerChanged },
          createdAt: serverTimestamp(),
        });
      });
    } catch (err) {
      console.error("members-update transaction failed", err);
      if (err?.message === "MEMBERS_CONFLICT") {
        return window.alert("這個行程的成員資料剛剛被別人修改過，請取消後重新開啟編輯畫面再操作。");
      }
      return window.alert("儲存成員權限／UID 失敗：" + (err?.message || String(err)));
    }
    Object.assign(trip, { members: newMembers, access, ownerUid });
    memberDraft = null;
    await showTripDetail(tripId);
  }
}

root.addEventListener("change", (e) => {
  const el = e.target.closest('select[data-act="mem-perm"]');
  if (!el || !memberDraft || !adminCanManageMembers) return;
  const i = Number(el.dataset.idx);
  memberDraft.members[i].permission = el.value;
  if (el.value === "owner") {
    memberDraft.members.forEach((m, j) => { if (j !== i && m.permission === "owner") m.permission = "editor"; });
    renderMemberEditor();
  }
});

// ------------------------------------------------------------
// 進入點
// ------------------------------------------------------------
async function isAdminUser(uid) {
  const snap = await getDoc(doc(db, "admins", uid));
  return snap.exists() ? (snap.data() || {}) : null;
}

window.addEventListener("error", (event) => {
  console.error("[admin] unhandled error", event.error || event.message);
  const msg = event.error?.message || event.message || "未知錯誤";
  if (root) root.innerHTML = `<div class="admin-card"><h1>管理後台載入失敗</h1><p class="admin-muted">${escapeHtml(msg)}</p><p class="admin-muted">請重新整理頁面；若仍發生，請開啟瀏覽器主控台查看錯誤。</p></div>`;
});
window.addEventListener("unhandledrejection", (event) => {
  console.error("[admin] unhandled rejection", event.reason);
  const msg = event.reason?.message || String(event.reason || "未知錯誤");
  if (root) root.innerHTML = `<div class="admin-card"><h1>管理後台載入失敗</h1><p class="admin-muted">${escapeHtml(msg)}</p><p class="admin-muted">請重新整理頁面；若仍發生，請開啟瀏覽器主控台查看錯誤。</p></div>`;
});

render(`<div class="admin-card"><p class="admin-muted">載入中...</p></div>`);

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    renderSignedOut();
    return;
  }
  try {
    const ok = await isAdminUser(user.uid);
    if (ok) {
      adminCanEdit = ok.canEdit === true;
      adminCanManageMembers = ok.canManageMembers === true;
      lastSignInAt = Date.parse(user.metadata?.lastSignInTime || "") || Date.now();
      await renderDashboard(user);
    } else {
      renderNotAdmin(user);
    }
  } catch (err) {
    console.error(err);
    render(`
      <div class="admin-card">
        <h1>檢查管理員權限時發生錯誤</h1>
        <p class="admin-muted">${escapeHtml(err.message || String(err))}</p>
        <button id="admin-signout-btn" class="admin-secondary-btn">登出</button>
      </div>
    `);
    document.getElementById("admin-signout-btn").onclick = () => adminSignOut();
  }
});
