#!/usr/bin/env node
// 啟動 smoke test（無依賴，CI 可直接跑）：真的把 app.js / admin.js 的模組圖
// 載入並執行到組裝完成，擋住「語法沒錯、但一開頁就崩」的錯誤——
// 特別是 TDZ（const/let 宣告前就被引用，ReferenceError: Cannot access
// 'X' before initialization）。前兩次事故（21p40 renderTripHome、
// 21p41 常數宣告順序）都是這種：node --check 與單元測試全綠，
// 瀏覽器一開就白畫面。這個檢查在那兩個版本上會紅（已驗證）。
//
// 做法：不用 jsdom、不連網。
//   1. 用 module.register 的 loader hooks 把 https:// 的 Firebase CDN
//      import 換成自動產生的 stub 模組（export 名稱從原始碼掃出來），
//      本地 import 的 ?v= 查詢參數剝掉後照常載入真實檔案。
//   2. 提供最小 DOM / 瀏覽器全域 stub（document、localStorage、
//      location、navigator、matchMedia…），讓模組頂層組裝能跑完。
//   3. 依序 import app.js 與 admin.js；任何同步 throw 或
//      unhandledrejection 都算失敗（exit 1）。
//
// 注意：這是「啟動不崩」檢查，不驗證畫面內容與 Firebase 行為；
// 登入後流程仍需人工／真實瀏覽器確認。stub 刻意寬鬆（萬用 proxy），
// 目的是不因 stub 不完整而誤報，代價是抓不到「呼叫不存在的 DOM API」
// 這類問題——那類錯誤在真實瀏覽器也會是 TypeError 而非白畫面級事故，
// 且 boot.js 的錯誤畫面會顯示出來。
//
// 用法：node scripts/smoke.mjs（check.mjs 已內含此檢查，CI 自動涵蓋）

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { register } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---- 1. 掃出所有 https:// import 的 export 名稱，產生 stub 模組 ----
const stubExports = new Map(); // url -> Set<name>
for (const file of readdirSync(root).filter((f) => f.endsWith(".js"))) {
  const text = readFileSync(join(root, file), "utf8");
  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'](https:[^"']+)["']/g)) {
    if (!stubExports.has(m[2])) stubExports.set(m[2], new Set());
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name) stubExports.get(m[2]).add(name);
    }
  }
}

// loader hooks 以 data: URL 註冊；stub 對照表以 JSON 內嵌進去。
const hooksSource = `
const stubs = new Map(${JSON.stringify([...stubExports].map(([u, s]) => [u, [...s]]))});
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("https://") || specifier.startsWith("http://")) {
    return { url: "smoke-stub:" + encodeURIComponent(specifier), shortCircuit: true };
  }
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const clean = specifier.split("?")[0];
    return nextResolve(clean, context);
  }
  return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
  if (url.startsWith("smoke-stub:")) {
    const names = stubs.get(decodeURIComponent(url.slice("smoke-stub:".length))) || [];
    // 萬用 stub：可呼叫、可 new、屬性存取回傳自己；then 為 undefined 避免被當 Promise。
    const prelude = \`
      const makeStub = (name) => {
        const fn = function () { return stub; };
        const stub = new Proxy(fn, {
          get: (t, p) => {
            if (p === "then") return undefined;
            if (p === Symbol.toPrimitive) return () => "";
            if (p === Symbol.iterator) return function* () {};
            if (p === "length") return 0;
            if (p === "name") return name;
            return stub;
          },
          apply: () => stub,
          construct: () => stub,
          has: () => true,
        });
        return stub;
      };
    \`;
    const body = names.map((n) => "export const " + n + " = makeStub(" + JSON.stringify(n) + ");").join("\\n");
    return { format: "module", source: prelude + body + "\\nexport default makeStub('default');", shortCircuit: true };
  }
  return nextLoad(url, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(hooksSource)}`);

// ---- 2. 最小瀏覽器全域 stub ----
function makeElement() {
  const el = {
    children: [], style: { setProperty() {}, removeProperty() {} }, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {}, removeEventListener() {}, appendChild(c) { return c; },
    remove() {}, focus() {}, click() {}, setAttribute() {}, getAttribute: () => null,
    removeAttribute() {}, querySelector: () => makeElement(), querySelectorAll: () => [],
    closest: () => null, contains: () => false, getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
    textContent: "", innerHTML: "", value: "", className: "", id: "", disabled: false,
    offsetParent: null, scrollIntoView() {}, showModal() {}, close() {},
  };
  return el;
}
const storage = () => {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k), clear: () => map.clear(),
  };
};
const documentStub = {
  documentElement: makeElement(), body: makeElement(), head: makeElement(),
  activeElement: makeElement(), visibilityState: "visible", hidden: false,
  getElementById: () => makeElement(), querySelector: () => makeElement(),
  querySelectorAll: () => [], createElement: () => makeElement(),
  createTextNode: () => makeElement(), addEventListener() {}, removeEventListener() {},
  contains: () => false, title: "",
};
const locationStub = {
  hostname: "localhost", protocol: "https:", hash: "", search: "",
  pathname: "/", href: "https://localhost/", origin: "https://localhost",
  reload() {}, assign() {}, replace() {},
};
// Node 內建的 navigator/location 等只有 getter，用 defineProperty 覆寫。
for (const [key, value] of Object.entries({
  window: globalThis, self: globalThis, document: documentStub,
  localStorage: storage(), sessionStorage: storage(), location: locationStub,
  navigator: { userAgent: "smoke-test", language: "zh-TW", onLine: true, standalone: false, serviceWorker: undefined },
  history: { pushState() {}, replaceState() {}, back() {} },
  matchMedia: () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {} }),
  requestAnimationFrame: (cb) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id) => clearTimeout(id),
  IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  MutationObserver: class { observe() {} disconnect() {} },
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  fetch: async () => ({ ok: false, status: 0, json: async () => ({}), text: async () => "" }),
  alert() {}, confirm: () => false, prompt: () => null,
  scrollTo() {}, innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
})) {
  Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
}
if (typeof globalThis.addEventListener !== "function") globalThis.addEventListener = () => {};
if (typeof globalThis.removeEventListener !== "function") globalThis.removeEventListener = () => {};

// ---- 3. 載入兩個入口模組 ----
let failures = 0;
process.on("unhandledRejection", (err) => {
  failures++;
  console.error("✗ smoke: unhandledrejection：", err);
});

for (const entry of ["app.js", "admin.js"]) {
  try {
    await import(pathToFileURL(join(root, entry)).href);
    console.log(`smoke: ${entry} 模組載入與組裝完成 ✅`);
  } catch (err) {
    failures++;
    console.error(`✗ smoke: ${entry} 載入失敗（瀏覽器開頁會崩）：\n`, err);
  }
}

// 給頂層 async 初始化（authReady 等）一點時間暴露 unhandledrejection，
// 但不要等 Firebase stub 的長計時器（authTimeout 8 秒）。
await new Promise((r) => setTimeout(r, 300));

if (failures) {
  console.error(`\nsmoke test 失敗：共 ${failures} 項`);
  process.exit(1);
}
console.log("smoke test 通過 ✅");
process.exit(0);
