// 6 風格切換器完整性：CSS token、JS 清單、防閃爍、admin 共用設定需一致
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const STYLES = ["cute", "tech", "literary", "industrial", "minimal", "retro"];

test("style.css 每種風格都有淺/深色票與形狀規則", () => {
  const css = read("style.css");
  for (const s of STYLES) {
    assert.ok(css.includes(`html[data-style="${s}"]:is([data-theme="light"],:not([data-theme]))`), `${s} light`);
    assert.ok(css.includes(`html[data-style="${s}"][data-theme="dark"]`), `${s} dark`);
    assert.ok(css.includes(`.sw-${s}`), `${s} swatch`);
  }
  // 極簡 Notion 無粉色：minimal 區塊不得出現粉紅色票
  const minimal = css.split("\n").filter((l) => l.includes('data-style="minimal"')).join("\n");
  assert.ok(!/#fde0ec|#f5e0e9|#ffe3ee|#f78fb3/i.test(minimal));
  // 字體維持 Noto Sans TC
  assert.ok(css.includes('--font-body: "Noto Sans TC"'));
});

test("appearance / theme-init / admin 風格清單一致且預設 minimal", () => {
  for (const f of ["appearance.js", "theme-init.js", "admin-theme.js"]) {
    const src = read(f);
    for (const s of STYLES) assert.ok(src.includes(`"${s}"`), `${f} 缺 ${s}`);
    assert.ok(src.includes("minimal"), `${f} 預設`);
  }
  assert.ok(read("appearance.js").includes("styleId"));
  assert.ok(read("settings-ui.js").includes("data-style-option"));
  assert.ok(read("index.html").includes('id="appearance-btn"'));
});

test("圓角語意 token：6 風格各有 btn/chip/input 且無寫死 border-radius", () => {
  const css = read("style.css") + read("admin.css");
  const expected = {
    cute: ["999px", "999px", "14px"], tech: ["6px", "999px", "6px"],
    literary: ["999px", "999px", "8px"], industrial: ["32px", "0", "0"],
    minimal: ["8px", "6px", "8px"], retro: ["12px", "999px", "12px"],
  };
  for (const [s, [btn, chip, input]] of Object.entries(expected)) {
    assert.ok(css.includes(`html[data-style="${s}"]{`), s);
    assert.ok(css.includes(`--radius-btn:${btn};--radius-chip:${chip};--radius-input:${input}`), `${s} token`);
  }
  // 寫死圓角只允許：風格預覽形狀 .sw-*、色點/數字徽章圓形、清單列/文字連結 0、sheet 底角 0
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    for (const m of rule[2].matchAll(/border-radius\s*:\s*([^;}]+)/g)) {
      const v = m[1].trim();
      if (v.includes("var(") || v === "0") continue;
      assert.ok(/\.sw-|\.theme-swatch-dot|\.day-select-num|\.pwa-reload-btn/.test(rule[1]), `寫死圓角: ${rule[1].trim().slice(-60)} => ${v}`);
    }
  }
  // 通用 button / input 收尾規則存在，新按鈕自動吃 token
  assert.ok(css.includes("button:not(.place-suggest-item)"));
  assert.ok(css.includes("border-radius:var(--radius-input)}"));
});
