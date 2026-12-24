// 登入／加入／歡迎／申請權限 UI（自 app.js 拆出，依賴注入）
export function createAuthUi(deps) {
  const {
    ACCESS_REQUEST_NAME_MAX,
    STRICT_TIMEOUT_MS,
    appSignOut,
    auth,
    clearLocalOfflineData,
    clearUnsub,
    closeMenu,
    closeModal,
    createEditAccessRequest,
    createTrip,
    currentUid,
    db,
    doc,
    escapeHtml,
    failMsg,
    getDoc,
    getMyTrips,
    googleSignIn,
    isOffline,
    listenerRegistry,
    myMember,
    navigate,
    newLocalId,
    openModal,
    rawSetDoc,
    route,
    serverTimestamp,
    state,
    sync,
    toast,
    withTimeout,
  } = deps;

// v21p18：「我的帳號」—— 顯示登入的 Google 帳號、登出；舊版匿名身份可在這裡綁定 Google。
function googleErrorMessage(err) {
  const code = err?.code || "";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return null; // 使用者自己關掉，不用提示
  if (code === "auth/popup-blocked") return "瀏覽器擋住了登入視窗，請允許此網站的彈出視窗後再試一次";
  if (code === "auth/unauthorized-domain") return "此網域尚未加入 Firebase 的「已授權網域」，請到 Firebase Authentication 設定新增";
  if (code === "auth/operation-not-allowed") return "Firebase 尚未啟用 Google 登入，請到 Authentication> Sign-in method 開啟";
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
    ? `<p class="u-font-size-13px u-margin-top-0">目前是<b>舊版匿名身份</b>（只存在這個瀏覽器）。建議綁定 Google 帳號：原本的行程與權限都會保留，之後換手機、換瀏覽器登入同一個 Google 帳號就能看到。</p>`
    : `<p class="u-font-size-14px u-margin-top-0">${escapeHtml(user.displayName || "")}<br><span class="u-color-var-text-muted u-font-size-13px">${escapeHtml(user.email || "")}</span></p>`;
  openModal("我的帳號", `
    ${who}
    ${prevUid && !anon ? `<p class="u-font-size-12px u-color-var-text-muted">這個 Google 帳號先前已在其他裝置使用過，所以已切換成該帳號。若舊的匿名身份（UID：<code class="u-word-break-break-all">${escapeHtml(prevUid)}</code>）原本有行程權限，請統籌人把這個 UID 加到你的成員資料裡。</p>` : ""}
    <details class="u-margin-8px-0"><summary class="u-font-size-12px u-color-var-text-muted u-cursor-pointer">我的 UID（統籌人需要手動綁定時才用得到）</summary>
      <div class="u-margin-top-6px form-row"><input type="text" id="device-uid-input" readonly value="${escapeHtml(uid)}"></div>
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
      <p class="u-color-var-text-muted">${intro}</p>
      <div class="u-text-align-left u-background-var-surface-muted u-border-radius-var-radius-md u-padding-12px-14px u-font-size-14px u-line-height-1-7 u-margin-14px-0">
        <b>目前是在 ${escapeHtml(inApp)} 的內建瀏覽器裡。</b><br>
        Google 不允許在這裡登入，請先改用手機瀏覽器開啟：<br>
        1. 點畫面角落的「⋯」或分享圖示<br>
        2. 選「用 Safari 開啟」或「以預設瀏覽器開啟」
      </div>
      <button class="primary-btn" id="copy-url-btn">複製連結</button>
      <div><button class="u-margin-top-14px secondary-btn small-btn" id="login-google-btn">仍要在這裡嘗試登入</button></div>`
    : `
      <p class="u-color-var-text-muted">${intro}</p>
      <button class="u-margin-top-12px primary-btn" id="login-google-btn">使用 Google 登入</button>`;
  root.innerHTML = `
    <div class="u-text-align-center u-padding-40px-20px u-max-width-420px u-margin-40px-auto card">
      <h3 class="u-margin-top-0">🏖️ 旅行行程規劃工具</h3>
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
    { localId: "m2", name: "", permission: "viewer" } // 新成員預設唯讀,
  ];

  function rowHtml(m, idx) {
    return `
      <div class="block-editor-row" data-row="${m.localId}">
        <input type="text" placeholder="成員姓名 / 暱稱" value="${escapeHtml(m.name)}" data-field="name" data-row="${m.localId}" class="u-flex-1 u-min-width-120px u-padding-8px u-border-1px-solid-var-border u-border-radius-var-radius-input">
        <select data-field="permission" data-row="${m.localId}" class="u-padding-8px u-border-1px-solid-var-border u-border-radius-var-radius-input">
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
      <button class="u-margin-top-4px secondary-btn small-btn" id="add-member-row-btn">＋ 新增成員</button>
    </div>
    <div class="form-actions">
      <button class="secondary-btn" id="new-trip-cancel">取消</button>
      <button class="primary-btn" id="new-trip-confirm">建立行程</button>
    </div>
  `);
  renderRows();
  document.getElementById("add-member-row-btn").addEventListener("click", () => {
    members.push({ localId: "m" + (members.length + 1) + "_" + Date.now(), name: "", permission: "viewer" });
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
    <div class="u-text-align-center u-padding-36px-20px card">
      <h3 class="u-margin-top-0">${viaInvite ? "👋" : "🔒"} 您尚未加入此行程</h3>
      <p class="u-color-var-text-muted">為保護成員名單與 UID，只有已加入的成員才能查看行程內容。</p>
      <div id="access-gate-body"></div>
    </div>
  `;

  const nameFormHtml = (note) => `
    ${note ? `<p class="u-margin-0-0-6px">${note}</p>` : ""}
    <p class="u-margin-0-0-4px u-color-var-text-muted u-font-size-13px">你是透過邀請連結進來的。請輸入你的名字或暱稱，送出申請後，統籌人核准就能加入。</p>
    <div class="u-display-flex u-gap-8px u-max-width-420px u-margin-12px-auto-0">
      <input type="text" id="request-name-input" maxlength="${ACCESS_REQUEST_NAME_MAX}" placeholder="你的名字或暱稱" autocomplete="nickname" class="u-flex-1 u-min-width-0 u-padding-10px u-border-1px-solid-var-border u-border-radius-var-radius-input">
      <button class="primary-btn" id="request-edit-access-btn">送出申請</button>
    </div>`;
  const noInviteHtml = (note) => `
    ${note ? `<p class="u-margin-0-0-6px">${note}</p>` : ""}
    <p class="u-margin-0 u-color-var-text-muted u-font-size-13px">加入行程需要統籌人給的邀請連結。收到連結後直接點開，或貼在這裡：</p>
    <button class="u-margin-top-12px secondary-btn" id="gate-join-btn">🔗 用邀請連結或代碼加入行程</button>`;

  const paint = (status, requestedName) => {
    if (seq !== accessGateSeq) return; // 已經換到別的畫面
    const body = document.getElementById("access-gate-body");
    if (!body) return;
    if (status === "pending") {
      body.innerHTML = `
        <p class="u-margin-0-0-6px u-font-size-16px">✅ 已送出申請${requestedName ? `（${escapeHtml(requestedName)}）` : ""}</p>
        <p class="u-margin-0 u-color-var-text-muted u-font-size-13px">等統籌人核准後，這個頁面會自動更新，不需要再按任何按鈕。你也可以直接通知統籌人到「管理成員與權限」審核。</p>`;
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
    <div class="u-text-align-center u-padding-36px-20px card">
      <h3 class="u-margin-top-0">🗑️ 此行程已被刪除</h3>
      <p class="u-color-var-text-muted">這個行程已被系統管理員刪除，無法再檢視或編輯。如果你認為這是誤刪，請聯絡系統管理員協助還原。</p>
    </div>
  `;
}

function renderTripDisabled() {
  const root = document.getElementById("app-root");
  root.innerHTML = `
    <div class="u-text-align-center u-padding-36px-20px card">
      <h3 class="u-margin-top-0">🚫 此行程已被系統管理員停用</h3>
      <p class="u-color-var-text-muted">暫時無法檢視或編輯此行程的內容（包含統籌人）。如果你認為這是誤判，請聯絡系統管理員。</p>
    </div>
  `;
}

  return { attachRequestAccessHandler, copyText, genShortCode, getShortlinkData, importSyncCode, permLabel, renderAccessGate, renderLoading, renderLoginGate, renderNewTripModal, renderTripDeleted, renderTripDisabled, renderWelcome, shortlinkErrorMessage };
}
