// 記帳 UI：支出頁、分帳結算、匯率設定、支出表單、背景與幣別設定 modal。
// 自 app.js 拆出，依賴由 app.js 注入。
import { escapeHtml, cssImageUrl } from "./html-utils.js?v=22p4";
import { CURRENCY_OPTIONS, currencyLabel } from "./currency.js?v=22p4";
import { computeSettlement, shareOf, expensesToCsv, CATEGORIES, categoryOf, summarizeByCategory } from "./expense-settlement.js?v=22p4";

export function createExpensesUi({ state, toast, openModal, closeModal, openConfirm, navigate, myMember, canViewContent, canManageExpense, fmtMoney, fmtCurrencyAmt, todayStr, tripCurrencies, tripFxRates, refreshFxRate, saveTripFxRate, addExpense, updateExpense, deleteExpense, updateTripBackground, updateTripCurrencies, updateTripBudget, canEditItinerary }) {
function memberName(id) {
  const m = state.trip.members.find((x) => x.id === id);
  return m ? m.name : "（已移除的成員）";
}

function budgetSection(fxRates) {
  const { totals, total, missing } = summarizeByCategory(state.expenses, fxRates);
  const budget = Number(state.trip.budgetTWD) || 0;
  const row = (label, value) => `<div class="balance-row"><span>${label}</span><span>${value}</span></div>`;
  const left = budget * 100 - total;
  return `<div class="section-title">分類與預算（台幣）</div>
    ${total || budget || missing.length ? "" : `<div class="empty-hint">尚無支出</div>`}
    ${total || budget || missing.length ? `<div class="card">` : ""}
    ${Object.entries(totals).sort((a, b) => b[1] - a[1]).map(([k, v]) => row(CATEGORIES[k], `NT$${fmtMoney(Math.round(v))}（${Math.round((v / total) * 100)}%）`)).join("")}
    ${budget ? row(`預算 NT$${fmtMoney(budget * 100)}`, `${left < 0 ? "超支" : "剩餘"} NT$${fmtMoney(Math.round(Math.abs(left)))}`) : ""}
    ${missing.length ? `<p class="u-font-size-12px u-color-var-text-muted">尚缺匯率，未計入：${escapeHtml(missing.join("、"))}</p>` : ""}
    ${total || budget || missing.length ? `</div>` : ""}
    ${canEditItinerary() ? `<button class="u-margin-bottom-12px secondary-btn full-width" id="set-budget-btn">設定預算</button>` : ""}`;
}

function renderBudgetModal() {
  openModal("旅行總預算", `
    <div class="form-row"><label>台幣金額（0 代表不設定）</label><input type="number" id="budget-input" min="0" step="1" value="${Number(state.trip.budgetTWD) || 0}"></div>
    <div class="form-actions"><button class="secondary-btn" id="budget-cancel">取消</button><button class="primary-btn" id="budget-ok">儲存</button></div>
  `);
  document.getElementById("budget-cancel").onclick = closeModal;
  document.getElementById("budget-ok").onclick = async () => {
    const value = Math.round(Number(document.getElementById("budget-input").value));
    if (!(value >= 0 && value <= 1000000000)) return toast("請輸入正確金額");
    closeModal();
    try { await updateTripBudget(value); } catch (err) { console.error(err); toast("預算儲存失敗"); }
  };
}

function renderExpensesPage() {
  const root = document.getElementById("app-root");
  const members = state.trip.members;
  const fxRates = tripFxRates();

  // 用到的外幣（有消費紀錄的），排除台幣
  const usedCurrencies = Array.from(new Set(state.expenses.map((e) => e.currency || "TWD"))).filter((c) => c !== "TWD");

  // 依日期分組
  const byDate = {};
  state.expenses.forEach((e) => {
    const key = e.date || "未指定日期";
    (byDate[key] = byDate[key] || []).push(e);
  });
  const dateKeys = Object.keys(byDate).sort();

  const { balanceTWD, transactions, missingCurrencies } = computeSettlement(state.expenses, members, fxRates);

  root.innerHTML = `
    <div class="tabs">
      <button class="tab-btn" id="tab-itinerary">📅 行程</button>
      <button class="tab-btn active" id="tab-expenses">💰 記帳與分帳</button>
    </div>

    ${usedCurrencies.length ? `
      <div class="fx-status-card">
        <div class="fx-status-title">目前使用的幣別匯率</div>
        ${usedCurrencies.map((c) => {
          const info = fxRates[c];
          return `<div class="fx-status-row">
            <span>1 ${escapeHtml(c)} ≈</span>
            <span>
              ${info ? `${info.rate.toFixed(4)} TWD${info.manual ? "（手動）" : "（網路）"}　<span class="fx-updated">${escapeHtml(info.updatedAt)}</span>` : `<span class="fx-missing">尚未取得</span>`}
              <button class="u-margin-left-8px secondary-btn small-btn fx-set-btn" data-currency="${escapeHtml(c)}">設定</button>
            </span>
          </div>`;
        }).join("")}
        <button class="u-margin-top-8px secondary-btn small-btn" id="refresh-fx-btn">🔄 一次查詢全部（網路）</button>
      </div>
    ` : ""}

    ${missingCurrencies.length ? `
      <div class="readonly-banner">⚠️ ${missingCurrencies.map(escapeHtml).join("、")} 還沒有匯率資料，下面的結算金額暫時還沒把這些幣別的消費算進去。可以按上面「設定」用網路查詢或手動輸入。</div>
    ` : ""}

    <div class="section-title">結算總覽</div>
    <div class="card">
      ${members.map((m) => `
        <div class="balance-row">
          <span>${escapeHtml(m.name)}</span>
          <span class="${balanceTWD[m.id] >= 0 ? "u-color-16a34a" : "u-color-var-danger"} u-font-weight-600">
            ${balanceTWD[m.id] > 50 ? `應收 NT$${fmtMoney(balanceTWD[m.id])}` : balanceTWD[m.id] < -50 ? `應付 NT$${fmtMoney(Math.abs(balanceTWD[m.id]))}` : "已結清"}
          </span>
        </div>
      `).join("")}
      <button class="u-margin-top-12px primary-btn full-width" id="open-settlement-btn">🧮 結算（查看建議轉帳方式）</button>
    </div>

    <div class="section-title">旅行支出摘要</div>
    <div class="expense-summary-grid">
      ${Object.entries(state.expenses.filter((e) => e.kind !== "repayment").reduce((totals, e) => { const c = e.currency || "TWD"; totals[c] = (totals[c] || 0) + (Number(e.amountCents) || 0); return totals; }, {})).map(([currency, cents]) => `<div class="card expense-summary-item"><span>${escapeHtml(currency)} 支出</span><strong>${fmtCurrencyAmt(cents, currency)}</strong></div>`).join("") || `<div class="card expense-summary-item"><span>尚無支出</span><strong>—</strong></div>`}
    </div>
    ${budgetSection(fxRates)}
    <div class="section-title">消費明細</div>
    ${state.expenses.length ? `<button class="u-margin-bottom-12px secondary-btn full-width" id="export-csv-btn">匯出 CSV</button>` : ""}
    ${canViewContent() ? `<button class="u-margin-bottom-12px primary-btn full-width" id="add-expense-btn">＋ 新增一筆消費</button>` : ""}
    <div id="expense-list">
      ${dateKeys.length ? dateKeys.map((dk) => {
        const items = byDate[dk];
        // 依幣別分別列小計（不同幣別不會混加）
        const subtotalByCurrency = {};
        items.filter((e) => e.kind !== "repayment").forEach((e) => {
          const c = e.currency || "TWD";
          subtotalByCurrency[c] = (subtotalByCurrency[c] || 0) + e.amountCents;
        });
        const subtotalText = Object.entries(subtotalByCurrency)
          .map(([c, cents]) => fmtCurrencyAmt(cents, c))
          .join("　");
        return `
          <div class="u-margin-bottom-16px">
            <div class="u-display-flex u-justify-content-space-between u-font-size-13px u-color-var-text-muted u-margin-bottom-6px">
              <span>${escapeHtml(dk)}</span><span>小計 ${subtotalText}</span>
            </div>
            ${items.map((e) => {
              const currency = e.currency || "TWD";
              const isForeign = currency !== "TWD";
              const rateInfo = fxRates[currency];
              return `
              <div class="expense-item" data-id="${escapeHtml(e.id)}">
                <div class="expense-top">
                  <span>${escapeHtml(e.title)} ${isForeign ? `<span class="currency-tag">${escapeHtml(currency)}</span>` : ""}</span>
                  <span class="expense-amount">${fmtCurrencyAmt(e.amountCents, currency)}</span>
                </div>
                ${isForeign ? (rateInfo
                  ? `<div class="expense-fx">≈ NT$${fmtMoney(Math.round(e.amountCents * rateInfo.rate))}（依 ${escapeHtml(rateInfo.updatedAt)} 匯率）</div>`
                  : `<div class="expense-fx expense-fx-missing">尚未取得 ${escapeHtml(currency)} 匯率，還沒換算成台幣</div>`
                ) : ""}
                <div class="expense-meta">
                  ${escapeHtml(memberName(e.payerId))} 先付款，由 ${e.splitWith.map((id) => escapeHtml(memberName(id)) + (shareOf(e, id) > 1 ? `×${shareOf(e, id)}` : "")).join("、")} ${e.kind === "repayment" ? "收款（還款）" : "分攤"}
                  ${e.note ? ` · ${escapeHtml(e.note)}` : ""}
                </div>
                ${canManageExpense(e) ? `<div class="u-margin-top-6px u-display-flex u-gap-6px">
                  <span class="secondary-btn small-btn edit-expense-btn" data-id="${escapeHtml(e.id)}">編輯</span>
                  <span class="danger-btn small-btn del-expense-btn" data-id="${escapeHtml(e.id)}">刪除</span>
                </div>` : ""}
              </div>
            `;
            }).join("")}
          </div>
        `;
      }).join("") : `<div class="empty-hint">還沒有任何消費紀錄</div>`}
    </div>
  `;

  document.getElementById("tab-itinerary").onclick = () => navigate(`#/trip/${state.tripId}${state.currentDayId ? "/day/" + state.currentDayId : ""}`);
  document.getElementById("tab-expenses").onclick = () => {};
  const exportBtn = document.getElementById("export-csv-btn");
  if (exportBtn) exportBtn.onclick = () => {
    const url = URL.createObjectURL(new Blob([expensesToCsv(state.expenses, memberName)], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `記帳-${todayStr()}.csv` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const budgetBtn = document.getElementById("set-budget-btn");
  if (budgetBtn) budgetBtn.onclick = renderBudgetModal;
  const addExpenseBtn = document.getElementById("add-expense-btn");
  if (addExpenseBtn) addExpenseBtn.addEventListener("click", () => renderExpenseFormModal(null));
  document.getElementById("open-settlement-btn").addEventListener("click", () => renderSettlementModal(transactions));
  const refreshBtn = document.getElementById("refresh-fx-btn");
  if (refreshBtn) refreshBtn.addEventListener("click", () => handleRefreshRates(usedCurrencies));
  root.querySelectorAll(".fx-set-btn").forEach((btn) => {
    btn.addEventListener("click", () => renderFxRateSettingModal(btn.dataset.currency));
  });
  root.querySelectorAll(".edit-expense-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const expense = state.expenses.find((e) => e.id === btn.dataset.id);
      if (expense && canManageExpense(expense)) renderExpenseFormModal(expense);
    });
  });
  root.querySelectorAll(".del-expense-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const expense = state.expenses.find((e) => e.id === btn.dataset.id);
      if (!expense || !canManageExpense(expense)) return toast("你只能管理自己新增的明細");
      openConfirm("確定要刪除這筆消費紀錄嗎？", async () => {
        await deleteExpense(btn.dataset.id);
      });
    });
  });
}

