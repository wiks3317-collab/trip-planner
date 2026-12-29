// expense-settlement.js 單元測試
// 跑法：node --test（或 node --test tests/）
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeSettlement, computeBalancesByCurrency } from "../expense-settlement.js";

const members = (...ids) => ids.map((id) => ({ id }));
const sumTx = (txs) => txs.reduce((a, t) => a + t.amountCents, 0);

test("兩人平分：欠款方向與金額正確", () => {
  const r = computeSettlement(
    [{ payerId: "a", amountCents: 10000, currency: "TWD", splitWith: ["a", "b"] }],
    members("a", "b"),
  );
  assert.deepEqual(r.transactions, [{ from: "b", to: "a", amountCents: 5000 }]);
  assert.deepEqual(r.missingCurrencies, []);
});

test("多人、多筆支出：結算後每人淨額歸零", () => {
  const expenses = [
    { payerId: "a", amountCents: 30000, currency: "TWD", splitWith: ["a", "b", "c"] },
    { payerId: "b", amountCents: 12000, currency: "TWD", splitWith: ["b", "c"] },
    { payerId: "c", amountCents: 9000, currency: "TWD", splitWith: ["a", "c"] },
  ];
  const r = computeSettlement(expenses, members("a", "b", "c"));
  // 套用所有轉帳後，每人淨額應為 0（捨入誤差 1 分以內）
  const bal = { ...r.balanceTWD };
  for (const t of r.transactions) { bal[t.from] += t.amountCents; bal[t.to] -= t.amountCents; }
  for (const id of ["a", "b", "c"]) assert.ok(Math.abs(bal[id]) <= 1, `${id} 剩 ${bal[id]}`);
  // 總轉帳額 = 債權總額
  const credit = Object.values(r.balanceTWD).filter((v) => v > 0)
    .reduce((a, v) => a + Math.round(v), 0);
  assert.equal(sumTx(r.transactions), credit);
});

test("金額除不盡：100 分三人分，捨入誤差不超過 1 分", () => {
  const r = computeSettlement(
    [{ payerId: "a", amountCents: 100, currency: "TWD", splitWith: ["a", "b", "c"] }],
    members("a", "b", "c"),
  );
  const bal = { ...r.balanceTWD };
  for (const t of r.transactions) { bal[t.from] += t.amountCents; bal[t.to] -= t.amountCents; }
  for (const id of ["a", "b", "c"]) assert.ok(Math.abs(bal[id]) <= 1, `${id} 剩 ${bal[id]}`);
  assert.ok(r.transactions.every((t) => t.amountCents > 0));
});

test("零支出 / 空輸入：無轉帳", () => {
  assert.deepEqual(computeSettlement([], members("a", "b")).transactions, []);
  assert.deepEqual(computeSettlement().transactions, []);
  assert.deepEqual(computeSettlement(null, null).transactions, []);
});

test("多幣別：依匯率換算台幣後一起結算", () => {
  const expenses = [
    { payerId: "a", amountCents: 10000, currency: "TWD", splitWith: ["a", "b"] }, // NT$100
    { payerId: "b", amountCents: 1000, currency: "JPY", splitWith: ["a", "b"] },  // ¥10，匯率 0.2 -> NT$2
  ];
  const r = computeSettlement(expenses, members("a", "b"), { JPY: { rate: 0.2 } });
  // a 淨額 = +5000 - 100 = 4900 分
  assert.deepEqual(r.transactions, [{ from: "b", to: "a", amountCents: 4900 }]);
  assert.deepEqual(r.missingCurrencies, []);
});

test("缺匯率的幣別：列入 missingCurrencies 且不納入結算", () => {
  const expenses = [
    { payerId: "a", amountCents: 10000, currency: "TWD", splitWith: ["a", "b"] },
    { payerId: "b", amountCents: 5000, currency: "USD", splitWith: ["a", "b"] },
  ];
  const r = computeSettlement(expenses, members("a", "b"), {});
  assert.deepEqual(r.missingCurrencies, ["USD"]);
  assert.deepEqual(r.transactions, [{ from: "b", to: "a", amountCents: 5000 }]);
});

