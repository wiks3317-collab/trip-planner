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
