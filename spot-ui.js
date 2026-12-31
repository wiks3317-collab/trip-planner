// 天數/景點 UI：確認框、時間欄位、天數與景點 modal、內容區塊編輯、景點頁、願望編輯。
// 自 app.js 拆出，依賴由 app.js 注入。
import { escapeHtml, safeMediaUrl } from "./html-utils.js?v=22p10";
import { placeToFields, spotToPlace } from "./place-utils.js?v=22p10";
import { TRAVEL_ENABLED, mountPlacePicker } from "./travel.js?v=22p10";
import { resolveWishAuthorName } from "./member-name.js?v=22p10";

export function createSpotUi({ state, toast, openModal, closeModal, closeSpotPanel, navigate, canEditItinerary, isOwner, myMember, fmtDateTime, ensureCacheComplete, placeBias, resolveMapHref, spotMapViewHref, createDay, updateDayMeta, createSpot, updateSpotMeta, updateSpotBlocks, deleteSpot, copySpotToDay, moveSpotToDay, addWish, updateWish, deleteWish, loadMoreWishes }) {
function openConfirm(message, onConfirm) {
  openModal("請確認", `
    <p>${escapeHtml(message)}</p>
    <div class="form-actions">
      <button class="secondary-btn" id="confirm-cancel">取消</button>
      <button class="danger-btn" id="confirm-ok">確定刪除</button>
    </div>
  `);
  document.getElementById("confirm-cancel").onclick = closeModal;
  document.getElementById("confirm-ok").onclick = async () => {
    closeModal();
    await onConfirm();
  };
}

// v21p11：24 小時制時間欄位。瀏覽器內建的 <input type="time"> 會依手機語系顯示 AM/PM，
// 改用「時／分」兩個下拉選單，固定 00–23 時、00–59 分；時留「--」代表不填時間。
function timeFieldHtml(id, value) {
  const m = /^(\d{1,2}):(\d{2})/.exec(value || "");
  const hh = m ? String(parseInt(m[1], 10)).padStart(2, "0") : "";
  const mm = m ? m[2] : "00";
  const hourOpts = ['<option value="">--</option>']
    .concat(Array.from({ length: 24 }, (_, i) => {
      const v = String(i).padStart(2, "0");
      return `<option value="${v}"${v === hh ? " selected" : ""}>${v}</option>`;
    })).join("");
  const minVals = Array.from({ length: 12 }, (_, i) => i * 5);
  if (m && !minVals.includes(parseInt(mm, 10))) minVals.push(parseInt(mm, 10));
  minVals.sort((a, b) => a - b);
  const minOpts = minVals.map((i) => {
    const v = String(i).padStart(2, "0");
    return `<option value="${v}"${v === mm ? " selected" : ""}>${v}</option>`;
  }).join("");
  return `<div class="time-field" id="${id}"><select class="time-hh" aria-label="時">${hourOpts}</select><span class="time-colon">:</span><select class="time-mm" aria-label="分">${minOpts}</select></div>`;
}
function readTimeField(id) {
  const el = document.getElementById(id);
  if (!el) return "";
  const hh = el.querySelector(".time-hh").value;
  if (!hh) return "";
  return `${hh}:${el.querySelector(".time-mm").value}`;
}

// v21p11：新增天數時，自動帶入「目前最後一天的日期 + 1 天」（最後一天沒填日期就留空）
function nextDayDateDefault() {
  const last = state.days[state.days.length - 1];
  const m = last && /^(\d{4})-(\d{2})-(\d{2})$/.exec(last.date || "");
  if (!m) return "";
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + 1));
  return d.toISOString().slice(0, 10);
}

function renderAddDayModal() {
  openModal("新增天數", `
    <div class="form-row"><label>標題</label><input type="text" id="day-title" placeholder="例如：Day 1 抵達 &amp; 市區觀光"></div>
    <div class="form-row"><label>日期（選填）</label><input type="date" id="day-date" value="${nextDayDateDefault()}"></div>
    <div class="form-actions">
      <button class="secondary-btn" id="day-cancel">取消</button>
      <button class="primary-btn" id="day-confirm">新增</button>
    </div>
  `);
  document.getElementById("day-cancel").onclick = closeModal;
  document.getElementById("day-confirm").onclick = async () => {
    const title = document.getElementById("day-title").value.trim();
    const date = document.getElementById("day-date").value;
    if (!title) return toast("請輸入標題");
    closeModal();
    const id = await createDay(title, date);
    navigate(`#/trip/${state.tripId}/day/${id}`);
  };
}

