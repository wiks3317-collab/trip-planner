// 記帳與分帳結算純計算模組。
// 不依賴 Firebase、DOM 或 app.js 狀態，方便獨立測試。

function validAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : 0;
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
    const share = amount / splitWith.length;
    splitWith.forEach((id) => {
      if (!(id in balance)) balance[id] = 0;
      balance[id] -= share;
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
