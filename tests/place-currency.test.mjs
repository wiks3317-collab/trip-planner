// place-utils / currency 純函式測試
import { test } from "node:test";
import assert from "node:assert/strict";
import { placeToFields, spotToPlace } from "../place-utils.js";
import { currencyLabel, fetchExchangeRate } from "../currency.js";

test("placeToFields 合法座標與欄位清理", () => {
  const f = placeToFields({ lat: 25.03, lng: 121.56, placeId: " abc ", name: " 台北101 ", address: " 信義路 ", source: "url" });
  assert.deepEqual(f, { placeId: "abc", lat: 25.03, lng: 121.56, placeName: "台北101", placeAddress: "信義路", placeSource: "url" });
});

test("placeToFields 非法座標回傳全 null", () => {
  for (const p of [null, {}, { lat: 91, lng: 0 }, { lat: 0, lng: 181 }, { lat: "25", lng: 121 }]) {
    assert.equal(placeToFields(p).lat, null);
  }
  assert.equal(placeToFields({ lat: 0, lng: 0, source: "evil" }).placeSource, "picked");
});

test("spotToPlace 來回轉換", () => {
  const spot = { lat: 35.68, lng: 139.69, placeId: "x", placeName: "東京", placeAddress: "日本", placeSource: "auto" };
  assert.deepEqual(spotToPlace(spot), { placeId: "x", lat: 35.68, lng: 139.69, name: "東京", address: "日本", source: "auto" });
  assert.equal(spotToPlace({ lat: null, lng: null }), null);
});

test("currencyLabel 與 fetchExchangeRate 輸入驗證（不連網）", async () => {
  assert.equal(currencyLabel("JPY"), "JPY 日圓");
  assert.equal(currencyLabel("XXX"), "XXX");
  assert.equal(await fetchExchangeRate("latest", "TWD"), 1);
  assert.equal(await fetchExchangeRate("latest", "XXX"), null);
  assert.equal(await fetchExchangeRate("2026/01/01", "JPY"), null);
});
