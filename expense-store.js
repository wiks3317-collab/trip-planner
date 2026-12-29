// 記帳 Firestore CRUD 模組。
// 僅負責資料路徑與欄位，不處理登入、角色或畫面權限；權限判斷由 app.js 負責。
export function createExpenseStore({ db, collection, doc, addDoc, updateDoc, deleteDoc, serverTimestamp }) {
  if (!db || !collection || !doc || !addDoc || !updateDoc || !deleteDoc || !serverTimestamp) {
    throw new TypeError("createExpenseStore 缺少必要的 Firestore 依賴");
  }

  function expensesRef(tripId) {
    if (typeof tripId !== "string" || !tripId.trim()) throw new TypeError("行程 ID 不可為空");
    return collection(db, "trips", tripId, "expenses");
  }

  function normalizeExpense(input = {}) {
    const title = String(input.title ?? "").trim();
    const currency = String(input.currency || "TWD").toUpperCase();
    const amountCents = Number(input.amountCents);
    const payerId = String(input.payerId ?? "").trim();
    const splitWith = Array.isArray(input.splitWith)
      ? [...new Set(input.splitWith.filter((id) => id != null && String(id).trim()).map(String))]
      : [];
    const date = String(input.date ?? "");
    if (!title) throw new TypeError("請輸入消費項目");
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new TypeError("消費金額必須是大於零的整數分");
    if (!/^[A-Z]{3}$/.test(currency)) throw new TypeError("幣別格式不正確");
    if (!payerId) throw new TypeError("請選擇付款成員");
    if (!splitWith.length) throw new TypeError("請至少選擇一位分帳成員");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00`))) throw new TypeError("日期格式不正確");
    const data = { title, amountCents, currency, payerId, splitWith, date, note: String(input.note ?? "").trim() };
    // 只有呼叫端有傳才寫入，平均分攤的舊格式維持不變。
    if (input.shares) {
      data.shares = Object.fromEntries(Object.entries(input.shares).filter(([id, n]) => splitWith.includes(id) && Number.isInteger(n) && n > 1 && n <= 99));
    }
    if (input.category) data.category = String(input.category);
    if (input.kind === "repayment") data.kind = "repayment";
    return data;
  }

  async function create(tripId, input, uid) {
    if (!uid) throw new TypeError("缺少建立者身分");
    const data = normalizeExpense(input);
    return addDoc(expensesRef(tripId), { ...data, createdByUid: uid, createdAt: serverTimestamp() });
  }

  async function update(tripId, expenseId, input) {
    if (typeof expenseId !== "string" || !expenseId.trim()) throw new TypeError("記帳 ID 不可為空");
    const data = normalizeExpense(input);
    await updateDoc(doc(expensesRef(tripId), expenseId), data);
  }

  async function remove(tripId, expenseId) {
    if (typeof expenseId !== "string" || !expenseId.trim()) throw new TypeError("記帳 ID 不可為空");
    await deleteDoc(doc(expensesRef(tripId), expenseId));
  }

  return Object.freeze({ create, update, remove });
}
