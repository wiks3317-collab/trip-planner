// v21p30：管理後台的外觀（色彩主題）選擇。
// 與主網頁共用同一份設定（localStorage 的 tp_appearance／tp_custom_palette），
// 在這裡改主題，回到主網頁也會一樣；反之亦然。主題色票本身寫在 style.css。
// ⚠️ 主題清單與自訂欄位需與 app.js 的 THEME_PRESETS／PALETTE_FIELDS 保持一致。
(function () {
  var THEMES = [
    ["auto", "跟隨系統", "#ffffff", "#191919"], ["light", "淺色", "#ffffff", "#5645d4"],
    ["dark", "深色", "#191919", "#5645d4"], ["sepia", "護眼米黃", "#f1e8d4", "#a8652a"],
    ["forest", "森林綠", "#eaf2ec", "#2f855a"], ["ocean", "深海藍", "#16222b", "#2bb3d9"],
    ["dracula", "紫夜", "#23232e", "#8e6fd8"], ["custom", "自訂", "", ""]
  ];
  var FIELDS = [
    ["bg", "--bg", "頁面背景"], ["card", "--card-bg", "卡片背景"], ["surface", "--surface-muted", "淡色底"],
    ["text", "--text", "文字"], ["muted", "--text-muted", "次要文字"], ["border", "--border", "邊框"],
    ["primary", "--primary", "主色（按鈕）"], ["onPrimary", "--on-primary", "主色上的文字"], ["accent", "--accent", "強調色"]
  ];
  var DEFAULT_PALETTE = { bg: "#f6f5f4", card: "#ffffff", surface: "#fafaf9", text: "#37352f", muted: "#5d5b54",
    border: "#e5e3df", primary: "#5645d4", onPrimary: "#ffffff", accent: "#0075de" };
  var STYLES = [
    ["cute", "可愛風", "🎀"], ["tech", "科技風", "🛰️"], ["literary", "文青風", "🌿"],
    ["industrial", "工業風", "🏭"], ["minimal", "極簡風", "🗒️"], ["retro", "復古風", "📻"]
  ];
  var LS_A = "tp_appearance", LS_P = "tp_custom_palette";
  var html = document.documentElement;

  function loadSettings() {
    try {
      var s = JSON.parse(localStorage.getItem(LS_A) || "{}");
      var ok = s.v === 2 && THEMES.some(function (t) { return t[0] === s.themeId; });
      var styleOk = STYLES.some(function (t) { return t[0] === s.styleId; });
      return { v: 2, themeId: ok ? s.themeId : "auto", sizeId: s.sizeId || "md", styleId: styleOk ? s.styleId : "minimal" };
    } catch (e) { return { v: 2, themeId: "auto", sizeId: "md", styleId: "minimal" }; }
  }
  function saveSettings(s) { try { localStorage.setItem(LS_A, JSON.stringify(s)); } catch (e) {} }
  function loadPalette() {
    var out = {}, k;
    for (k in DEFAULT_PALETTE) out[k] = DEFAULT_PALETTE[k];
    try {
      var p = JSON.parse(localStorage.getItem(LS_P) || "null");
      if (p) FIELDS.forEach(function (f) { if (/^#[0-9a-fA-F]{6}$/.test(p[f[0]] || "")) out[f[0]] = p[f[0]]; });
    } catch (e) {}
    return out;
  }
  function savePalette(p) { try { localStorage.setItem(LS_P, JSON.stringify(p)); } catch (e) {} }
  function isDark(hex) {
    var n = parseInt(hex.slice(1), 16);
    return (0.2126 * (n >> 16 & 255) + 0.7152 * (n >> 8 & 255) + 0.0722 * (n & 255)) / 255 < 0.5;
  }
  function apply(s) {
    FIELDS.forEach(function (f) { html.style.removeProperty(f[1]); });
    html.style.removeProperty("color-scheme");
    html.setAttribute("data-style", STYLES.some(function (t) { return t[0] === s.styleId; }) ? s.styleId : "minimal");
    if (s.themeId === "auto") html.removeAttribute("data-theme"); else html.setAttribute("data-theme", s.themeId);
    if (s.themeId === "custom") {
      var p = loadPalette();
      FIELDS.forEach(function (f) { html.style.setProperty(f[1], p[f[0]]); });
      html.style.setProperty("color-scheme", isDark(p.bg) ? "dark" : "light");
    }
  }
  function snapshot() {
    var probe = document.createElement("span");
    probe.style.display = "none";
    document.body.appendChild(probe);
    var cs = getComputedStyle(html), out = {};
    FIELDS.forEach(function (f) {
      probe.style.color = "";
      probe.style.color = cs.getPropertyValue(f[1]).trim();
      var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(probe).color);
      out[f[0]] = m ? "#" + [m[1], m[2], m[3]].map(function (v) { return (+v).toString(16).padStart(2, "0"); }).join("") : DEFAULT_PALETTE[f[0]];
    });
    probe.remove();
    return out;
  }

  function build() {
    var btn = document.createElement("button");
    btn.id = "admin-theme-btn";
    btn.type = "button";
    btn.title = "外觀設定";
    btn.setAttribute("aria-label", "外觀設定");
    btn.setAttribute("aria-haspopup", "dialog");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", "admin-theme-panel");
    btn.textContent = "🎨";
    var panel = document.createElement("div");
    panel.id = "admin-theme-panel";
    panel.className = "hidden";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "外觀設定");
    panel.innerHTML =
      '<div class="admin-theme-title">風格</div>' +
      '<div class="style-swatch-grid" id="admin-style-grid">' +
      STYLES.map(function (t) {
        return '<button type="button" class="style-swatch-btn" data-style-option="' + t[0] + '"><span class="style-swatch sw-' + t[0] + '" aria-hidden="true">' + t[2] + "</span><span>" + t[1] + "</span></button>";
      }).join("") +
      "</div>" +
      '<div class="admin-theme-title u-margin-top-12px">色彩主題</div>' +
      '<div class="theme-swatch-grid" id="admin-theme-grid">' +
      THEMES.map(function (t) {
        var dotCls = t[0] === "custom" ? " theme-swatch-dot-custom" : "";
        return '<button type="button" class="theme-swatch" data-theme="' + t[0] + '"><span class="theme-swatch-dot' + dotCls + '" data-c1="' + (t[2] || "") + '" data-c2="' + (t[3] || "") + '"></span><span class="theme-swatch-label">' + t[1] + "</span></button>";
      }).join("") +
      "</div>" +
      '<div class="palette-editor hidden" id="admin-palette-editor">' +
      '<p class="palette-hint">點色塊挑選顏色，畫面會即時變化。</p><div class="palette-grid">' +
      FIELDS.map(function (f) { return '<label class="palette-item"><input type="color" data-key="' + f[0] + '"><span>' + f[2] + "</span></label>"; }).join("") +
      '</div><div class="u-margin-top-12px u-justify-content-flex-start u-gap-8px form-actions">' +
      '<select id="admin-palette-base" aria-label="以哪個主題為起點">' +
      THEMES.filter(function (t) { return t[0] !== "custom"; }).map(function (t) { return '<option value="' + t[0] + '">' + t[1] + "</option>"; }).join("") +
      '</select><button type="button" class="secondary-btn" id="admin-palette-copy">以此主題為起點</button>' +
      '<button type="button" class="secondary-btn" id="admin-palette-undo">還原</button></div></div>';
    document.body.appendChild(btn);
    document.body.appendChild(panel);

    panel.querySelectorAll(".theme-swatch-dot[data-c1]").forEach(function (dot) {
      if (dot.dataset.c1) dot.style.background = "linear-gradient(135deg," + dot.dataset.c1 + " 50%," + dot.dataset.c2 + " 50%)";
    });
    var editor = panel.querySelector("#admin-palette-editor");
    var paletteAtOpen = loadPalette();
    function syncPickers(p) { editor.querySelectorAll('input[type="color"]').forEach(function (i) { i.value = p[i.dataset.key]; }); }
    function refresh() {
      var cur = loadSettings();
      panel.querySelectorAll(".style-swatch-btn").forEach(function (b) {
      b.addEventListener("click", function () { setStyle(b.dataset.styleOption); });
    });
    panel.querySelectorAll(".theme-swatch").forEach(function (b) { b.classList.toggle("active", b.dataset.theme === cur.themeId); b.setAttribute("aria-pressed", String(b.dataset.theme === cur.themeId)); });
      panel.querySelectorAll(".style-swatch-btn").forEach(function (b) { b.classList.toggle("active", b.dataset.styleOption === cur.styleId); b.setAttribute("aria-pressed", String(b.dataset.styleOption === cur.styleId)); });
      editor.classList.toggle("hidden", cur.themeId !== "custom");
      syncPickers(loadPalette());
    }
    function setTheme(id) { var s = loadSettings(); s.themeId = id; saveSettings(s); apply(s); refresh(); }
    function setStyle(id) { var s = loadSettings(); s.styleId = id; saveSettings(s); apply(s); refresh(); }

    btn.addEventListener("click", function () {
      var willOpen = panel.classList.contains("hidden");
      panel.classList.toggle("hidden");
      btn.setAttribute("aria-expanded", String(willOpen));
      if (willOpen) { paletteAtOpen = loadPalette(); refresh(); }
    });
    document.addEventListener("click", function (e) {
      if (!panel.classList.contains("hidden") && !panel.contains(e.target) && e.target !== btn) { panel.classList.add("hidden"); btn.setAttribute("aria-expanded", "false"); }
    });
    panel.querySelectorAll(".theme-swatch").forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.dataset.theme;
        if (id === "custom" && !localStorage.getItem(LS_P)) savePalette(snapshot());
        setTheme(id);
      });
    });
    editor.querySelectorAll('input[type="color"]').forEach(function (inp) {
      inp.addEventListener("input", function () {
        var p = loadPalette(); p[inp.dataset.key] = inp.value; savePalette(p);
        var s = loadSettings(); s.themeId = "custom"; saveSettings(s); apply(s);
      });
    });
    panel.querySelector("#admin-palette-copy").addEventListener("click", function () {
      var s = loadSettings(); s.themeId = panel.querySelector("#admin-palette-base").value; apply(s);
      savePalette(snapshot());
      setTheme("custom");
    });
    panel.querySelector("#admin-palette-undo").addEventListener("click", function () {
      savePalette(paletteAtOpen); setTheme("custom");
    });
    refresh();
  }

  if (document.body) build(); else document.addEventListener("DOMContentLoaded", build);
})();