function renderEditDayMetaModal(day) {
  openModal("編輯本日資訊", `
    <div class="form-row"><label>標題</label><input type="text" id="day-title" value="${escapeHtml(day.title)}"></div>
    <div class="form-row"><label>日期</label><input type="date" id="day-date" value="${escapeHtml(day.date || "")}"></div>
    <div class="form-row"><label>DAY 數字（可填 0、-1、+1，留空自動編號）</label><input type="text" id="day-num" value="${escapeHtml(day.dayNum ?? "")}" placeholder="自動"></div>
    <div class="form-actions">
      <button class="secondary-btn" id="day-cancel">取消</button>
      <button class="primary-btn" id="day-confirm">儲存</button>
    </div>
  `);
  document.getElementById("day-cancel").onclick = closeModal;
  document.getElementById("day-confirm").onclick = async () => {
    const title = document.getElementById("day-title").value.trim();
    const date = document.getElementById("day-date").value;
    if (!title) return toast("請輸入標題");
    const dayNum = document.getElementById("day-num").value.trim();
    await updateDayMeta(day.id, { title, date, dayNum: dayNum || null });
    closeModal();
  };
}

function renderAddSpotModal(dayId) {
  openModal("新增時段／景點", `
    <div class="form-row"><label>景點／活動名稱</label><input type="text" id="spot-title" placeholder="例如：淺草寺"></div>
    <div class="form-row"><label>時間（選填）</label>${timeFieldHtml("spot-time", "")}</div>
    ${TRAVEL_ENABLED ? `<div class="form-row"><label>地點（選填，用來計算交通時間與在地圖上查看）</label><div id="spot-place-picker"></div></div>` : ""}
    <div class="form-actions">
      <button class="secondary-btn" id="spot-cancel">取消</button>
      <button class="primary-btn" id="spot-confirm">新增</button>
    </div>
  `);
  const picker = TRAVEL_ENABLED
    ? mountPlacePicker(document.getElementById("spot-place-picker"), {
        bias: placeBias(),
        getTitle: () => document.getElementById("spot-title").value,
        onPick: (pl) => {
          const t = document.getElementById("spot-title");
          if (t && !t.value.trim()) t.value = pl.name;
        },
      })
    : null;
  document.getElementById("spot-cancel").onclick = closeModal;
  document.getElementById("spot-confirm").onclick = async () => {
    const place = picker ? picker.get() : null;
    const title = document.getElementById("spot-title").value.trim() || (place ? place.name : "");
    const time = readTimeField("spot-time");
    if (!title) return toast("請輸入名稱");
    closeModal();
    await createSpot(dayId, title, time, place);
  };
}


