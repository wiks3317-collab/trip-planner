// 記帳與分帳結算純計算模組。
// 不依賴 Firebase、DOM 或 app.js 狀態，方便獨立測試。

function validAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : 0;
}

// 某成員在這筆消費佔幾份；沒設定或不合法一律 1 份（舊資料即平均分攤）。
export function shareOf(expense, id) {
  const n = Number(expense?.shares?.[id]);
  return Number.isInteger(n) && n >= 1 && n <= 99 ? n : 1;
}

export const CATEGORIES = { food: "餐飲", transport: "交通", lodging: "住宿", ticket: "門票", shopping: "購物", other: "其他" };
export const categoryOf = (e) => (Object.hasOwn(CATEGORIES, e?.category) ? e.category : "other");

// 依分類加總（換算台幣，單位分）；缺匯率的幣別不計入並回報。
export function summarizeByCategory(expenses, fxRates = {}) {
  const totals = {}, missing = new Set();
  let total = 0;
  expenses.filter((e) => e.kind !== "repayment").forEach((e) => {
    const currency = e.currency || "TWD";
    const rate = currency === "TWD" ? 1 : Number(fxRates[currency]?.rate);
    if (!(rate > 0)) return missing.add(currency);
    const value = (Number(e.amountCents) || 0) * rate;
    totals[categoryOf(e)] = (totals[categoryOf(e)] || 0) + value;
    total += value;
  });
  return { totals, total, missing: [...missing] };
}

export function expensesToCsv(expenses, nameOf) {
  // 開頭是 = + - @ 的文字加上 '，避免試算表當成公式執行。
  const cell = (v) => `"${String(v ?? "").replace(/^(?=[=+\-@\t\r])/, "'").replace(/"/g, '""')}"`;
  const rows = [["日期", "類型", "項目", "幣別", "金額", "付款人", "分攤（份數）", "備註", "分類"]];
  [...expenses].sort((a, b) => String(a.date).localeCompare(String(b.date))).forEach((e) => {
    rows.push([e.date, e.kind === "repayment" ? "還款" : "消費", e.title, e.currency || "TWD", e.amountCents / 100,
      nameOf(e.payerId), (e.splitWith || []).map((id) => `${nameOf(id)}×${shareOf(e, id)}`).join("、"), e.note, e.kind === "repayment" ? "" : CATEGORIES[categoryOf(e)]]);
  });
  return "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

// 先按幣別分開計算每位成員的淨額，金額單位為「分」。
export function computeBalancesByCurrency(expenses = [], members = []) {
  const byCurrency = Object.create(null);
  const memberIds = new Set((Array.isArray(members) ? members : []).map((m) => String(m.id)));

  (Array.isArray(expenses) ? expenses : []).forEach((expense) => {
    if (!expense || typeof expense !== "object") return;
    const currency = /^[A-Z]{3}$/.test(String(expense.currency || "TWD")) ? String(expense.currency || "TWD") : "TWD";
    const amount = validAmount(expense.amountCents);
    const payerId = expense.payerId == null ? "" : String(expense.payerId);
    const splitWith = Array.isArray(expense.splitWith) ? [...new Set(expense.splitWith.filter((id) => id != null).map(String))] : [];
    if (!payerId || !splitWith.length || amount <= 0) return;

    const balance = (byCurrency[currency] ||= Object.create(null));
    memberIds.forEach((id) => { if (!(id in balance)) balance[id] = 0; });
    if (!(payerId in balance)) balance[payerId] = 0;
    balance[payerId] += amount;
    const weights = splitWith.map((id) => shareOf(expense, id));
    const total = weights.reduce((a, b) => a + b, 0);
    splitWith.forEach((id, i) => {
      if (!(id in balance)) balance[id] = 0;
      balance[id] -= (amount * weights[i]) / total;
    });
  });
  return byCurrency;
}

// 將各幣別淨額依行程匯率換算台幣；缺少匯率的幣別不納入總結算。
export function computeSettlement(expenses = [], members = [], fxRates = {}) {
  const safeMembers = Array.isArray(members) ? members : [];
  const byCurrency = computeBalancesByCurrency(expenses, safeMembers);
  const balanceTWD = Object.create(null);
  safeMembers.forEach((member) => { balanceTWD[String(member.id)] = 0; });
  const missingCurrencies = [];

  Object.entries(byCurrency).forEach(([currency, balance]) => {
    const candidate = currency === "TWD" ? 1 : Number(fxRates?.[currency]?.rate);
    if (!Number.isFinite(candidate) || candidate <= 0) {
      missingCurrencies.push(currency);
      return;
    }
    Object.entries(balance).forEach(([id, amount]) => {
      if (!(id in balanceTWD)) balanceTWD[id] = 0;
      balanceTWD[id] += amount * candidate;
    });
  });

  const creditors = [];
  const debtors = [];
  Object.entries(balanceTWD).forEach(([id, amount]) => {
    const rounded = Math.round(amount);
    if (rounded > 0) creditors.push({ id, amt: rounded });
    else if (rounded < 0) debtors.push({ id, amt: -rounded });
  });
  creditors.sort((a, b) => b.amt - a.amt);
  debtors.sort((a, b) => b.amt - a.amt);

  const transactions = [];
  let ci = 0, di = 0;
  while (ci < creditors.length && di < debtors.length) {
    const creditor = creditors[ci];
    const debtor = debtors[di];
    const amountCents = Math.min(creditor.amt, debtor.amt);
    if (amountCents > 0) transactions.push({ from: debtor.id, to: creditor.id, amountCents });
    creditor.amt -= amountCents;
    debtor.amt -= amountCents;
    if (creditor.amt === 0) ci++;
    if (debtor.amt === 0) di++;
  }
  return { balanceTWD, transactions, missingCurrencies, byCurrency };
}
