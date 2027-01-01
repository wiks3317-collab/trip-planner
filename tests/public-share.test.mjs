// 唯讀分享測試：token 強度／格式、快照只含公開欄位（不含記帳與個資）、唯讀頁渲染。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPublicSnapshot, genPublicToken, isPublicToken, blocksToNote,
  publicShareUrl, renderPublicTripHtml, PUBLIC_TOKEN_LENGTH,
} from "../public-share.js";

test("genPublicToken：32 字元、格式合法、注入亂數可重現", () => {
  const t = genPublicToken((bytes) => bytes.fill(0));
  assert.equal(t.length, PUBLIC_TOKEN_LENGTH);
  assert.ok(isPublicToken(t));
  const a = genPublicToken();
  const b = genPublicToken();
  assert.ok(isPublicToken(a) && isPublicToken(b));
  assert.notEqual(a, b);
  assert.equal(isPublicToken("short"), false);
  assert.equal(isPublicToken("has space in token value!!"), false);
  assert.equal(isPublicToken(null), false);
});

test("buildPublicSnapshot：只含公開欄位，不含記帳／成員／email／access／預算", () => {
  const snap = buildPublicSnapshot({
    tripId: "trip1",
    ownerUid: "owner-uid",
    trip: {
      name: "峇里島五日",
      members: [{ id: "m1", name: "小明", email: "a@example.com", uid: "uid1" }],
      access: { uid1: "owner" },
      ownerUid: "owner-uid",
      budgetTWD: 50000,
      currencies: ["TWD"],
      fxRates: { USD: { rate: 32 } },
    },
    daysWithSpots: [{
      id: "d1", title: "抵達", date: "2027-06-05", order: 0,
      blocks: [{ type: "text", content: "記得換錢" }, { type: "image", url: "https://example.com/secret.jpg" }],
      spots: [{
        id: "s1", title: "機場", time: "14:35", order: 0,
        placeName: "Ngurah Rai", placeAddress: "Bali", mapUrl: "https://maps.example.com/x",
        lat: -8.7, lng: 115.1, placeId: "pid",
        blocks: [{ type: "text", content: "接機牌" }, { type: "table", rows: [["費用", "1000"]] }],
        expenses: [{ amount: 999 }],
      }],
    }],
  });
  assert.deepEqual(Object.keys(snap).sort(), ["days", "ownerUid", "title", "tripId", "type"]);
  assert.equal(snap.title, "峇里島五日");
  assert.equal(snap.days[0].note, "記得換錢");
  assert.deepEqual(Object.keys(snap.days[0]).sort(), ["date", "note", "spots", "title"]);
  assert.deepEqual(Object.keys(snap.days[0].spots[0]).sort(),
    ["mapUrl", "note", "placeAddress", "placeName", "time", "title"]);
  assert.equal(snap.days[0].spots[0].note, "接機牌");
  const json = JSON.stringify(snap);
  for (const leaked of ["a@example.com", "budgetTWD", "access", "members", "secret.jpg", "999", "fxRates"]) {
    assert.ok(!json.includes(leaked), `快照不應包含 ${leaked}`);
  }
});

test("blocksToNote：只取文字段落", () => {
  assert.equal(blocksToNote(null), "");
  assert.equal(blocksToNote([{ type: "image", url: "x" }]), "");
  assert.equal(blocksToNote([{ type: "text", content: " a " }, { type: "text", content: "b" }]), "a\nb");
});

test("publicShareUrl 與唯讀頁渲染：唯讀標示、天數切換、跳脫 HTML", () => {
  assert.equal(
    publicShareUrl("TOKEN123", "https://example.com", "/trip-planner/"),
    "https://example.com/trip-planner/?openExternalBrowser=1#/public/TOKEN123",
  );
  const escapeHtml = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const snap = buildPublicSnapshot({
    tripId: "t", ownerUid: "o", trip: { name: "<b>行程</b>" },
    daysWithSpots: [
      { title: "第一天", date: "2027-01-09", spots: [{ title: "景點A", time: "09:00" }] },
      { title: "第二天", date: "2027-01-10", spots: [{ title: "景點B", time: "10:00" }] },
    ],
  });
  const html0 = renderPublicTripHtml(snap, escapeHtml, 0);
  assert.ok(html0.includes("唯讀分享"));
  assert.ok(html0.includes("&lt;b>行程"));
  assert.ok(html0.includes("景點A") && !html0.includes("景點B"));
  assert.ok(html0.includes('data-day="1"'));
  const html1 = renderPublicTripHtml(snap, escapeHtml, 1);
  assert.ok(html1.includes("景點B") && !html1.includes("景點A"));
});
