#!/usr/bin/env node
// 版本號同步：一次更新所有 ?v= 查詢參數、sw.js 的 VERSION，
// 以及程式裡寫死的「v<版本>」字樣（例如 admin-boot.js 的錯誤訊息）。
//
// 用法：
//   node scripts/sync-version.mjs            自動遞增（21p35 -> 21p36；不符合此格式則用日期）
//   node scripts/sync-version.mjs 21p40      指定新版本
//   node scripts/sync-version.mjs --check    只檢查一致性，不一致時 exit 1（CI 用）
//
// 發版流程：改完程式 -> 跑這支腳本 -> commit -> push。
// 版本號一變，瀏覽器與 Service Worker 就會抓新檔，不會拿到舊快取。

import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = readdirSync(root)
  .filter((f) => /\.(js|html)$/.test(f))
  .sort();

function collect() {
  const versions = new Map(); // version -> [{file, count}]
  const contents = new Map();
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf8");
    contents.set(file, text);
    for (const m of text.matchAll(/\?v=([A-Za-z0-9]+)/g)) {
      if (!versions.has(m[1])) versions.set(m[1], []);
      versions.get(m[1]).push(file);
    }
    if (file === "sw.js") {
      const m = text.match(/const VERSION = "([^"]+)"/);
      if (m) {
        if (!versions.has(m[1])) versions.set(m[1], []);
        versions.get(m[1]).push("sw.js (VERSION)");
      }
    }
  }
  return { versions, contents };
}

const arg = process.argv[2];
const { versions, contents } = collect();

if (arg === "--check") {
  if (versions.size === 1) {
    console.log(`版本一致：${[...versions.keys()][0]}`);
    process.exit(0);
  }
  console.error("版本不一致：");
  for (const [v, where] of versions) console.error(`  ${v}: ${[...new Set(where)].join(", ")}`);
  console.error("請跑 node scripts/sync-version.mjs 同步。");
  process.exit(1);
}

if (versions.size > 1) {
  console.error("目前版本就不一致，先確認要以哪個為準再指定新版本：");
  for (const [v, where] of versions) console.error(`  ${v}: ${[...new Set(where)].join(", ")}`);
  if (!arg) process.exit(1);
}
const current = [...versions.keys()][0] || "";

let next = arg;
if (!next) {
  const m = current.match(/^(\d+)p(\d+)$/);
  if (m) next = `${m[1]}p${Number(m[2]) + 1}`;
  else {
    const d = new Date();
    next = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  }
}
if (!/^[A-Za-z0-9]+$/.test(next)) {
  console.error(`版本格式不合法：${next}（只能用英數字）`);
  process.exit(1);
}
if (next === current && versions.size === 1) {
  console.log(`已經是 ${next}，不用改。`);
  process.exit(0);
}

const changed = [];
for (const file of files) {
  const before = contents.get(file);
  let after = before.replace(/\?v=[A-Za-z0-9]+/g, `?v=${next}`);
  if (file === "sw.js") {
    after = after.replace(/const VERSION = "[^"]+"/, `const VERSION = "${next}"`);
  }
  // 程式裡寫死的「v<舊版本>」字樣（註解裡的歷史版本標記如 v21p6 不受影響，
  // 因為只換掉與目前版本完全相同的字串）
  if (current) after = after.split(`v${current}`).join(`v${next}`);
  if (after !== before) {
    writeFileSync(join(root, file), after);
    const count = (before.match(/\?v=/g) || []).length;
    changed.push(`${file}${count ? `（${count} 處 ?v=）` : ""}`);
  }
}
console.log(`版本 ${current || "(無)"} -> ${next}`);
console.log(changed.length ? `已更新：\n  ${changed.join("\n  ")}` : "沒有檔案需要更新。");