// ------------------------------------------------------------
// 內容區塊（文字 / 圖片 / 表格）— 母頁、子頁通用
// ------------------------------------------------------------
function renderBlockView(block) {
  if (block.type === "text") {
    return `<div class="block-text">${escapeHtml(block.content)}</div>`;
  }
  if (block.type === "image") {
    const imageUrl = safeMediaUrl(block.url);
    return imageUrl ? `<figure class="block-image"><img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(block.caption || "")}" loading="lazy" referrerpolicy="no-referrer">${block.caption ? `<figcaption>${escapeHtml(block.caption)}</figcaption>` : ""}</figure>` : `<div class="empty-hint">圖片網址無效或格式不支援</div>`;
  }
  if (block.type === "table") {
    const rows = block.rows || [];
    return `<div class="block-table"><table>${rows.map((row, ri) => `<tr>${row.map((c) => ri === 0 ? `<th>${escapeHtml(c)}</th>` : `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</table></div>`;
  }
  return "";
}

function renderContentBlocks(container, blocks, { editable, onChange }) {
  const list = blocks || [];
  container.innerHTML = `
    <div id="blocks-render"></div>
    ${editable ? `
      <div class="block-editor-row">
        <button class="secondary-btn small-btn" data-add="text">＋ 文字</button>
        <button class="secondary-btn small-btn" data-add="image">＋ 圖片連結</button>
        <button class="secondary-btn small-btn" data-add="table">＋ 表格</button>
      </div>` : ""}
  `;
  const renderEl = container.querySelector("#blocks-render");
  if (!list.length) {
    renderEl.innerHTML = editable ? "" : `<div class="u-padding-10px-0 empty-hint">尚無內容</div>`;
  } else {
    renderEl.innerHTML = list.map((b, i) => `
      <div class="content-block" data-idx="${i}">
        ${renderBlockView(b)}
        ${editable ? `
          <div class="block-controls">
            <button class="secondary-btn small-btn" data-act="up" data-idx="${i}" ${i === 0 ? "disabled" : ""}>↑</button>
            <button class="secondary-btn small-btn" data-act="down" data-idx="${i}" ${i === list.length - 1 ? "disabled" : ""}>↓</button>
            <button class="secondary-btn small-btn" data-act="edit" data-idx="${i}">編輯</button>
            <button class="danger-btn small-btn" data-act="del" data-idx="${i}">刪除</button>
          </div>` : ""}
      </div>
    `).join("");
  }

  if (!editable) return;

  container.querySelectorAll("[data-add]").forEach((btn) => {
    btn.addEventListener("click", () => renderBlockEditModal(btn.dataset.add, null, (newBlock) => {
      onChange([...(blocks || []), newBlock]);
    }));
  });
  renderEl.querySelectorAll("[data-act]").forEach((btn) => {
    const idx = Number(btn.dataset.idx);
    btn.addEventListener("click", () => {
      const arr = [...list];
      if (btn.dataset.act === "up" && idx > 0) {
        [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
        onChange(arr);
      } else if (btn.dataset.act === "down" && idx < arr.length - 1) {
        [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]];
        onChange(arr);
      } else if (btn.dataset.act === "del") {
        arr.splice(idx, 1);
        onChange(arr);
      } else if (btn.dataset.act === "edit") {
        renderBlockEditModal(arr[idx].type, arr[idx], (updated) => {
          arr[idx] = updated;
          onChange(arr);
        });
      }
    });
  });
}

function renderBlockEditModal(type, existing, onSave) {
  let bodyHtml = "";
  if (type === "text") {
    bodyHtml = `<div class="form-row"><textarea id="blk-text" placeholder="輸入文字說明...">${escapeHtml(existing?.content || "")}</textarea></div>`;
  } else if (type === "image") {
    bodyHtml = `
      <div class="form-row"><label>圖片網址</label><input type="text" id="blk-url" placeholder="https://..." value="${escapeHtml(existing?.url || "")}"></div>
      <div class="form-row"><label>圖片說明（選填）</label><input type="text" id="blk-caption" value="${escapeHtml(existing?.caption || "")}"></div>
      ${safeMediaUrl(existing?.url) ? `<img src="${escapeHtml(safeMediaUrl(existing.url))}" referrerpolicy="no-referrer" class="u-max-width-100 u-border-radius-var-radius-sm u-margin-bottom-8px">` : ""}
    `;
  } else if (type === "table") {
    const rows = existing?.rows || [["欄位1", "欄位2"], ["", ""]];
    bodyHtml = `
      <div class="form-row">
        <label>表格內容（第一列為標題列）</label>
        <div id="table-editor"></div>
        <div class="u-display-flex u-gap-6px u-margin-top-6px">
          <button class="secondary-btn small-btn" id="add-row-btn">＋ 新增列</button>
          <button class="secondary-btn small-btn" id="add-col-btn">＋ 新增欄</button>
        </div>
      </div>
    `;
    // 用閉包保存 rows 供下方渲染使用
    window.__tmpTableRows = rows.map((r) => [...r]);
  }

  openModal(existing ? "編輯區塊" : "新增區塊", `
    ${bodyHtml}
    <div class="form-actions">
      <button class="secondary-btn" id="blk-cancel">取消</button>
      <button class="primary-btn" id="blk-save">儲存</button>
    </div>
  `);

  if (type === "table") {
    const renderTableEditor = () => {
      const rows = window.__tmpTableRows;
      const editorEl = document.getElementById("table-editor");
      editorEl.innerHTML = `<table class="u-border-collapse-collapse u-width-100">${rows.map((row, ri) => `
        <tr>${row.map((cell, ci) => `<td class="u-border-1px-solid-var-border u-padding-2px"><input type="text" data-r="${ri}" data-c="${ci}" value="${escapeHtml(cell)}" class="u-width-100 u-border-none u-padding-6px u-font-size-13px"></td>`).join("")}
        <td><button class="u-font-size-13px icon-btn del-row-btn" data-r="${ri}">✕</button></td></tr>
      `).join("")}</table>`;
      editorEl.querySelectorAll("input").forEach((inp) => {
        inp.addEventListener("input", () => {
          rows[Number(inp.dataset.r)][Number(inp.dataset.c)] = inp.value;
        });
      });
      editorEl.querySelectorAll(".del-row-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (rows.length <= 1) return;
          rows.splice(Number(btn.dataset.r), 1);
          renderTableEditor();
        });
      });
    };
    renderTableEditor();
    document.getElementById("add-row-btn").addEventListener("click", () => {
      const cols = window.__tmpTableRows[0]?.length || 2;
      window.__tmpTableRows.push(new Array(cols).fill(""));
      renderTableEditor();
    });
    document.getElementById("add-col-btn").addEventListener("click", () => {
      window.__tmpTableRows.forEach((r) => r.push(""));
      renderTableEditor();
    });
  }

  document.getElementById("blk-cancel").onclick = closeModal;
  document.getElementById("blk-save").onclick = () => {
    let block;
    if (type === "text") {
      const content = document.getElementById("blk-text").value.trim();
      if (!content) return toast("請輸入文字內容");
      block = { type: "text", content };
    } else if (type === "image") {
      const url = document.getElementById("blk-url").value.trim();
      const caption = document.getElementById("blk-caption").value.trim();
      if (!url) return toast("請輸入圖片網址");
      block = { type: "image", url, caption };
    } else if (type === "table") {
      block = { type: "table", rows: window.__tmpTableRows.map((r) => [...r]) };
      delete window.__tmpTableRows;
    }
    closeModal();
    onSave(block);
  };
}