function renderSettlementModal(transactions) {
  openModal("結算：建議轉帳方式", `
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">已自動精簡成最少的轉帳筆數。</p>
    ${transactions.length ? transactions.map((t, i) => `
      <div class="balance-row">
        <span>${escapeHtml(memberName(t.from))} <span class="settle-arrow">→</span> ${escapeHtml(memberName(t.to))}</span>
        <span class="u-font-weight-700">NT$${fmtMoney(t.amountCents)}</span>
        ${canViewContent() ? `<button class="secondary-btn small-btn repay-btn" data-i="${i}">已還款</button>` : ""}
      </div>
    `).join("") : `<div class="empty-hint">目前帳務已結清 🎉</div>`}
    <div class="form-actions">
      <button class="primary-btn" id="settlement-close-btn">關閉</button>
    </div>
  `);
  document.getElementById("settlement-close-btn").onclick = closeModal;
  document.querySelectorAll(".repay-btn").forEach((btn) => {
    btn.onclick = () => {
      const t = transactions[Number(btn.dataset.i)];
      // openConfirm 的按鈕固定是「確定刪除」，還款另開自己的確認框。
      openModal("確認還款", `
        <p>${escapeHtml(memberName(t.from))} 已還給 ${escapeHtml(memberName(t.to))} NT$${fmtMoney(t.amountCents)}？</p>
        <div class="form-actions"><button class="secondary-btn" id="repay-cancel">取消</button><button class="primary-btn" id="repay-ok">確認已還款</button></div>
      `);
      document.getElementById("repay-cancel").onclick = closeModal;
      document.getElementById("repay-ok").onclick = async () => {
        closeModal();
        await addExpense({ title: "還款", kind: "repayment", amountCents: t.amountCents, currency: "TWD", payerId: t.from, splitWith: [t.to], date: todayStr(), note: "" });
      };
    };
  });
}