test("匯率為 0 / 負數 / 非數字視同缺匯率", () => {
  const expenses = [{ payerId: "a", amountCents: 1000, currency: "JPY", splitWith: ["a", "b"] }];
  for (const rate of [0, -1, "abc", undefined]) {
    const r = computeSettlement(expenses, members("a", "b"), { JPY: { rate } });
    assert.deepEqual(r.missingCurrencies, ["JPY"], `rate=${rate}`);
    assert.deepEqual(r.transactions, []);
  }
});

test("付款人不在分攤名單：全額由他人分攤", () => {
  const r = computeSettlement(
    [{ payerId: "a", amountCents: 9000, currency: "TWD", splitWith: ["b", "c"] }],
    members("a", "b", "c"),
  );
  assert.equal(sumTx(r.transactions), 9000);
  assert.ok(r.transactions.every((t) => t.to === "a"));
});

test("splitWith 重複 id 只算一次", () => {
  const r = computeSettlement(
    [{ payerId: "a", amountCents: 10000, currency: "TWD", splitWith: ["a", "b", "b"] }],
    members("a", "b"),
  );
  assert.deepEqual(r.transactions, [{ from: "b", to: "a", amountCents: 5000 }]);
});

test("無效支出被忽略：金額 0/負數、缺付款人、空分攤、非物件", () => {
  const expenses = [
    { payerId: "a", amountCents: 0, currency: "TWD", splitWith: ["a", "b"] },
    { payerId: "a", amountCents: -500, currency: "TWD", splitWith: ["a", "b"] },
    { amountCents: 5000, currency: "TWD", splitWith: ["a", "b"] },
    { payerId: "a", amountCents: 5000, currency: "TWD", splitWith: [] },
    null, "junk", 42,
  ];
  assert.deepEqual(computeSettlement(expenses, members("a", "b")).transactions, []);
});

test("幣別格式異常時退回 TWD", () => {
  const r = computeBalancesByCurrency(
    [{ payerId: "a", amountCents: 1000, currency: "twd!", splitWith: ["a", "b"] }],
    members("a", "b"),
  );
  assert.deepEqual(Object.keys(r), ["TWD"]);
  assert.equal(r.TWD.a, 500);
  assert.equal(r.TWD.b, -500);
});

test("成員清單外的付款人/分攤者也會被納入結算", () => {
  const r = computeSettlement(
    [{ payerId: "x", amountCents: 6000, currency: "TWD", splitWith: ["x", "a"] }],
    members("a"),
  );
  assert.deepEqual(r.transactions, [{ from: "a", to: "x", amountCents: 3000 }]);
});

test("computeBalancesByCurrency：各幣別分開、成員預設 0", () => {
  const r = computeBalancesByCurrency(
    [
      { payerId: "a", amountCents: 3000, currency: "TWD", splitWith: ["a", "b", "c"] },
      { payerId: "b", amountCents: 2000, currency: "JPY", splitWith: ["a", "b"] },
    ],
    members("a", "b", "c"),
  );
  assert.equal(r.TWD.a, 2000); assert.equal(r.TWD.b, -1000); assert.equal(r.TWD.c, -1000);
  assert.equal(r.JPY.a, -1000); assert.equal(r.JPY.b, 1000); assert.equal(r.JPY.c, 0);
});

test("份數分帳與還款", async () => {
  const { computeSettlement } = await import("../expense-settlement.js");
  const members = [{ id: "a" }, { id: "b" }];
  const meal = { amountCents: 30000, currency: "TWD", payerId: "a", splitWith: ["a", "b"], shares: { b: 2 } };
  assert.equal(computeSettlement([meal], members).balanceTWD.b, -20000);
  const repay = { kind: "repayment", amountCents: 20000, currency: "TWD", payerId: "b", splitWith: ["a"] };
  assert.deepEqual(computeSettlement([meal, repay], members).transactions, []);
});

test("分類加總：換算匯率、排除還款、回報缺匯率", async () => {
  const { summarizeByCategory } = await import("../expense-settlement.js");
  const r = summarizeByCategory([
    { amountCents: 1000, currency: "JPY", category: "food" },
    { amountCents: 500 },
    { amountCents: 900, kind: "repayment" },
    { amountCents: 100, currency: "USD" },
  ], { JPY: { rate: 0.2 } });
  assert.deepEqual(r, { totals: { food: 200, other: 500 }, total: 700, missing: ["USD"] });
});
