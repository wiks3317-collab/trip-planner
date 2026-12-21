#!/usr/bin/env node
// CI 檢查（無依賴）：
//   1. 全部 JS 語法（node --check，module 語法）
//   2. 本地 import 路徑存在（./xxx.js，忽略 ?v= 查詢參數與 https:// 外部模組）
//   3. HTML 本地連結/資源存在（href/src 的相對路徑，忽略 #、http、data: 等）
//   4. 版本號一致性（所有 ?v= 與 sw.js VERSION 相同）
//   5. 啟動 smoke test（scripts/smoke.mjs：真的載入 app.js/admin.js 模組圖，
//      擋 TDZ 等「語法沒錯但開頁就崩」的錯誤；CI 跑 check.mjs 即自動涵蓋）

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
const fail = (msg) => { failures++; console.error("✗ " + msg); };

const jsFiles = [];
const htmlFiles = [];
for (const dir of [".", "scripts", "tests"]) {
  const abs = join(root, dir);
  if (!existsSync(abs)) continue;
  for (const f of readdirSync(abs)) {
    if (/\.(js|mjs)$/.test(f)) jsFiles.push(join(dir, f));
    if (/\.html$/.test(f)) htmlFiles.push(join(dir, f));
  }
}

// 1. 語法
for (const f of jsFiles) {
  try {
    execFileSync(process.execPath, ["--check", join(root, f)], { stdio: "pipe" });
  } catch (e) {
    fail(`語法錯誤 ${f}:\n${e.stderr?.toString() || e.message}`);
  }
}
console.log(`語法檢查：${jsFiles.length} 個 JS 檔`);

// 2. 本地 import 路徑
let importCount = 0;
for (const f of jsFiles) {
  const text = readFileSync(join(root, f), "utf8");
  const specs = [
    ...text.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g),
  ].map((m) => m[1]);
  for (const spec of specs) {
    importCount++;
    const target = resolve(dirname(join(root, f)), spec.split("?")[0]);
    if (!existsSync(target)) fail(`${f} import 不存在的檔案：${spec}`);
  }
}
console.log(`import 路徑檢查：${importCount} 處`);

// 3. HTML 本地連結
let linkCount = 0;
for (const f of htmlFiles) {
  const text = readFileSync(join(root, f), "utf8");
  for (const m of text.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const url = m[1];
    if (/^(https?:|data:|mailto:|tel:|#|\/\/)/.test(url)) continue;
    const path = url.split(/[?#]/)[0];
    if (!path) continue;
    linkCount++;
    if (!existsSync(resolve(dirname(join(root, f)), path))) {
      fail(`${f} 連結到不存在的檔案：${url}`);
    }
  }
}
console.log(`HTML 本地連結檢查：${linkCount} 處`);

// 4. 版本一致性
try {
  execFileSync(process.execPath, [join(root, "scripts/sync-version.mjs"), "--check"], {
    stdio: "pipe",
  });
  console.log("版本一致性檢查：通過");
} catch (e) {
  fail(`版本不一致：\n${e.stderr?.toString() || e.message}`);
}

// 5. 啟動 smoke test
try {
  const out = execFileSync(process.execPath, [join(root, "scripts/smoke.mjs")], {
    stdio: "pipe",
  });
  process.stdout.write(out.toString());
} catch (e) {
  fail(`啟動 smoke test 失敗：\n${e.stdout?.toString() || ""}${e.stderr?.toString() || e.message}`);
}

if (failures) {
  console.error(`\n共 ${failures} 項失敗`);
  process.exit(1);
}
console.log("\n全部檢查通過 ✅");
