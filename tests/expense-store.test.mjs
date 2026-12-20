// expense-store normalizeExpense 驗證測試（透過 create 捕捉寫入資料）
import { test } from "node:test";
import assert from "node:assert/strict";
import { createExpenseStore } from "../expense-store.js";

function makeStore() {
  const written = [];
  const store = createExpenseStore({
    db: {},
    collection: (...a) => ({ path: a.join("/") }),
    doc: (col, id) => ({ path: `${col.path}/${id}` }),
    addDoc: async (col, data) => { written.push(data); return { id: "e1" }; },
    updateDoc: async (ref, data) => { written.push(data); },
    deleteDoc: async () => {},
    serverTimestamp: () => "TS",
  });
  return { store, written };
}
const valid = { title: " 晚餐 ", amountCents: 12000, currency: "jpy", payerId: "m1", splitWith: ["m1", "m2", "m1"], date: "2026-12-20", note: " 備註 " };

test("合法輸入正規化：去空白、幣別大寫、splitWith 去重", async () => {
  const { store, written } = makeStore();
  await store.create("trip1", valid, "uid1");
  assert.deepEqual(written[0], {
    title: "晚餐", amountCents: 12000, currency: "JPY", payerId: "m1",
    splitWith: ["m1", "m2"], date: "2026-12-20", note: "備註",
    createdByUid: "uid1", createdAt: "TS",
  });
});

test("非法輸入逐項被擋", async () => {
  const { store } = makeStore();
  const bad = [
    { ...valid, title: " " },
    { ...valid, amountCents: 0 },
    { ...valid, amountCents: -5 },
    { ...valid, amountCents: 10.5 },
    { ...valid, currency: "JP" },
    { ...valid, payerId: "" },
    { ...valid, splitWith: [] },
    { ...valid, date: "2026/12/20" },
    { ...valid, date: "2026-13-40" },
  ];
  for (const input of bad) {
    await assert.rejects(() => store.create("trip1", input, "uid1"), TypeError);
  }
  await assert.rejects(() => store.create("trip1", valid, ""), TypeError);
  await assert.rejects(() => store.create("", valid, "uid1"), TypeError);
});