// ------------------------------------------------------------
// 景點詳細頁（含許願池）
// ------------------------------------------------------------
function renderSpotPage() {
  if (!state.currentSpot) return;
  const root = document.getElementById("spot-panel-content");
  const day = state.days.find((d) => d.id === state.currentDayId) || { title: "" };
  const spot = state.currentSpot;
  const canEdit = canEditItinerary();

  document.getElementById("spot-panel-header-title").textContent = spot.title;

  root.innerHTML = `
    <div class="breadcrumb">${escapeHtml(day.title)} › ${escapeHtml(spot.title)}</div>
    <div class="card">
      <div class="u-display-flex u-justify-content-space-between u-align-items-center">
        <div>
          <div class="u-font-weight-700 u-font-size-17px">${escapeHtml(spot.title)}</div>
          ${spot.time ? `<div class="u-color-var-text-muted u-font-size-13px u-margin-top-2px">🕒 ${escapeHtml(spot.time)}</div>` : ""}
        </div>
        ${canEdit ? `
          <div class="u-display-flex u-gap-6px u-flex-wrap-wrap u-justify-content-flex-end">
            <button class="secondary-btn small-btn" id="edit-spot-meta-btn">編輯</button>
            <button class="secondary-btn small-btn" id="copy-spot-meta-btn">📋 複製</button>
            <button class="secondary-btn small-btn" id="move-spot-meta-btn">🚚 搬移</button>
            <button class="danger-btn small-btn" id="delete-spot-btn">刪除</button>
          </div>` : ""}
      </div>
      ${(() => {
        const href = spotMapViewHref(spot);
        const hasPlace = typeof spot.lat === "number" && typeof spot.lng === "number";
        const placeLine = hasPlace && (spot.placeName || spot.placeAddress)
          ? `<div class="u-font-size-12px u-color-var-text-muted u-margin-top-6px">地點：${escapeHtml(spot.placeName || "")}${spot.placeAddress ? `（${escapeHtml(spot.placeAddress)}）` : ""}${spot.placeSource === "auto" && canEdit ? " · 自動比對，請按「編輯」確認是否正確" : ""}</div>`
          : "";
        return href ? `<a class="u-display-inline-flex u-align-items-center u-gap-4px u-margin-top-10px u-text-decoration-none secondary-btn small-btn" href="${escapeHtml(href)}" target="_blank" rel="noopener">📍 在 Google 地圖上查看</a>${placeLine}` : "";
      })()}
      <div id="spot-blocks" class="u-margin-top-12px"></div>
    </div>

    <div class="section-title">💭 許願池</div>
    <div class="card">
      <p class="u-color-var-text-muted u-font-size-13px u-margin-top-0">大家都可以在這裡留言，寫下想去的地方、想吃的東西，也可以貼圖片連結分享照片（不限權限）</p>
      <div class="u-display-flex u-flex-direction-column u-gap-6px form-row">
        <div class="u-display-flex u-gap-8px">
          <input type="text" id="wish-input" placeholder="想去...想吃..." class="u-flex-1">
          <button class="secondary-btn small-btn" id="wish-img-toggle" title="附上圖片連結">🖼️</button>
          <button class="secondary-btn small-btn" id="wish-map-toggle" title="附上地標">📍 地標</button>
          <button class="primary-btn" id="wish-submit">送出</button>
        </div>
        <input type="text" id="wish-image-input" placeholder="圖片網址（選填，貼上圖片連結）" class="u-display-none">
        <div id="wish-map-fields" class="u-display-none u-flex-direction-column u-gap-6px">
          <input type="text" id="wish-map-link-input" placeholder="Google 地圖連結（例如 https://maps.app.goo.gl/3yRm2VmBV6d4LFRN8）">
          <input type="text" id="wish-map-address-input" placeholder="地址／地點（沒填連結的話，會用這個關鍵字搜尋）">
        </div>
      </div>
      <div id="wish-list"></div>
    </div>
  `;

  renderContentBlocks(document.getElementById("spot-blocks"), spot.blocks || [], {
    editable: canEdit,
    onChange: (blocks) => updateSpotBlocks(day.id, spot.id, blocks, spot.blocksVersion || 0),
  });

  if (canEdit) {
    document.getElementById("edit-spot-meta-btn").addEventListener("click", () => renderEditSpotMetaModal(day.id, spot));
    document.getElementById("copy-spot-meta-btn").addEventListener("click", () => renderSpotDayPickerModal(day.id, spot, "copy"));
    document.getElementById("move-spot-meta-btn").addEventListener("click", () => renderSpotDayPickerModal(day.id, spot, "move"));
    document.getElementById("delete-spot-btn").addEventListener("click", () => {
      openConfirm(`確定要刪除「${escapeHtml(spot.title)}」嗎？`, async () => {
        if (!ensureCacheComplete("刪除景點")) return;
        await deleteSpot(day.id, spot.id);
        closeSpotPanel();
        toast("已刪除");
      });
    });
  }

  const wishListEl = document.getElementById("wish-list");
  if (state.wishesHasMore) {
    const moreBtn = document.createElement("button");
    moreBtn.className = "secondary-btn small-btn";
    moreBtn.style.marginTop = "10px";
    moreBtn.textContent = `載入更多留言（目前顯示 ${state.wishes.length} 則）`;
    moreBtn.addEventListener("click", () => loadMoreWishes());
    wishListEl.after(moreBtn);
  }
  if (!state.wishes.length) {
    wishListEl.innerHTML = `<div class="empty-hint">還沒有人許願，第一個留言看看吧！</div>`;
  } else {
    const my = myMember();
    wishListEl.innerHTML = state.wishes.map((w) => {
      const mapHref = resolveMapHref(w.mapUrl, w.mapAddress, null);
      return `
      <div class="wish-item" data-wishid="${escapeHtml(w.id)}">
        <div class="wish-author">${escapeHtml(resolveWishAuthorName(w, state.trip?.members))}</div>
        ${w.text ? `<div class="wish-text">${escapeHtml(w.text)}</div>` : ""}
        ${safeMediaUrl(w.imageUrl) ? `<div class="wish-image"><img src="${escapeHtml(safeMediaUrl(w.imageUrl))}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>` : ""}
        ${mapHref ? `<div class="wish-image"><a href="${escapeHtml(mapHref)}" target="_blank" rel="noopener" class="u-color-var-accent u-font-size-13px u-text-decoration-none">📍 在 Google 地圖上查看</a></div>` : ""}
        <div class="wish-time">${fmtDateTime(w.createdAt)}
          ${(my && (w.authorId === my.id || isOwner())) ? `<span class="u-color-var-accent u-cursor-pointer u-margin-left-8px edit-wish-btn" data-wishid="${escapeHtml(w.id)}">編輯</span><span class="u-color-var-danger u-cursor-pointer u-margin-left-8px del-wish-btn" data-wishid="${escapeHtml(w.id)}">刪除</span>` : ""}
        </div>
      </div>
    `;
    }).join("");
    wishListEl.querySelectorAll(".del-wish-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        openConfirm("確定要刪除這則留言嗎？", async () => {
          await deleteWish(day.id, spot.id, btn.dataset.wishid);
        });
      });
    });
    wishListEl.querySelectorAll(".edit-wish-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const wish = state.wishes.find((w) => w.id === btn.dataset.wishid);
        if (wish) renderEditWishModal(day.id, spot.id, wish);
      });
    });
  }

  document.getElementById("wish-img-toggle").addEventListener("click", () => {
    const el = document.getElementById("wish-image-input");
    const showing = el.style.display !== "none";
    el.style.display = showing ? "none" : "block";
    if (!showing) el.focus();
  });

  document.getElementById("wish-map-toggle").addEventListener("click", () => {
    const el = document.getElementById("wish-map-fields");
    const showing = el.style.display !== "none";
    el.style.display = showing ? "none" : "flex";
    if (!showing) document.getElementById("wish-map-link-input").focus();
  });

  const submitWish = async () => {
    const input = document.getElementById("wish-input");
    const imgInput = document.getElementById("wish-image-input");
    const mapLinkInput = document.getElementById("wish-map-link-input");
    const mapAddressInput = document.getElementById("wish-map-address-input");
    const text = input.value.trim();
    const imageUrl = imgInput.value.trim();
    const mapUrl = mapLinkInput.value.trim();
    const mapAddress = mapAddressInput.value.trim();
    if (!text && !imageUrl) return;
    input.value = "";
    imgInput.value = "";
    imgInput.style.display = "none";
    mapLinkInput.value = "";
    mapAddressInput.value = "";
    document.getElementById("wish-map-fields").style.display = "none";
    await addWish(day.id, spot.id, text, imageUrl, mapUrl, mapAddress);
  };
  document.getElementById("wish-submit").addEventListener("click", submitWish);
  document.getElementById("wish-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitWish();
  });
  document.getElementById("wish-image-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitWish();
  });
  document.getElementById("wish-map-link-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitWish();
  });
  document.getElementById("wish-map-address-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitWish();
  });
}

function renderEditWishModal(dayId, spotId, wish) {
  openModal("編輯留言", `
    <div class="form-row"><label>內容</label><textarea id="wish-edit-text" rows="3" placeholder="想去...想吃...">${escapeHtml(wish.text || "")}</textarea></div>
    <div class="form-row"><label>圖片網址（選填）</label><input type="text" id="wish-edit-image" value="${escapeHtml(wish.imageUrl || "")}" placeholder="https://..."></div>
    <div class="form-row"><label>Google 地圖連結（選填）</label><input type="text" id="wish-edit-map-link" value="${escapeHtml(wish.mapUrl || "")}" placeholder="例如 https://maps.app.goo.gl/3yRm2VmBV6d4LFRN8"></div>
    <div class="form-row"><label>地址／地點（選填，沒填連結時會用這個搜尋）</label><input type="text" id="wish-edit-map-address" value="${escapeHtml(wish.mapAddress || "")}" placeholder="例如：淺草寺"></div>
    <div class="form-actions">
      <button class="secondary-btn" id="wish-edit-cancel">取消</button>
      <button class="primary-btn" id="wish-edit-save">儲存</button>
    </div>
  `);
  document.getElementById("wish-edit-cancel").onclick = closeModal;
  document.getElementById("wish-edit-save").onclick = async () => {
    const text = document.getElementById("wish-edit-text").value.trim();
    const imageUrl = document.getElementById("wish-edit-image").value.trim();
    const mapUrl = document.getElementById("wish-edit-map-link").value.trim();
    const mapAddress = document.getElementById("wish-edit-map-address").value.trim();
    if (!text && !imageUrl) return toast("內容和圖片網址不能都空白");
    closeModal();
    await updateWish(dayId, spotId, wish.id, { text, imageUrl: imageUrl || null, mapUrl: mapUrl || null, mapAddress: mapAddress || null });
  };
}

function renderSpotDayPickerModal(sourceDayId, spot, mode) {
  const isMove = mode === "move";
  const otherDays = isMove ? state.days.filter((d) => d.id !== sourceDayId) : state.days;
  const sameDay = state.days.find((d) => d.id === sourceDayId);
  const dayRow = (d) => `
    <div class="u-cursor-pointer card spot-item" data-pick-dayid="${escapeHtml(d.id)}">
      <div class="u-flex-1 spot-title">${escapeHtml(d.title)}${d.date ? `<span class="u-color-var-text-muted u-font-weight-400 u-font-size-12-5px"> ・ ${escapeHtml(d.date)}</span>` : ""}</div>
      <div>›</div>
    </div>`;
  openModal(`${isMove ? "搬移" : "複製"}「${escapeHtml(spot.title)}」到...`, `
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">
      ${isMove
        ? "選一個天數，會把這個景點（含內容、地圖設定與許願池留言）搬過去，原本天數底下就不會再有這個景點。"
        : "選一個天數，會把這個景點（含內容與地圖設定）複製過去，原本的不會受影響；許願池留言不會一起複製。"}
    </p>
    <div class="u-display-flex u-flex-direction-column u-gap-8px u-max-height-50vh u-overflow-y-auto">
      ${otherDays.length ? otherDays.map(dayRow).join("") : `<div class="empty-hint">目前沒有其他天數可以${isMove ? "搬" : "複製"}過去</div>`}
      ${(!isMove && sameDay) ? `<div class="u-font-size-12px u-color-var-text-muted">同一天也可以複製一份（例如同一個地方要去兩次），照天數順序排在上面。</div>` : ""}
    </div>
    <div class="form-actions">
      <button class="secondary-btn" id="spot-daypicker-cancel">取消</button>
    </div>
  `);
  document.getElementById("spot-daypicker-cancel").onclick = closeModal;
  document.querySelectorAll("[data-pick-dayid]").forEach((el) => {
    el.addEventListener("click", async () => {
      const targetDayId = el.dataset.pickDayid;
      const targetDay = state.days.find((d) => d.id === targetDayId);
      closeModal();
      if (!ensureCacheComplete(isMove ? "搬移景點" : "複製景點")) return;
      if (isMove) {
        await moveSpotToDay(sourceDayId, spot, targetDayId);
        closeSpotPanel();
        toast(`已搬移到「${targetDay ? targetDay.title : ""}」`);
      } else {
        await copySpotToDay(spot, targetDayId);
        toast(`已複製到「${targetDay ? targetDay.title : ""}」`);
      }
    });
  });
}

function renderEditSpotMetaModal(dayId, spot) {
  openModal("編輯景點資訊", `
    <div class="form-row"><label>名稱</label><input type="text" id="spot-title" value="${escapeHtml(spot.title)}"></div>
    <div class="form-row"><label>時間</label>${timeFieldHtml("spot-time", spot.time || "")}</div>
    ${TRAVEL_ENABLED ? `<div class="form-row"><label>地點（用來計算交通時間，也是「在 Google 地圖上查看」的目的地）</label><div id="spot-place-picker"></div></div>` : ""}
    <div class="form-actions">
      <button class="secondary-btn" id="spot-cancel">取消</button>
      <button class="primary-btn" id="spot-confirm">儲存</button>
    </div>
  `);
  const picker = TRAVEL_ENABLED
    ? mountPlacePicker(document.getElementById("spot-place-picker"), {
        initial: spotToPlace(spot),
        bias: placeBias(),
        getTitle: () => document.getElementById("spot-title").value,
      })
    : null;
  document.getElementById("spot-cancel").onclick = closeModal;
  document.getElementById("spot-confirm").onclick = async () => {
    const title = document.getElementById("spot-title").value.trim();
    const time = readTimeField("spot-time");
    if (!title) return toast("請輸入名稱");
    const data = { title, time }; // 舊資料裡的 mapUrl 欄位不動（沒選地點時，「在 Google 地圖上查看」仍會沿用它）
    if (picker) Object.assign(data, placeToFields(picker.get())); // 沒開啟地圖功能時，不動既有的地點欄位
    await updateSpotMeta(dayId, spot.id, data);
    closeModal();
  };
}


// 記帳結算純計算已移至 expense-settlement.js，畫面與狀態仍由本檔管理。


return { openConfirm, renderAddDayModal, renderEditDayMetaModal, renderAddSpotModal, renderContentBlocks, renderSpotPage };
}