function renderFxRateSettingModal(currency) {
  const info = tripFxRates()[currency];
  openModal(`設定 ${escapeHtml(currency)} 匯率`, `
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">
      目前：${info ? `1 ${escapeHtml(currency)} ≈ ${info.rate.toFixed(4)} TWD（${info.manual ? "手動輸入" : "網路查詢"}，${escapeHtml(info.updatedAt)} 更新）` : "尚未設定"}
    </p>
    <button class="secondary-btn full-width" id="fx-auto-btn">🔄 使用網路即時匯率</button>
    <div class="u-margin-18px-0 u-border-top-1px-dashed-var-border"></div>
    <div class="form-row">
      <label>或手動輸入：1 ${escapeHtml(currency)} = 多少台幣？</label>
      <input type="number" min="0" step="0.0001" id="fx-manual-input" placeholder="例如：0.21">
    </div>
    <div class="form-actions">
      <button class="secondary-btn" id="fx-cancel-btn">取消</button>
      <button class="primary-btn" id="fx-manual-save-btn">儲存手動匯率</button>
    </div>
  `);
  document.getElementById("fx-cancel-btn").onclick = closeModal;
  document.getElementById("fx-auto-btn").onclick = async () => {
    const btn = document.getElementById("fx-auto-btn");
    btn.disabled = true;
    btn.textContent = "查詢中...";
    const ok = await refreshFxRate(currency);
    if (ok) {
      closeModal();
      toast("已更新為網路查詢的匯率");
    } else {
      btn.disabled = false;
      btn.textContent = "🔄 使用網路即時匯率";
      toast("查詢失敗，請改用下方手動輸入");
    }
  };
  document.getElementById("fx-manual-save-btn").onclick = async () => {
    const val = parseFloat(document.getElementById("fx-manual-input").value);
    if (!(val > 0)) return toast("請輸入正確的匯率數字");
    await saveTripFxRate(currency, val, true);
    closeModal();
    toast("已儲存手動匯率");
  };
}

