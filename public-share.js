// 行程唯讀分享（公開快照）純邏輯：token 產生、快照組裝、唯讀頁 HTML。
// 快照只保留公開欄位（標題／天數／景點／時間／備註），記帳、成員、email、
// access、預算等一律不進快照。Firestore 端存 publicTrips/{token}，
// Rules 僅允許依 token 讀單一文件（不開放 list），僅統籌人可寫／刪。

export const PUBLIC_TOKEN_LENGTH = 32;
const TOKEN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

// 32 字元隨機 token（約 185 bits），用 crypto.getRandomValues；可注入 random 供測試。
export function genPublicToken(randomValues) {
  const bytes = new Uint8Array(PUBLIC_TOKEN_LENGTH);
  if (typeof randomValues === "function") randomValues(bytes);
  else if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = "";
  for (const b of bytes) out += TOKEN_ALPHABET[b % TOKEN_ALPHABET.length];
  return out;
}

export function isPublicToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9]{24,64}$/.test(value);
}

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const strOrNull = (v, max) => str(v, max) || null;

// 內容區塊只取文字段落當備註；圖片／表格不進公開快照（避免外流私人照片連結）。
export function blocksToNote(blocks) {
  if (!Array.isArray(blocks)) return "";
  return blocks
    .filter((b) => b && b.type === "text" && typeof b.content === "string")
    .map((b) => b.content.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 5000);
}

function publicSpot(spot) {
  const s = spot || {};
  return {
    title: str(s.title, 500),
    time: str(s.time, 30),
    placeName: strOrNull(s.placeName, 300),
    placeAddress: strOrNull(s.placeAddress, 500),
    mapUrl: strOrNull(s.mapUrl, 2000),
    note: blocksToNote(s.blocks),
  };
}

function publicDay(day) {
  const d = day || {};
  const spots = Array.isArray(d.spots) ? d.spots : [];
  return {
    title: str(d.title, 500),
    date: str(d.date, 30),
    note: blocksToNote(d.blocks),
    spots: spots.slice(0, 100).map(publicSpot),
  };
}

// trip: 行程文件（含 members/access/budget 等私人欄位，只取 name）
// daysWithSpots: [{...day, spots:[...]}] 已依 order 排序
export function buildPublicSnapshot({ tripId, ownerUid, trip, daysWithSpots }) {
  const days = Array.isArray(daysWithSpots) ? daysWithSpots : [];
  return {
    type: "publicTrip",
    tripId: str(tripId, 128),
    ownerUid: str(ownerUid, 128),
    title: str(trip?.name, 200) || "旅行行程",
    days: days.slice(0, 60).map(publicDay),
  };
}

export function publicShareUrl(token, origin, pathname) {
  return `${origin}${pathname}?openExternalBrowser=1#/public/${token}`;
}

// 唯讀頁 HTML（純字串組裝，escapeHtml 由呼叫端注入；天數切換用 data-day 委派）
export function renderPublicTripHtml(snapshot, escapeHtml, selectedDay = 0) {
  const days = Array.isArray(snapshot?.days) ? snapshot.days : [];
  const idx = Math.min(Math.max(selectedDay, 0), Math.max(days.length - 1, 0));
  const day = days[idx];
  const chips = days.map((d, i) => `
    <button type="button" class="day-chip public-day-chip${i === idx ? " active" : ""}" data-day="${i}">
      DAY ${i + 1}${d.date ? `・${escapeHtml(d.date)}` : ""}
    </button>`).join("");
  const spots = day && day.spots.length ? day.spots.map((s) => `
    <article class="card public-spot-card">
      <div class="public-spot-head">
        ${s.time ? `<span class="public-spot-time">${escapeHtml(s.time)}</span>` : ""}
        <strong>${escapeHtml(s.title || s.placeName || "（未命名景點）")}</strong>
      </div>
      ${s.placeName && s.placeName !== s.title ? `<p class="public-spot-place">📍 ${escapeHtml(s.placeName)}</p>` : ""}
      ${s.placeAddress ? `<p class="public-spot-place">${escapeHtml(s.placeAddress)}</p>` : ""}
      ${s.note ? `<p class="public-spot-note">${escapeHtml(s.note)}</p>` : ""}
      ${s.mapUrl && /^https?:\/\//i.test(s.mapUrl) ? `<a class="public-spot-map" href="${escapeHtml(s.mapUrl)}" target="_blank" rel="noopener noreferrer">在地圖上查看</a>` : ""}
    </article>`).join("") : `<p class="empty-hint">這一天還沒有安排景點。</p>`;
  return `
  <section class="public-trip">
    <div class="public-trip-banner">👀 唯讀分享・只能查看，不能編輯</div>
    <h2 class="public-trip-title">${escapeHtml(snapshot?.title || "旅行行程")}</h2>
    ${days.length ? `<div class="day-chip-row" role="tablist" aria-label="選擇天數">${chips}</div>` : `<p class="empty-hint">這個行程還沒有天數安排。</p>`}
    ${day ? `
      <h3 class="public-day-title">${escapeHtml(day.title || `DAY ${idx + 1}`)}${day.date ? `（${escapeHtml(day.date)}）` : ""}</h3>
      ${day.note ? `<p class="public-spot-note">${escapeHtml(day.note)}</p>` : ""}
      <div class="public-spot-list">${spots}</div>` : ""}
  </section>`;
}
