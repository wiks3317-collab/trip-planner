// 外觀設定：主題預設、自訂色票、字體大小、行程背景圖。
// 自 app.js 拆出（原 510–625 行），行為不變。
import { cssImageUrl } from "./html-utils.js?v=21p54";

export const LS_APPEARANCE = "tp_appearance";
export const LS_CUSTOM_PALETTE = "tp_custom_palette";

// 6 風格（html[data-style]，token 移植自 LifeHub app.css 風格區塊，寫在 style.css 檔尾）。
// 預設 minimal＝原本的 Notion 外觀，舊使用者無感；風格與下方色彩主題並存：
// light/dark/跟隨系統吃風格色票，sepia/forest/ocean/dracula/custom 只換形狀。
export const STYLE_PRESETS = [
  { id: "cute", name: "可愛風", icon: "🎀" },
  { id: "tech", name: "科技風", icon: "🛰️" },
  { id: "literary", name: "文青風", icon: "🌿" },
  { id: "industrial", name: "工業風", icon: "🏭" },
  { id: "minimal", name: "極簡風", icon: "🗒️" },
  { id: "retro", name: "復古風", icon: "📻" },
];
export const DEFAULT_STYLE_ID = "minimal";
export function normalizeStyleId(id) {
  return STYLE_PRESETS.some((s) => s.id === id) ? id : DEFAULT_STYLE_ID;
}

// 色彩主題：預設淺／深色為 Notion 風格（實際色票寫在 style.css，這裡只放 id、名稱與預覽圓點用的兩個色）
export const THEME_PRESETS = [
  { id: "auto", name: "跟隨系統", c1: "#ffffff", c2: "#191919" },
  { id: "light", name: "淺色", c1: "#ffffff", c2: "#5645d4" },
  { id: "dark", name: "深色", c1: "#191919", c2: "#5645d4" },
  { id: "sepia", name: "護眼米黃", c1: "#f1e8d4", c2: "#a8652a" },
  { id: "forest", name: "森林綠", c1: "#eaf2ec", c2: "#2f855a" },
  { id: "ocean", name: "深海藍", c1: "#16222b", c2: "#2bb3d9" },
  { id: "dracula", name: "紫夜", c1: "#23232e", c2: "#8e6fd8" },
  { id: "custom", name: "自訂", c1: "", c2: "" },
];

// 自訂色盤可調整的欄位（key 對應 CSS 變數）
export const PALETTE_FIELDS = [
  { key: "bg", cssVar: "--bg", label: "頁面背景" },
  { key: "card", cssVar: "--card-bg", label: "卡片背景" },
  { key: "surface", cssVar: "--surface-muted", label: "淡色底" },
  { key: "text", cssVar: "--text", label: "文字" },
  { key: "muted", cssVar: "--text-muted", label: "次要文字" },
  { key: "border", cssVar: "--border", label: "邊框" },
  { key: "primary", cssVar: "--primary", label: "主色（按鈕）" },
  { key: "onPrimary", cssVar: "--on-primary", label: "主色上的文字" },
  { key: "accent", cssVar: "--accent", label: "強調色" },
];
export const DEFAULT_CUSTOM_PALETTE = {
  bg: "#f6f5f4", card: "#ffffff", surface: "#fafaf9", text: "#37352f", muted: "#5d5b54",
  border: "#e5e3df", primary: "#5645d4", onPrimary: "#ffffff", accent: "#0075de",
};

export const SIZE_PRESETS = [
  { id: "sm", name: "小", px: "15px" },
  { id: "md", name: "中", px: "16px" },
  { id: "lg", name: "大", px: "18px" },
];

export function loadAppearance() {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_APPEARANCE) || "{}");
    // 舊版（v21p11 以前）的主題 id 是另一套（海洋藍、薄暮紫…），沒有 v:2 標記就一律回到「跟隨系統」
    const themeOk = saved.v === 2 && THEME_PRESETS.some((t) => t.id === saved.themeId);
    return { v: 2, themeId: themeOk ? saved.themeId : "auto", sizeId: saved.sizeId || "md", styleId: normalizeStyleId(saved.styleId) };
  } catch {
    return { v: 2, themeId: "auto", sizeId: "md", styleId: DEFAULT_STYLE_ID };
  }
}
export function saveAppearance(settings) {
  localStorage.setItem(LS_APPEARANCE, JSON.stringify({ v: 2, themeId: settings.themeId, sizeId: settings.sizeId, styleId: normalizeStyleId(settings.styleId) }));
}
export function loadCustomPalette() {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_CUSTOM_PALETTE) || "null");
    if (saved && typeof saved === "object") {
      const out = { ...DEFAULT_CUSTOM_PALETTE };
      PALETTE_FIELDS.forEach((f) => { if (/^#[0-9a-fA-F]{6}$/.test(saved[f.key] || "")) out[f.key] = saved[f.key]; });
      return out;
    }
  } catch { /* 讀不到就用預設 */ }
  return { ...DEFAULT_CUSTOM_PALETTE };
}
export function saveCustomPalette(p) {
  try { localStorage.setItem(LS_CUSTOM_PALETTE, JSON.stringify(p)); } catch { /* 儲存失敗不影響畫面 */ }
}
// 依背景亮度決定原生元件（捲軸、日期選擇器…）要用淺色還是深色樣式
export function isDarkColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.2126 * (n >> 16 & 255) + 0.7152 * (n >> 8 & 255) + 0.0722 * (n & 255)) / 255;
  return lum < 0.5;
}
export function applyAppearance(settings) {
  const size = SIZE_PRESETS.find((s) => s.id === settings.sizeId) || SIZE_PRESETS[1];
  const html = document.documentElement;
  const root = html.style;
  // 先清掉上一次「自訂」寫進去的變數，再依主題重新套用
  PALETTE_FIELDS.forEach((f) => root.removeProperty(f.cssVar));
  root.removeProperty("color-scheme");
  html.dataset.style = normalizeStyleId(settings.styleId);
  if (settings.themeId === "auto") {
    delete html.dataset.theme;
  } else {
    html.dataset.theme = settings.themeId;
  }
  if (settings.themeId === "custom") {
    const p = loadCustomPalette();
    PALETTE_FIELDS.forEach((f) => root.setProperty(f.cssVar, p[f.key]));
    root.setProperty("color-scheme", isDarkColor(p.bg) ? "dark" : "light");
  }
  root.setProperty("--base-font-size", size.px);
  // 手機瀏覽器網址列顏色跟著背景走
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", getComputedStyle(html).getPropertyValue("--card-bg").trim() || "#ffffff");
}

// 一載入就先套用外觀設定，讓載入畫面也是對的樣式
applyAppearance(loadAppearance());

// ------------------------------------------------------------
// 行程背景圖片（存在 Firestore 的行程資料裡，所以每個看行程的人都會看到同一張）
// ------------------------------------------------------------
export function applyTripBackground(url, dim) {
  const layer = document.getElementById("bg-image-layer");
  if (url) {
    const d = Math.min(Math.max(dim ?? 30, 0), 85) / 100;
    const image = cssImageUrl(url);
    layer.style.backgroundImage = image === "none" ? "" : `linear-gradient(rgba(0,0,0,${d}), rgba(0,0,0,${d})), ${image}`;
    document.body.classList.add("has-bg-image");
  } else {
    layer.style.backgroundImage = "";
    document.body.classList.remove("has-bg-image");
  }
}

// ------------------------------------------------------------
// 全域狀態
// ------------------------------------------------------------