async function handleRefreshRates(currencies) {
  const btn = document.getElementById("refresh-fx-btn");
  if (btn) { btn.disabled = true; btn.textContent = "查詢中..."; }
  const failed = [];
  for (const c of currencies) {
    const ok = await refreshFxRate(c);
    if (!ok) failed.push(c);
  }
  if (btn) { btn.disabled = false; btn.textContent = "🔄 查詢／更新匯率"; }
  if (failed.length) {
    renderManualFxModal(failed);
  } else {
    toast("匯率已更新");
  }
}

function renderManualFxModal(currencies) {
  openModal("手動輸入匯率", `
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">自動查詢暫時查不到以下幣別的匯率（常見原因：今天的資料還沒公布），可以先手動輸入，之後隨時可以再按「查詢／更新匯率」重新自動抓取。</p>
    ${currencies.map((c) => `
      <div class="form-row">
        <label>1 ${escapeHtml(c)} = 多少台幣？</label>
        <input type="number" min="0" step="0.0001" id="manual-fx-${escapeHtml(c)}" placeholder="例如：0.21">
      </div>
    `).join("")}
    <div class="form-actions">
      <button class="secondary-btn" id="manual-fx-cancel">取消</button>
      <button class="primary-btn" id="manual-fx-save">儲存</button>
    </div>
  `);
  document.getElementById("manual-fx-cancel").onclick = closeModal;
  document.getElementById("manual-fx-save").onclick = async () => {
    for (const c of currencies) {
      const val = parseFloat(document.getElementById(`manual-fx-${c}`).value);
      if (val > 0) await saveTripFxRate(c, val, true);
    }
    closeModal();
    toast("已儲存手動匯率");
  };
}

