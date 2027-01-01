// 交通時間 UI：路段計算、交通列渲染、方式/航班/設定 modal、拖曳排序、天數選擇器。
// 自 app.js 拆出，依賴由 app.js 注入。
import { escapeHtml } from "./html-utils.js?v=22p19";
import { placeToFields } from "./place-utils.js?v=22p19";
import {
  TRAVEL_ENABLED, TRAVEL_MODES, DAY_MODE_KEYS, SEGMENT_MODE_KEYS, BETA_MODES, BEST_WALK_MAX_SEC,
  validMode, endpointFor, directionsLink, transitWhen, computeRoute, computeBest,
  fmtDuration, fmtDistance, friendlyApiError, placeTextSearch, parseMapUrlCoords,
} from "./travel.js?v=22p19";

export function createTravelUi({ state, db, doc, writeBatch, toast, openModal, closeModal, canEditItinerary, isOffline, placeBias, renderAddDayModal, renderTripHome, selectDay, moveDay, updateDayMeta, updateSpotMeta }) {
// v21p13：景點之間的交通時間（Google Routes API）
//
// 資料：每天 day.showTravel（是否顯示）、day.travelMode（預設方式 DRIVE/WALK/TRANSIT）；
//       每個景點 spot.travelModeToNext（這一段自訂方式，空＝跟隨本日）、spot.travelToNext（算好的結果快取）。
// 只有「有編輯權限」的人會呼叫 API 並把結果存進 Firestore；唯讀成員只看已存的結果，不會產生費用。
// 快取以 key（方式＋兩端地點＋時間點）比對，景點順序、地點或方式一改，key 變了就會自動重算。
// ------------------------------------------------------------
const travelInflight = new Set();       // 正在計算的段落 id
const travelFailed = new Map();         // 段落 id → 失敗原因（本次開啟網頁期間不自動重試，避免重複計費）
const travelMem = new Map();            // 段落 id → 這次已算出的結果（寫入被拒絕時也不會重複呼叫 API）
const travelWrittenAt = new Map();      // 段落 id → 上次寫入快取的時間（限制頻率，避免寫入迴圈）

function segId(seg) { return seg.from.id + "|" + seg.key; }

// 本日預設交通方式：沒設定過就是「最佳方案」（飛機只能逐段手動設定，不能當整天預設）
function dayDefaultMode(day) {
  const m = validMode(day && day.travelMode);
  return m && m !== "FLIGHT" ? m : "BEST";
}

function buildSegments(day, spots) {
  const out = [];
  for (let i = 0; i < spots.length - 1; i++) {
    const from = spots[i], to = spots[i + 1];
    const fe = endpointFor(from), te = endpointFor(to);
    if (!fe || !te) { out.push(null); continue; }
    const mode = validMode(from.travelModeToNext) || dayDefaultMode(day);
    if (mode === "FLIGHT") {
      // 飛行時間 Google 沒有 API，由使用者手動填；只在「下一站沒變」時有效
      const mn = from.travelManualToNext;
      const manual = mn && mn.toId === to.id && mn.seconds > 0
        ? { seconds: mn.seconds, meters: 0, noRoute: false, manual: true, usedMode: "FLIGHT" } : null;
      out.push({ i, from, to, fe, te, mode, when: null, key: `FLIGHT|${to.id}`, cached: manual, approx: false });
      continue;
    }
    const when = mode === "TRANSIT" || mode === "BEST" ? transitWhen(day.date, from.time, to.time) : null;
    const whenKey = when ? (when.arrivalTime ? "a" + when.arrivalTime : "d" + when.departureTime) : "";
    const key = `${mode}|${fe.key}>${te.key}|${whenKey}`;
    const cached = from.travelToNext && from.travelToNext.key === key ? from.travelToNext : null;
    out.push({ i, from, to, fe, te, mode, when, key, cached, approx: fe.approx || te.approx });
  }
  return out;
}

function travelResultOf(seg) { return seg.cached || travelMem.get(segId(seg)) || null; }

// 有任何一段「實際用到」走路／單車／機車 → 要顯示 Google 要求的測試版提醒
function travelNeedsBetaNote(segs) {
  return segs.some((seg) => {
    if (!seg) return false;
    const res = travelResultOf(seg);
    if (!res || res.noRoute) return false;
    return BETA_MODES.has(res.usedMode || seg.mode);
  });
}

function travelRowHtml(seg, canEdit) {
  const id = segId(seg);
  const res = travelResultOf(seg);
  const isBest = seg.mode === "BEST";
  let showMode = res && res.usedMode && TRAVEL_MODES[res.usedMode] ? res.usedMode : seg.mode;
  if (!TRAVEL_MODES[showMode]) showMode = seg.mode;
  const icon = isBest && showMode !== "BEST" ? TRAVEL_MODES.BEST.icon + TRAVEL_MODES[showMode].icon : TRAVEL_MODES[showMode].icon;
  const approxMark = seg.approx ? "≈ " : "";
  let text, retry = false, flightEmpty = false;
  if (res && res.noRoute) text = "查無路線";
  else if (res) text = `${approxMark}${fmtDuration(res.seconds)}${res.meters ? " · " + fmtDistance(res.meters) : ""}`;
  else if (seg.mode === "FLIGHT") { text = "點此設定飛行時間"; flightEmpty = true; }
  else if (travelFailed.has(id)) { text = `無法取得（${travelFailed.get(id)}）`; retry = true; }
  else if (canEdit && TRAVEL_ENABLED && !isOffline()) text = "計算中…";
  else text = "尚未計算";
  const tips = [];
  if (seg.approx) tips.push("有一端是用景點名稱搜尋的，位置可能不準；編輯景點並選擇「地點」可提高準確度");
  if (isBest && res && res.alts) {
    const parts = Object.keys(res.alts).map((k) => `${TRAVEL_MODES[k].label} ${res.alts[k] == null ? "無路線" : fmtDuration(res.alts[k])}`);
    tips.push("比較：" + parts.join("、"));
  }
  if (seg.mode === "FLIGHT") tips.push("飛行時間為手動輸入");
  const chipInner = `${icon} ${escapeHtml(text)}${canEdit ? " ▾" : ""}`;
  const attr = retry ? `data-seg-retry="${seg.i}"` : (seg.mode === "FLIGHT" ? `data-seg-flight="${seg.i}"` : `data-seg-mode="${seg.i}"`);
  return `
    <div class="travel-row" data-travel-seg="${seg.i}">
      ${canEdit
        ? `<button class="travel-chip${retry ? " travel-fail" : ""}" ${attr} title="${escapeHtml(tips.join("\n"))}">${chipInner}</button>`
        : `<span class="travel-chip static" title="${escapeHtml(tips.join("\n"))}">${chipInner}</span>`}
      ${retry && canEdit ? `<button class="travel-link-btn" data-seg-mode="${seg.i}">改方式</button>` : ""}
      <a class="travel-link" href="${escapeHtml(directionsLink(seg.fe, seg.te, showMode))}" target="_blank" rel="noopener">在地圖看路線 ↗</a>
    </div>`;
}

async function ensureTravelTimes(day, segs) {
  if (!TRAVEL_ENABLED || !canEditItinerary() || isOffline()) return;
  let anyFailed = false;
  for (const seg of segs) {
    if (!seg || seg.cached || seg.mode === "FLIGHT") continue;
    const id = segId(seg);
    if (travelInflight.has(id)) continue;
    const mem = travelMem.get(id);
    if (mem) {
      // 這次已算過、但快取欄位對不上（例如換了方式又換回來）：補寫一次，且 30 秒內最多一次
      if (Date.now() - (travelWrittenAt.get(id) || 0) > 30000) {
        travelWrittenAt.set(id, Date.now());
        writeTravelCache(day.id, seg, mem).catch(() => {});
      }
      continue;
    }
    if (travelFailed.has(id)) continue;
    travelInflight.add(id);
    try {
      const r = seg.mode === "BEST"
        ? await computeBest(seg.fe, seg.te, seg.when)
        : await computeRoute(seg.fe, seg.te, seg.mode, seg.when);
      const res = r
        ? { seconds: r.seconds, meters: r.meters, noRoute: false, usedMode: r.usedMode || seg.mode, alts: r.alts || null }
        : { seconds: null, meters: null, noRoute: true, usedMode: seg.mode, alts: null };
      travelMem.set(id, res);
      travelWrittenAt.set(id, Date.now());
      await writeTravelCache(day.id, seg, res);
    } catch (e) {
      travelFailed.set(id, friendlyApiError(e));
      anyFailed = true;
    } finally {
      travelInflight.delete(id);
    }
  }
  // 成功的結果會由 Firestore 快照觸發重繪；失敗不會寫入資料，要自己重繪才看得到「無法取得」
  if (anyFailed && state.currentDayId === day.id && state.tripSection === "itinerary") renderTripHome();
}
function writeTravelCache(dayId, seg, res) {
  return updateSpotMeta(dayId, seg.from.id, {
    travelToNext: {
      mode: seg.mode, key: seg.key, seconds: res.seconds, meters: res.meters, noRoute: !!res.noRoute,
      usedMode: res.usedMode || seg.mode, alts: res.alts || null, approx: !!seg.approx, at: Date.now(),
    },
  });
}

function openSegmentModeModal(dayId, segIndex) {
  const day = state.days.find((d) => d.id === dayId);
  const from = state.spots[segIndex], to = state.spots[segIndex + 1];
  if (!day || !from || !to) return;
  const cur = validMode(from.travelModeToNext);
  const dm = dayDefaultMode(day);
  const btn = (val, label, active, extra = "") => `<button class="${active ? "primary-btn" : "secondary-btn"}" ${extra} data-set-mode="${val}">${label}</button>`;
  openModal("這一段的交通方式", `
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">${escapeHtml(from.title)} → ${escapeHtml(to.title)}</p>
    <div class="mode-grid">
      ${SEGMENT_MODE_KEYS.map((k) => btn(k, `${TRAVEL_MODES[k].icon} ${TRAVEL_MODES[k].label}`, cur === k)).join("")}
    </div>
    ${btn("", `跟隨本日預設（${TRAVEL_MODES[dm].icon} ${TRAVEL_MODES[dm].label}）`, !cur, 'class="u-width-100 u-margin-top-8px"')}
    <p class="u-font-size-12px u-color-var-text-muted u-margin-10px-0-0">✨ 最佳方案：走路 ${BEST_WALK_MAX_SEC / 60} 分鐘內就用走路，否則比較開車與大眾運輸取最快的。🛵 騎機車只有部分國家／地區有資料。✈️ Google 沒有提供飛行時間，需要自己填。</p>
    <div class="form-actions"><button class="secondary-btn" id="seg-cancel">取消</button></div>
  `);
  document.getElementById("seg-cancel").onclick = closeModal;
  document.querySelectorAll("[data-set-mode]").forEach((b) => {
    b.addEventListener("click", async () => {
      const v = b.dataset.setMode || null;
      closeModal();
      if (v === "FLIGHT") return openFlightModal(dayId, segIndex);
      await updateSpotMeta(dayId, from.id, { travelModeToNext: v });
    });
  });
}

function openFlightModal(dayId, segIndex) {
  const from = state.spots[segIndex], to = state.spots[segIndex + 1];
  if (!from || !to) return;
  const mn = from.travelManualToNext && from.travelManualToNext.toId === to.id ? from.travelManualToNext.seconds : 0;
  const h = Math.floor(mn / 3600), m = Math.round((mn % 3600) / 60);
  openModal("✈️ 飛行時間", `
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">${escapeHtml(from.title)} → ${escapeHtml(to.title)}</p>
    <p class="u-font-size-12px u-color-var-text-muted">Google 地圖沒有提供飛行時間的資料，請自己填（可參考航班時刻）。</p>
    <div class="form-row">
      <label>時間</label>
      <div class="u-display-flex u-gap-8px u-align-items-center">
        <input type="number" id="flt-h" min="0" max="48" value="${h}" class="u-width-80px"> 小時
        <input type="number" id="flt-m" min="0" max="59" value="${m}" class="u-width-80px"> 分
      </div>
    </div>
    <div class="form-actions">
      <button class="secondary-btn" id="flt-other">改用其他方式</button>
      <button class="secondary-btn" id="flt-cancel">取消</button>
      <button class="primary-btn" id="flt-save">儲存</button>
    </div>
  `);
  document.getElementById("flt-cancel").onclick = closeModal;
  document.getElementById("flt-other").onclick = () => { closeModal(); openSegmentModeModal(dayId, segIndex); };
  document.getElementById("flt-save").onclick = async () => {
    const hh = Math.max(0, parseInt(document.getElementById("flt-h").value, 10) || 0);
    const mm = Math.max(0, parseInt(document.getElementById("flt-m").value, 10) || 0);
    const seconds = (hh * 60 + mm) * 60;
    if (seconds <= 0) return toast("請輸入飛行時間");
    closeModal();
    await updateSpotMeta(dayId, from.id, { travelModeToNext: "FLIGHT", travelManualToNext: { seconds, toId: to.id } });
  };
}

function openTravelSettingsModal(dayId) {
  const day = state.days.find((d) => d.id === dayId);
  if (!day) return;
  const dayMode = dayDefaultMode(day);
  const missing = () => state.spots.filter((s) => { const e = endpointFor(s); return !e || e.kind === "text"; });
  openModal("🧭 交通時間設定", `
    ${TRAVEL_ENABLED ? "" : `<div class="u-margin-bottom-12px readonly-banner">尚未設定 Google Maps API 金鑰（maps-config.js），目前只能顯示已存在的資料。設定方式請看 README-交通時間.md。</div>`}
    <div class="form-row">
      <label class="u-display-flex u-align-items-center u-gap-8px u-cursor-pointer u-color-var-text u-font-size-15px">
        <input type="checkbox" id="travel-show" ${day.showTravel ? "checked" : ""} class="u-width-18px u-height-18px"> 在景點之間顯示交通時間（只影響「${escapeHtml(day.title)}」這一天）
      </label>
    </div>
    <div class="form-row">
      <label>預設交通方式</label>
      <select id="travel-mode-select">
        ${DAY_MODE_KEYS.map((k) => `<option value="${k}"${k === dayMode ? " selected" : ""}>${TRAVEL_MODES[k].icon} ${TRAVEL_MODES[k].label}</option>`).join("")}
      </select>
      <p class="u-font-size-12px u-color-var-text-muted u-margin-6px-0-0">✨ 最佳方案：走路 ${BEST_WALK_MAX_SEC / 60} 分鐘內就用走路，否則比較開車與大眾運輸取最快的（每段最多呼叫 3 次 API）。每一段也可以單獨點交通時間改方式，包含飛機（需手動填時間）。大眾運輸會用景點的時間（需要本日有填日期）估算，未來的時間才會帶入。</p>
    </div>
    ${TRAVEL_ENABLED ? `
    <div class="form-row">
      <label>座標</label>
      <button class="secondary-btn full-width" id="travel-autofill-btn">📍 自動補齊本日景點座標（${missing().length} 個尚未指定地點）</button>
      <div id="travel-autofill-result" class="u-font-size-12px u-color-var-text-muted u-margin-top-6px u-white-space-pre-wrap"></div>
      <p class="u-font-size-12px u-color-var-text-muted u-margin-6px-0-0">會優先使用舊資料裡地圖「完整網址」的座標，其次用景點名稱搜尋。自動比對的結果請到各景點的「編輯」確認；沒指定地點的景點，交通時間會用名稱搜尋（標示 ≈）。</p>
    </div>` : ""}
    <div class="form-actions">
      <button class="secondary-btn" id="travel-cancel">取消</button>
      <button class="primary-btn" id="travel-save">儲存</button>
    </div>
  `);
  document.getElementById("travel-cancel").onclick = closeModal;
  document.getElementById("travel-save").onclick = async () => {
    const showTravel = document.getElementById("travel-show").checked;
    const travelMode = document.getElementById("travel-mode-select").value;
    closeModal();
    await updateDayMeta(dayId, { showTravel, travelMode });
  };
  const fillBtn = document.getElementById("travel-autofill-btn");
  if (fillBtn) fillBtn.onclick = () => autoFillCoords(dayId, fillBtn, document.getElementById("travel-autofill-result"));
}

// 備案 A：把本日還沒有座標的景點補齊（地圖長網址座標 → 名稱搜尋第一筆）
async function autoFillCoords(dayId, btn, outEl) {
  if (isOffline()) return toast("目前離線，這個操作需要網路連線");
  const targets = state.spots.filter((s) => typeof s.lat !== "number" || typeof s.lng !== "number");
  if (!targets.length) { outEl.textContent = "本日景點都已經有座標了。"; return; }
  btn.disabled = true;
  const bias = placeBias();
  const lines = [];
  let done = 0;
  for (const s of targets) {
    outEl.textContent = `處理中… ${done}/${targets.length}\n` + lines.join("\n");
    try {
      const fromUrl = parseMapUrlCoords(s.mapUrl);
      if (fromUrl) {
        await updateSpotMeta(dayId, s.id, placeToFields({ lat: fromUrl.lat, lng: fromUrl.lng, name: s.title, address: "", source: "url" }));
        lines.push(`✅ ${s.title}（取自地圖連結）`);
      } else {
        const r = await placeTextSearch(s.title, bias);
        if (r) {
          await updateSpotMeta(dayId, s.id, placeToFields({ ...r, source: "auto" }));
          lines.push(`✅ ${s.title} → ${r.name}${r.address ? "（" + r.address + "）" : ""}`);
        } else {
          lines.push(`❌ ${s.title}：找不到`);
        }
      }
    } catch (e) {
      lines.push(`❌ ${s.title}：${friendlyApiError(e)}`);
    }
    done++;
  }
  outEl.textContent = `完成 ${done}/${targets.length}\n` + lines.join("\n") + "\n\n請確認自動比對的結果是否正確（到各景點「編輯」可重新選擇）。";
  btn.disabled = false;
}

function dayIndexLabel(dayId) {
  const idx = state.days.findIndex((d) => d.id === dayId);
  return idx >= 0 ? idx + 1 : "?";
}

function enableDragReorder(container, itemSelector, onMove) {
  let dragged = null;
  container.querySelectorAll(itemSelector).forEach((item) => {
    item.draggable = true;
    item.addEventListener("dragstart", (e) => {
      dragged = item;
      item.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", item.dataset.dragIndex || "");
    });
    item.addEventListener("dragend", () => {
      item.classList.remove("dragging");
      dragged = null;
      container.querySelectorAll(itemSelector).forEach((el) => el.classList.remove("drag-over"));
    });
    item.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (dragged && dragged !== item) item.classList.add("drag-over");
      e.dataTransfer.dropEffect = "move";
    });
    item.addEventListener("dragleave", () => item.classList.remove("drag-over"));
    item.addEventListener("drop", (e) => {
      e.preventDefault();
      item.classList.remove("drag-over");
      if (!dragged || dragged === item) return;
      const from = Number(dragged.dataset.dragIndex);
      const to = Number(item.dataset.dragIndex);
      if (Number.isInteger(from) && Number.isInteger(to) && from !== to) onMove(from, to);
    });
  });
}

