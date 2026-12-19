// 貨幣與匯率模組：只處理幣別資料及外部匯率查詢，不依賴畫面狀態。
export const CURRENCY_OPTIONS = [
  { code: "TWD", label: "新台幣" },
  { code: "JPY", label: "日圓" },
  { code: "USD", label: "美金" },
  { code: "EUR", label: "歐元" },
  { code: "KRW", label: "韓元" },
  { code: "CNY", label: "人民幣" },
  { code: "HKD", label: "港幣" },
  { code: "THB", label: "泰銖" },
  { code: "GBP", label: "英鎊" },
  { code: "AUD", label: "澳幣" },
  { code: "SGD", label: "新加坡幣" },
  { code: "MYR", label: "馬來西亞幣" },
  { code: "PHP", label: "菲律賓披索" },
  { code: "VND", label: "越南盾" },
  { code: "IDR", label: "印尼盾" },
  { code: "MOP", label: "澳門幣" },
  { code: "CAD", label: "加拿大幣" },
  { code: "CHF", label: "瑞士法郎" },
];

const CURRENCY_CODES = new Set(CURRENCY_OPTIONS.map(({ code }) => code));

export function currencyLabel(code) {
  const currency = CURRENCY_OPTIONS.find((item) => item.code === code);
  return currency ? `${currency.code} ${currency.label}` : String(code || "");
}

// 回傳 1 單位外幣兌換成多少 TWD；查不到則回傳 null。
export async function fetchExchangeRate(dateStr, fromCurrency) {
  if (!CURRENCY_CODES.has(fromCurrency)) return null;
  if (fromCurrency === "TWD") return 1;

  // 日期只接受 YYYY-MM-DD 或 latest，避免把非預期字串帶入請求路徑。
  const dateSeg = dateStr || "latest";
  if (dateSeg !== "latest" && !/^\d{4}-\d{2}-\d{2}$/.test(dateSeg)) return null;
  const from = fromCurrency.toLowerCase();
  const urls = [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${dateSeg}/v1/currencies/${from}.json`,
    `https://${dateSeg}.currency-api.pages.dev/v1/currencies/${from}.json`,
  ];

  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const response = await fetch(url, { signal: controller.signal, mode: "cors", credentials: "omit" });
      if (!response.ok) continue;
      const data = await response.json();
      const rate = data?.[from]?.twd;
      if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) return rate;
    } catch {
      // 第一個來源失敗時嘗試備援來源。
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