function renderExpenseFormModal(existing) {
  if (existing && !canManageExpense(existing)) {
    toast("你只能管理自己新增的明細");
    return;
  }
  const members = state.trip.members;
  const my = myMember();
  const currencies = tripCurrencies();
  const multiCurrency = currencies.length > 1;
  const isEdit = !!existing;
  let splitWith = existing ? [...existing.splitWith] : members.map((m) => m.id); // 預設全員分攤
  const shares = { ...(existing?.shares || {}) };

  openModal(isEdit ? "編輯消費" : "新增消費", `
    <div class="form-row"><label>項目名稱</label><input type="text" id="exp-title" placeholder="例如：午餐" value="${isEdit ? escapeHtml(existing.title) : ""}"></div>
    <div class="u-display-flex u-gap-8px form-row">
      <div class="u-flex-1">
        <label>金額</label>
        <div class="u-display-flex u-gap-8px">
          <input type="number" id="exp-amount" class="u-flex-1" min="0" step="1" placeholder="0" value="${isEdit ? Math.round(existing.amountCents) / 100 : ""}">
          <button type="button" class="secondary-btn" id="exp-calc-btn" aria-label="計算機">🧮</button>
        </div>
        <div id="exp-calc" hidden>
          <div class="calc-display" id="calc-display">0</div>
          <div class="calc-grid">
            ${["7","8","9","÷","4","5","6","×","1","2","3","-","C","0",".","+"].map((k) =>
              `<button type="button" class="calc-key" data-calc="${k}">${k}</button>`).join("")}
            <button type="button" class="calc-key calc-eq" data-calc="=">= 帶入金額</button>
          </div>
        </div>
      </div>
      ${multiCurrency ? `
        <div class="u-width-120px">
          <label>幣別</label>
          <select id="exp-currency">
            ${currencies.map((c) => `<option value="${c}" ${(isEdit ? existing.currency : "TWD") === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
          </select>
        </div>
      ` : `<input type="hidden" id="exp-currency" value="TWD">`}
    </div>
    ${multiCurrency ? `<p class="u-font-size-12px u-color-var-text-muted u-margin-top-6px-2">選外幣的話，不用擔心匯率——先記下來，結算時會統一換算成台幣。</p>` : ""}
    ${existing?.kind === "repayment" ? "" : `<div class="form-row"><label>分類</label><select id="exp-category">
      ${Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}" ${(existing ? categoryOf(existing) : "food") === k ? "selected" : ""}>${v}</option>`).join("")}
    </select></div>`}
    <div class="form-row">
      <label>由誰先付款</label>
      <select id="exp-payer">
        ${members.map((m) => `<option value="${m.id}" ${(isEdit ? existing.payerId === m.id : my && m.id === my.id) ? "selected" : ""}>${escapeHtml(m.name)}</option>`).join("")}
      </select>
    </div>
    <div class="form-row">
      <label>要跟誰分攤（可複選）</label>
      <div class="checkbox-group" id="split-group">
        ${members.map((m) => `<div class="checkbox-chip ${splitWith.includes(m.id) ? "checked" : ""}" data-id="${escapeHtml(m.id)}">${escapeHtml(m.name)}</div>`).join("")}
      </div>
    </div>
    <details class="form-row"><summary>調整份數（預設每人 1 份${Object.values(shares).some((n) => n > 1) ? "，目前有調整" : ""}）</summary><div id="share-list"></div></details>
    <div class="form-row"><label>日期</label><input type="date" id="exp-date" value="${isEdit ? escapeHtml(existing.date) : todayStr()}"></div>
    <div class="form-row"><label>備註（選填）</label><input type="text" id="exp-note" value="${isEdit ? escapeHtml(existing.note || "") : ""}"></div>
    <div class="form-actions">
      ${isEdit ? `<button class="u-margin-right-auto danger-btn" id="exp-delete">刪除</button>` : ""}
      <button class="secondary-btn" id="exp-cancel">取消</button>
      <button class="primary-btn" id="exp-confirm">${isEdit ? "儲存" : "新增"}</button>
    </div>
  `);

  const renderShares = () => {
    const box = document.getElementById("share-list");
    box.innerHTML = splitWith.map((id) => `<div class="balance-row"><span>${escapeHtml(memberName(id))}</span><span>
      <button type="button" class="secondary-btn small-btn" data-id="${escapeHtml(id)}" data-step="-1">－</button>
      <b>${shareOf({ shares }, id)}</b> 份
      <button type="button" class="secondary-btn small-btn" data-id="${escapeHtml(id)}" data-step="1">＋</button></span></div>`).join("");
    box.querySelectorAll("[data-step]").forEach((b) => {
      b.onclick = () => {
        const id = b.dataset.id;
        shares[id] = Math.min(99, Math.max(1, shareOf({ shares }, id) + Number(b.dataset.step)));
        renderShares();
      };
    });
  };
  renderShares();

  document.querySelectorAll("#split-group .checkbox-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const id = chip.dataset.id;
      if (splitWith.includes(id)) {
        if (splitWith.length === 1) return toast("至少要有一人分攤");
        splitWith = splitWith.filter((x) => x !== id);
        chip.classList.remove("checked");
      } else {
        splitWith.push(id);
        chip.classList.add("checked");
      }
      renderShares();
    });
  });

  // 計算機：四則運算，= 帶入金額欄
  let calcExpr = "";
  const calcDisp = document.getElementById("calc-display");
  const calcEval = (expr) => {
    const tokens = expr.match(/\d+(?:\.\d+)?|[+\-×÷]/g) || [];
    if (!tokens.length) return 0;
    let vals = [parseFloat(tokens[0])], ops = [];
    for (let i = 1; i + 1 < tokens.length; i += 2) {
      const op = tokens[i], n = parseFloat(tokens[i + 1]);
      if (op === "×") vals[vals.length - 1] *= n;
      else if (op === "÷") vals[vals.length - 1] = n === 0 ? 0 : vals[vals.length - 1] / n;
      else { ops.push(op); vals.push(n); }
    }
    let r = vals[0];
    ops.forEach((op, i) => { r = op === "+" ? r + vals[i + 1] : r - vals[i + 1]; });
    return Math.round(r * 100) / 100;
  };
  document.getElementById("exp-calc-btn").onclick = () => {
    const box = document.getElementById("exp-calc");
    box.hidden = !box.hidden;
    if (!box.hidden) {
      const cur = document.getElementById("exp-amount").value;
      calcExpr = cur || "";
      calcDisp.textContent = calcExpr || "0";
    }
  };
  document.querySelectorAll("[data-calc]").forEach((b) => {
    b.onclick = () => {
      const k = b.dataset.calc;
      if (k === "C") calcExpr = "";
      else if (k === "=") {
        const v = calcEval(calcExpr);
        if (v > 0) document.getElementById("exp-amount").value = v;
        calcExpr = v ? String(v) : "";
        document.getElementById("exp-calc").hidden = true;
      } else if ("+-×÷".includes(k)) {
        if (calcExpr && !"+-×÷".includes(calcExpr.slice(-1))) calcExpr += k;
      } else calcExpr += k;
      calcDisp.textContent = calcExpr || "0";
    };
  });

  document.getElementById("exp-cancel").onclick = closeModal;
  if (isEdit) {
    document.getElementById("exp-delete").onclick = () => {
      openConfirm("確定要刪除這筆消費紀錄嗎？", async () => {
        closeModal();
        await deleteExpense(existing.id);
      });
    };
  }
  document.getElementById("exp-confirm").onclick = async () => {
    const title = document.getElementById("exp-title").value.trim();
    const amount = parseFloat(document.getElementById("exp-amount").value);
    const currency = document.getElementById("exp-currency").value;
    const payerId = document.getElementById("exp-payer").value;
    const date = document.getElementById("exp-date").value;
    const note = document.getElementById("exp-note").value.trim();
    const category = document.getElementById("exp-category")?.value;
    if (!title) return toast("請輸入項目名稱");
    if (!amount || amount <= 0) return toast("請輸入正確金額");
    if (!splitWith.length) return toast("請至少選擇一位分攤者");

    const amountCents = Math.round(amount * 100);
    closeModal();
    const extra = existing?.shares || splitWith.some((id) => shareOf({ shares }, id) > 1) ? { shares } : {};
    if (category) extra.category = category;

    if (isEdit) {
      await updateExpense(existing.id, { title, amountCents, currency, payerId, splitWith, date, note, ...extra });
    } else {
      await addExpense({ title, amountCents, currency, payerId, splitWith, date, note, ...extra });
    }

    // 如果是這趟行程第一次用到這個幣別，順手先查一次匯率（失敗也沒關係，結算頁隨時可以再查／手動輸入）
    if (currency !== "TWD" && !tripFxRates()[currency]) {
      refreshFxRate(currency);
    }
  };
}