async function reorderDaysByDrag(from, to) {
  if (!canEditItinerary() || from === to) return;
  const ordered = [...state.days].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const [moved] = ordered.splice(from, 1);
  ordered.splice(to, 0, moved);
  const batchRef = writeBatch(db);
  ordered.forEach((d, i) => batchRef.update(doc(db, "trips", state.tripId, "days", d.id), { order: i }));
  await batchRef.commit();
  state.days = ordered.map((d, i) => ({ ...d, order: i }));
  if (document.querySelector("#modal-box .day-select-list")) renderDaySelectSheet();
}

async function reorderSpotsByDrag(dayId, from, to) {
  if (!canEditItinerary() || from === to) return;
  const ordered = [...state.spots].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const [moved] = ordered.splice(from, 1);
  ordered.splice(to, 0, moved);
  const batchRef = writeBatch(db);
  ordered.forEach((spot, i) => batchRef.update(doc(db, "trips", state.tripId, "days", dayId, "spots", spot.id), { order: i }));
  await batchRef.commit();
}

function renderDaySelector(container, day) {
  if (!state.days.length) {
    container.innerHTML = canEditItinerary()
      ? `<button class="day-selector-btn" id="day-selector-add-btn"><span class="day-selector-title">＋ 新增天數</span></button>`
      : "";
    const addBtn = document.getElementById("day-selector-add-btn");
    if (addBtn) addBtn.addEventListener("click", renderAddDayModal);
    return;
  }
  container.innerHTML = `
    <div class="day-chip-row">
      ${state.days.map((d, i) => `
        <button class="day-chip ${d.id === state.currentDayId ? "active" : ""}"
          data-day-chip="${escapeHtml(d.id)}">DAY ${d.dayNum ?? (i + 1)}</button>`).join("")}
      ${canEditItinerary() ? `<button class="day-chip day-chip-add" id="day-chip-add">＋</button>` : ""}
      <button class="day-chip day-chip-more" id="day-chip-more" title="排序／管理天數">⋯</button>
    </div>
  `;
  container.querySelectorAll("[data-day-chip]").forEach((btn) => {
    btn.addEventListener("click", () => selectDay(btn.dataset.dayChip));
  });
  const addBtn = document.getElementById("day-chip-add");
  if (addBtn) addBtn.addEventListener("click", renderAddDayModal);
  document.getElementById("day-chip-more").addEventListener("click", renderDaySelectSheet);
  const activeChip = container.querySelector(".day-chip.active");
  if (activeChip) activeChip.scrollIntoView({ block: "nearest", inline: "center" });
}

