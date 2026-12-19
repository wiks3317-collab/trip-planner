// Firestore 即時監聽生命週期管理。
// 同一 key 僅保留一個 listener；解除後即使舊回呼已排入佇列，也不再向畫面送出資料。
export function createListenerRegistry(onSnapshot) {
  if (typeof onSnapshot !== "function") throw new TypeError("createListenerRegistry 需要 onSnapshot 函式");
  const active = new Map();

  function clear(key) {
    const entry = active.get(key);
    if (!entry) return;
    active.delete(key);
    entry.active = false;
    try { entry.unsubscribe(); } catch (error) { console.warn(`[listener:${key}] 解除監聽失敗`, error); }
  }

  function subscribe(key, source, next, error, options) {
    if (typeof key !== "string" || !key.trim()) throw new TypeError("監聽 key 不可為空");
    if (typeof next !== "function") throw new TypeError("監聽 callback 必須是函式");
    clear(key);
    const entry = { active: true, unsubscribe: () => {} };
    active.set(key, entry);
    const guardedNext = (snapshot) => {
      if (entry.active && active.get(key) === entry) next(snapshot);
    };
    const guardedError = (err) => {
      if (entry.active && active.get(key) === entry) {
        clear(key);
        if (typeof error === "function") error(err);
        else console.error(`[listener:${key}] 即時監聽中斷`, err);
      }
    };
    try {
      const unsubscribe = options
        ? onSnapshot(source, options, guardedNext, guardedError)
        : onSnapshot(source, guardedNext, guardedError);
      entry.unsubscribe = typeof unsubscribe === "function" ? unsubscribe : () => {};
      // 防止測試替身或特殊實作在 onSnapshot 回傳前同步觸發 error。
      if (!entry.active) entry.unsubscribe();
    } catch (err) {
      clear(key);
      throw err;
    }
    return () => { if (active.get(key) === entry) clear(key); };
  }

  function clearAll() { [...active.keys()].forEach(clear); }
  function has(key) { return active.has(key); }
  function keys() { return [...active.keys()]; }
  return Object.freeze({ subscribe, clear, clearAll, has, keys });
}