// ------------------------------------------------------------
// 貨幣設定（僅統籌人 owner 可操作）
// ------------------------------------------------------------
// ------------------------------------------------------------
// 背景圖片設定（僅統籌人 owner 可操作；存在行程資料裡，大家看到的都一樣）
// ------------------------------------------------------------
function renderBackgroundSettingsModal() {
  const currentUrl = state.trip.backgroundImageUrl || "";
  const currentDim = state.trip.backgroundDim ?? 30;

  openModal("背景圖片設定", `
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">
      設定整個行程頁面的背景圖片，貼上圖片網址即可（跟景點插圖一樣是用連結，不是上傳檔案）。這是存在行程資料裡的，所以同行的每個人打開這個行程都會看到同一張背景。
    </p>
    <div class="form-row">
      <label>圖片網址</label>
      <input type="text" id="bg-url-input" placeholder="https://..." value="${escapeHtml(currentUrl)}">
    </div>
    <div class="form-row">
      <label>背景暗化程度（讓文字更好讀）</label>
      <input type="range" id="bg-dim-input" min="0" max="80" step="5" value="${currentDim}" class="u-width-100">
    </div>
    <div id="bg-preview" class="u-height-120px u-border-radius-var-radius-sm u-border-1px-solid-var-border u-background-size-cover u-background-position-center u-margin-bottom-6px"></div>
    <div class="form-actions">
      <button class="danger-btn" id="bg-clear-btn">清除背景</button>
      <button class="secondary-btn" id="bg-cancel-btn">取消</button>
      <button class="primary-btn" id="bg-save-btn">儲存</button>
    </div>
  `);

  const preview = document.getElementById("bg-preview");
  const urlInput = document.getElementById("bg-url-input");
  const dimInput = document.getElementById("bg-dim-input");
  const updatePreview = () => {
    const url = urlInput.value.trim();
    const dim = Number(dimInput.value);
    const image = cssImageUrl(url);
    preview.style.backgroundImage = image === "none"
      ? "none"
      : `linear-gradient(rgba(0,0,0,${dim / 100}), rgba(0,0,0,${dim / 100})), ${image}`;
  };
  updatePreview();
  urlInput.addEventListener("input", updatePreview);
  dimInput.addEventListener("input", updatePreview);

  document.getElementById("bg-cancel-btn").onclick = closeModal;
  document.getElementById("bg-clear-btn").onclick = async () => {
    await updateTripBackground("", 30);
    closeModal();
    toast("已清除背景圖片");
  };
  document.getElementById("bg-save-btn").onclick = async () => {
    const url = urlInput.value.trim();
    const dim = Number(dimInput.value);
    const saved = await updateTripBackground(url, dim);
    if (!saved) return;
    closeModal();
    toast(url ? "已更新背景圖片" : "已清除背景圖片");
  };
}

