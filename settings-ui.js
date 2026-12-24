// 行程設定／外觀／選單／離線管理 UI（自 app.js 拆出，依賴注入）
export function createSettingsUi(deps) {
  const {
    DEFAULT_CUSTOM_PALETTE,
    LS_CUSTOM_PALETTE,
    PALETTE_FIELDS,
    SIZE_PRESETS,
    STYLE_PRESETS,
    THEME_PRESETS,
    applyAppearance,
    canViewContent,
    clearLocalOfflineData,
    closeModal,
    downloadTripForOffline,
    escapeHtml,
    getMyTrips,
    getOfflineDownloads,
    hideMyTrip,
    isOffline,
    isOwner,
    loadAppearance,
    loadCustomPalette,
    navigate,
    openConfirm,
    openModal,
    removeMyTrip,
    renderBackgroundSettingsModal,
    renderCurrencySettingsModal,
    renderManageMembersModal,
    renderNewTripModal,
    renderShareTripModal,
    saveAppearance,
    saveCustomPalette,
    setManualOffline,
    state,
    sync,
    syncNow,
    toast,
    updateSyncBadge,
    withTimeout,
  } = deps;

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
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">這些設定只會套用在這台裝置／瀏覽器上，不會影響同行人看到的樣子。</p>

    <div class="form-row">
      <label>風格</label>
      <div class="style-swatch-grid" id="style-swatch-grid" role="group" aria-label="風格選擇">
        ${STYLE_PRESETS.map((s) => `
          <button type="button" class="style-swatch-btn ${current.styleId === s.id ? "active" : ""}" data-style-option="${escapeHtml(s.id)}" aria-pressed="${current.styleId === s.id}">
            <span class="style-swatch sw-${escapeHtml(s.id)}" aria-hidden="true">${escapeHtml(s.icon)}</span>
            <span>${escapeHtml(s.name)}</span>
          </button>
        `).join("")}
      </div>
    </div>

    <div class="form-row">
      <label>色彩主題</label>
      <div class="theme-swatch-grid" id="theme-swatch-grid">
        ${THEME_PRESETS.map((t) => `
          <button class="theme-swatch ${current.themeId === t.id ? "active" : ""}" data-theme="${escapeHtml(t.id)}">
            <span class="theme-swatch-dot${t.id === "custom" ? " theme-swatch-dot-custom" : ""}" data-c1="${escapeHtml(t.c1 || "")}" data-c2="${escapeHtml(t.c2 || "")}"></span>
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
        <div class="u-margin-top-12px u-justify-content-flex-start u-gap-8px form-actions">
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

  document.querySelectorAll("#style-swatch-grid .style-swatch-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyAndSave({ styleId: btn.dataset.styleOption });
      document.querySelectorAll("#style-swatch-grid .style-swatch-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
        b.setAttribute("aria-pressed", String(b === btn));
      });
    });
  });
  document.querySelectorAll(".theme-swatch-dot[data-c1]").forEach((dot) => {
    if (dot.dataset.c1) dot.style.background = `linear-gradient(135deg,${dot.dataset.c1} 50%,${dot.dataset.c2} 50%)`;
  });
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
    saveAppearance({ themeId: "auto", sizeId: "md", styleId: "minimal" });
    applyAppearance({ themeId: "auto", sizeId: "md", styleId: "minimal" });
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
    list.innerHTML = `<li class="u-color-var-text-muted u-cursor-default">還沒有任何行程</li>`;
  } else {
    list.innerHTML = trips.map((t) => `
      <li class="${t.id === state.tripId ? "active" : ""}" data-tripid="${escapeHtml(t.id)}">
        <span class="u-overflow-hidden u-text-overflow-ellipsis u-white-space-nowrap">${escapeHtml(t.name)}</span>
        <span class="u-font-size-14px icon-btn remove-trip-btn" data-tripid="${escapeHtml(t.id)}" title="從清單移除">✕</span>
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
      ${sync.failedCount> 0 ? `<button class="secondary-btn full-width" id="offline-clear-failed">我知道了，清除警示</button>` : ""}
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

  return { closeMenu, renderTripMenu };
}
