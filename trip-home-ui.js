// 行程主頁 UI（自 app.js 拆出，依賴注入）
export function createTripHomeUi(deps) {
  const {
    attachRequestAccessHandler,
    buildSegments,
    canEditItinerary,
    deleteDay,
    enableDragReorder,
    ensureCacheComplete,
    ensureTravelTimes,
    escapeHtml,
    moveSpot,
    navigate,
    openConfirm,
    openFlightModal,
    openSegmentModeModal,
    openTravelSettingsModal,
    renderAddSpotModal,
    renderContentBlocks,
    renderDaySelector,
    renderEditDayMetaModal,
    reorderSpotsByDrag,
    segId,
    state,
    toast,
    travelFailed,
    travelNeedsBetaNote,
    travelRowHtml,
    updateDayBlocks,
  } = deps;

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
  if (points.length> 2) params.set("waypoints", points.slice(1, -1).join("|"));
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
    ${!canEditItinerary() ? `<div class="u-display-flex u-flex-wrap-wrap u-gap-8px u-align-items-center u-justify-content-space-between readonly-banner"><span>你目前是唯讀身份，可以瀏覽行程與記帳內容，並在許願池留言，但無法新增或編輯行程內容與記帳。</span><button class="secondary-btn small-btn" id="request-edit-access-btn">申請編輯權限</button></div>` : ""}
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
      <div class="u-display-flex u-justify-content-space-between u-align-items-center">
        <div>
          <div class="u-font-weight-700 u-font-size-16px">${escapeHtml(day.title)}</div>
          ${day.date ? `<div class="u-color-var-text-muted u-font-size-13px u-margin-top-2px">${escapeHtml(day.date)}</div>` : ""}
        </div>
        ${canEditItinerary() ? `
          <div class="u-display-flex u-gap-6px">
            <button class="secondary-btn small-btn" id="edit-day-meta-btn">編輯</button>
            <button class="danger-btn small-btn" id="delete-day-btn">刪除本日</button>
          </div>` : ""}
      </div>
      <div id="day-blocks" class="u-margin-top-12px"></div>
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

  return { renderTripHome };
}