function renderCurrencySettingsModal() {
  let selected = new Set(tripCurrencies());
  selected.add("TWD"); // 結算一律以台幣為準，所以永遠包含

  openModal("貨幣設定", `
    <p class="u-font-size-13px u-color-var-text-muted u-margin-top-0">
      勾選這趟行程會用到的貨幣。新增消費時，只會列出這裡勾選的貨幣可以選。台幣是結算的基準幣別，會固定顯示。
    </p>
    <div class="checkbox-group" id="currency-checkbox-group">
      ${CURRENCY_OPTIONS.map((c) => `
        <div class="checkbox-chip ${selected.has(c.code) ? "checked" : ""} ${c.code === "TWD" ? "locked" : ""}" data-code="${c.code}">
          ${escapeHtml(currencyLabel(c.code))}
        </div>
      `).join("")}
    </div>
    <p class="u-font-size-12px u-color-var-text-muted u-margin-top-10px">
      非台幣消費會在新增當下，依「消費日期」自動查詢當天匯率換算成台幣一起記錄；若查詢失敗，會請新增消費的人手動輸入匯率。
    </p>
    <div class="form-actions">
      <button class="secondary-btn" id="currency-cancel">取消</button>
      <button class="primary-btn" id="currency-save">儲存</button>
    </div>
  `);
  document.querySelectorAll("#currency-checkbox-group .checkbox-chip").forEach((chip) => {
    if (chip.dataset.code === "TWD") return; // 台幣鎖定，不能取消
    chip.addEventListener("click", () => {
      const code = chip.dataset.code;
      if (selected.has(code)) {
        selected.delete(code);
        chip.classList.remove("checked");
      } else {
        selected.add(code);
        chip.classList.add("checked");
      }
    });
  });
  document.getElementById("currency-cancel").onclick = closeModal;
  document.getElementById("currency-save").onclick = async () => {
    await updateTripCurrencies(Array.from(selected));
    closeModal();
    toast("已更新貨幣設定");
  };
}

// ------------------------------------------------------------
// 管理成員與權限（僅統籌人 owner 可操作）
// ------------------------------------------------------------

return { renderExpensesPage, renderBackgroundSettingsModal, renderCurrencySettingsModal };
}