function renderDaySelectSheet() {
  const canEdit = canEditItinerary();
  openModal("選擇天數", `
    <div class="day-select-list">
      ${state.days.map((d, i) => `
        <div class="day-select-item ${d.id === state.currentDayId ? "active" : ""}" data-dayid="${escapeHtml(d.id)}" data-drag-index="${i}" title="可拖曳排序天數">
          ${canEdit ? `
            <div class="reorder-col">
              <button class="reorder-btn" data-move="up" data-idx="${i}" ${i === 0 ? "disabled" : ""}>▲</button>
              <button class="reorder-btn" data-move="down" data-idx="${i}" ${i === state.days.length - 1 ? "disabled" : ""}>▼</button>
            </div>
          ` : ""}
          <span class="day-select-num" data-nav="${escapeHtml(d.id)}">${d.dayNum ?? (i + 1)}</span>
          <span class="day-select-text" data-nav="${escapeHtml(d.id)}">
            <span class="day-select-title">${escapeHtml(d.title)}</span>
            ${d.date ? `<span class="day-select-date">${escapeHtml(d.date)}</span>` : ""}
          </span>
        </div>
      `).join("")}
    </div>
    ${canEdit ? `<button class="u-margin-top-10px secondary-btn full-width" id="sheet-add-day-btn">＋ 新增天數</button>` : ""}
  `);
  document.querySelectorAll("#modal-box [data-nav]").forEach((el) => {
    el.addEventListener("click", () => {
      closeModal();
      selectDay(el.dataset.nav);
    });
  });
  document.querySelectorAll("#modal-box .reorder-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = Number(btn.dataset.idx);
      const delta = btn.dataset.move === "up" ? -1 : 1;
      const next = idx + delta;
      if (next < 0 || next >= state.days.length) return;
      const before = [...state.days];
      [state.days[idx], state.days[next]] = [state.days[next], state.days[idx]];
      renderDaySelectSheet();
      const list = document.querySelector("#modal-box .day-select-list");
      if (list) list.insertAdjacentHTML("afterend",
        '<p class="hint" id="day-saving">💾 儲存排序中…</p>');
      document.querySelectorAll("#modal-box .reorder-btn").forEach((b) => { b.disabled = true; });
      Promise.resolve(moveDay(idx, delta, before)).finally(() => {
        const s = document.getElementById("day-saving");
        if (s) s.remove();
        if (document.querySelector("#modal-box .day-select-list")) renderDaySelectSheet();
      });
    });
  });
  const addBtn = document.getElementById("sheet-add-day-btn");
  if (addBtn) addBtn.addEventListener("click", () => { closeModal(); renderAddDayModal(); });
  if (canEdit) {
    enableDragReorder(document.querySelector("#modal-box .day-select-list"), ".day-select-item", reorderDaysByDrag);
  }
}


return { travelFailed, segId, buildSegments, travelNeedsBetaNote, travelRowHtml, ensureTravelTimes, openSegmentModeModal, openFlightModal, openTravelSettingsModal, enableDragReorder, reorderSpotsByDrag, renderDaySelector };
}
