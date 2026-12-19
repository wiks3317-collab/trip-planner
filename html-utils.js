// 共用 HTML／媒體網址安全工具。僅處理顯示層，不改動資料庫內容。
// URL 路由參數可能由使用者手動修改；遇到不完整的百分比編碼時，
// 保留原字串交由後續流程判定，避免 URIError 讓整個路由中斷。
export function safeDecodeURIComponent(value) {
  const raw = String(value ?? "");
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// 僅允許 HTTP(S) 網址；相對網址以目前網站為基準。拒絕 javascript:、data: 等協定。
export function safeHttpUrl(value, baseUrl = globalThis.location?.href || "https://localhost/") {
  const raw = String(value ?? "").trim();
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return "";
  try {
    const parsed = new URL(raw, baseUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : "";
  } catch {
    return "";
  }
}

// 僅允許一般網頁圖片及常見點陣圖 Data URL；拒絕 script:、SVG Data URL 等非必要協定。
export function safeMediaUrl(value) {
  const raw = String(value ?? "").trim();
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return "";
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/]+=*$/i.test(raw)) return raw;
  return safeHttpUrl(raw);
}

// 將已驗證的 URL 轉成 CSS 可用的雙引號字串；無效網址回傳 none。
export function cssImageUrl(value) {
  const safe = safeMediaUrl(value);
  return safe ? `url(${JSON.stringify(safe)})` : "none";
}
