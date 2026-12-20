// html-utils 單元測試（XSS 防線）
import { test } from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, safeHttpUrl, safeMediaUrl, cssImageUrl, safeDecodeURIComponent } from "../html-utils.js";

test("escapeHtml 跳脫五個特殊字元", () => {
  assert.equal(escapeHtml(`<script>alert("x")&'</script>`),
    "&lt;script&gt;alert(&quot;x&quot;)&amp;&#039;&lt;/script&gt;");
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(undefined), "");
  assert.equal(escapeHtml(123), "123");
});

test("safeHttpUrl 只允許 http/https", () => {
  assert.equal(safeHttpUrl("https://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.equal(safeHttpUrl("http://example.com"), "http://example.com/");
  assert.equal(safeHttpUrl("javascript:alert(1)"), "");
  assert.equal(safeHttpUrl("data:text/html,<script>"), "");
  assert.equal(safeHttpUrl("  https://example.com  "), "https://example.com/");
  assert.equal(safeHttpUrl(""), "");
  assert.equal(safeHttpUrl(null), "");
  assert.equal(safeHttpUrl("https://example.com/\u0001"), "");
});

test("safeMediaUrl 允許點陣圖 data URL、拒絕 SVG data URL", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  assert.equal(safeMediaUrl(png), png);
  assert.equal(safeMediaUrl("data:image/svg+xml;base64,PHN2Zz4="), "");
  assert.equal(safeMediaUrl("javascript:alert(1)"), "");
  assert.equal(safeMediaUrl("https://example.com/pic.jpg"), "https://example.com/pic.jpg");
});

test("cssImageUrl 無效網址回傳 none", () => {
  assert.equal(cssImageUrl("javascript:alert(1)"), "none");
  assert.match(cssImageUrl("https://example.com/a.png"), /^url\("https:\/\/example\.com\/a\.png"\)$/);
});

test("safeDecodeURIComponent 壞編碼不丟例外", () => {
  assert.equal(safeDecodeURIComponent("%E6%97%85%E8%A1%8C"), "旅行");
  assert.equal(safeDecodeURIComponent("%E0%A4%A"), "%E0%A4%A");
  assert.equal(safeDecodeURIComponent(null), "");
});
