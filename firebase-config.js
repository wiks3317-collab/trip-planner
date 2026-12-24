// ============================================================
// Firebase 設定檔
// 專案設定值集中在 firebase-options.js；要換成自己的 Firebase 專案，
// 改該檔即可（值在 Firebase 主控台 > 專案設定 > 你的應用程式 可以找到）
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  linkWithPopup,
  signInWithRedirect,
  linkWithRedirect,
  getRedirectResult,
  signInWithCredential,
  reauthenticateWithPopup,
  reauthenticateWithRedirect,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app-check.js";
import { firebaseConfig, appCheckSiteKey } from "./firebase-options.js?v=21p53"; // 設定值集中在 firebase-options.js

const app = initializeApp(firebaseConfig);

// v21p5：App Check。必須在 getFirestore／getAuth 之前初始化。
// 金鑰留空時完全略過，不影響現有功能；本機開發（localhost）自動使用 debug token。
if (appCheckSiteKey) {
  if (["localhost", "127.0.0.1"].includes(location.hostname)) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey), isTokenAutoRefreshEnabled: true });
}
// v21p6：離線支援。啟用 Firestore 本機持久快取（IndexedDB）：
//  - 看過的行程斷網也能開；離線時的新增／修改會先存在這台裝置，恢復網路後自動上傳並讓其他人看到。
//  - 多分頁管理器：同一個瀏覽器開多個分頁不會互相搶快取。
// 瀏覽器不支援 IndexedDB（或初始化失敗）時退回原本「僅記憶體」的行為，網站照常可用，只是沒有離線功能。
let db;
let offlineCacheMode = "memory";
try {
  if (typeof indexedDB === "undefined" || !indexedDB) throw new Error("此瀏覽器沒有 IndexedDB");
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
  offlineCacheMode = "persistent";
} catch (err) {
  console.warn("[offline] 無法啟用本機快取，改用僅記憶體模式：", err);
  db = getFirestore(app);
}
const auth = getAuth(app);

// v21p18：改用 Google 帳號登入（取代匿名登入）。
// 同一個 Google 帳號在任何裝置登入，Firebase 都會給同一個 UID，所以不必再手動抓／綁定裝置 UID。
//
// authReady：Firebase 還原完登入狀態後 resolve。
//   - 已登入（Google，或舊版遺留的匿名身份）→ resolve(user)
//   - 尚未登入 → resolve(null)，由 app.js 顯示「用 Google 登入」畫面
let authReadyResolve;
let authReadySettled = false;
export const authReady = new Promise((res) => (authReadyResolve = (value) => {
  if (authReadySettled) return;
  authReadySettled = true;
  res(value);
}));

// iOS PWA（加到主畫面的 standalone 模式）popup 常被擋或跳到 Safari 且狀態不回傳，
// 因此 standalone 時改用 redirect 流程；回到頁面後在這裡取回結果。
// 匿名身份 link 時若 Google 帳號已綁過別的 UID，getRedirectResult 會丟
// credential-already-in-use，這時比照 popup 流程改登入既有帳號，
// 並把舊匿名 UID 存進 localStorage 供畫面提示（與 popup 流程的 previousUid 相同用途）。
export function isStandalonePwa() {
  return navigator.standalone === true
    || (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches);
}
let redirectSettled = false;
const redirectDone = (async () => {
  try {
    await getRedirectResult(auth);
  } catch (err) {
    if (err && (err.code === "auth/credential-already-in-use" || err.code === "auth/email-already-in-use")) {
      const cred = GoogleAuthProvider.credentialFromError(err);
      const prevUid = auth.currentUser && auth.currentUser.isAnonymous ? auth.currentUser.uid : null;
      if (cred) {
        if (prevUid) { try { localStorage.setItem("tp_prev_anon_uid", prevUid); } catch { /* ignore */ } }
        await signInWithCredential(auth, cred).catch((e) => console.error("[auth] redirect 後改登入既有帳號失敗", e));
      }
    } else if (err) {
      console.error("[auth] getRedirectResult 失敗", err);
      try { sessionStorage.setItem("tp_redirect_auth_error", err.code || err.message || String(err)); } catch { /* ignore */ }
    }
  } finally {
    redirectSettled = true;
  }
})();

let firstAuthUser;
let firstAuthSeen = false;
onAuthStateChanged(auth, (user) => {
  clearTimeout(authTimeout);
  if (!firstAuthSeen) { firstAuthSeen = true; firstAuthUser = user || null; }
  if (redirectSettled) authReadyResolve(auth.currentUser || user || null);
});
redirectDone.then(() => {
  if (firstAuthSeen) authReadyResolve(auth.currentUser || firstAuthUser || null);
});

const authTimeout = setTimeout(() => {
  if (!authReadySettled) {
    console.error("登入狀態逾時：8 秒內沒有完成 Firebase Authentication 初始化");
    authReadyResolve(null);
  }
}, 8000);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

// Google 登入。
//  - 目前是「舊版匿名身份」：用 linkWithPopup 把 Google 帳號綁到同一個 UID 上，
//    原本的行程、成員權限完全不變（升級，不是換人）。
//  - 若這個 Google 帳號之前已經在別台裝置登入過（綁過別的 UID），就改成登入那個既有帳號，
//    並回傳 previousUid（舊匿名 UID），讓畫面提示使用者。
export async function googleSignIn() {
  const cur = auth.currentUser;
  if (isStandalonePwa()) {
    // redirect 會離開頁面，函式不會 resolve 回結果；回來後由上方 getRedirectResult 處理，
    // authReady 會等它完成才 resolve，畫面自然進入登入後狀態。
    if (cur && cur.isAnonymous) await linkWithRedirect(cur, googleProvider);
    else await signInWithRedirect(auth, googleProvider);
    return { user: null, linked: false, previousUid: null, redirecting: true };
  }
  if (cur && cur.isAnonymous) {
    try {
      const r = await linkWithPopup(cur, googleProvider);
      return { user: r.user, linked: true, previousUid: null };
    } catch (err) {
      if (err.code === "auth/credential-already-in-use" || err.code === "auth/email-already-in-use") {
        const cred = GoogleAuthProvider.credentialFromError(err);
        if (!cred) throw err;
        const previousUid = cur.uid;
        const r = await signInWithCredential(auth, cred);
        return { user: r.user, linked: false, previousUid };
      }
      if (err.code === "auth/popup-blocked" || err.code === "auth/popup-closed-by-user") {
        // App 內建瀏覽器（LINE 等）常擋 popup，改走 redirect 流程
        await linkWithRedirect(cur, googleProvider);
        return { user: null, linked: false, previousUid: null, redirecting: true };
      }
      throw err;
    }
  }
  try {
    const r = await signInWithPopup(auth, googleProvider);
    return { user: r.user, linked: false, previousUid: null };
  } catch (err) {
    if (err.code === "auth/popup-blocked" || err.code === "auth/popup-closed-by-user") {
      await signInWithRedirect(auth, googleProvider);
      return { user: null, linked: false, previousUid: null, redirecting: true };
    }
    throw err;
  }
}

// 高風險操作（移除成員／改權限／核准加入）前的重新驗證：
export async function reauthenticateGoogle() {
  const cur = auth.currentUser;
  if (!cur) throw new Error("尚未登入");
  if (cur.isAnonymous) {
    // 舊版匿名身份沒有 Google 憑證可重新驗證；改走連結 Google 帳號（同一個 UID，
    // 行程與權限不變），連結成功同時刷新 auth_time。
    const r = await googleSignIn();
    if (r.redirecting) return { redirecting: true };
    if (!auth.currentUser || auth.currentUser.uid !== cur.uid) {
      throw new Error("重新驗證的帳號與目前登入身份不同，已取消操作");
    }
    await auth.currentUser.getIdToken(true);
    return { redirecting: false };
  }
  const provider = new GoogleAuthProvider();
  // login_hint 讓 Google 預選目前帳號；reauthenticate 本身也會擋下換帳號。
  if (cur.email) provider.setCustomParameters({ login_hint: cur.email });
  if (isStandalonePwa()) {
    // standalone PWA popup 不可靠，改走 redirect；頁面會離開，操作不會自動續行，
    // 回來後請重新執行一次（auth_time 已刷新，屆時不會再要求驗證）。
    await reauthenticateWithRedirect(cur, provider);
    return { redirecting: true };
  }
  const r = await reauthenticateWithPopup(cur, provider);
  if (r.user.uid !== cur.uid) throw new Error("重新驗證的帳號與目前登入身份不同，已取消操作");
  // 強制刷新 ID token，讓 Firestore Rules 立刻看到新的 auth_time。
  await r.user.getIdToken(true);
  return { redirecting: false };
}

export async function appSignOut() {
  await signOut(auth);
}

// 不把 db/auth 暴露到全域（Firestore Rules 才是防線，但減少被注入腳本直接操作的機會）；
// 本機除錯需要時才掛上。
if (["localhost", "127.0.0.1"].includes(location.hostname)) {
  window.__FIREBASE__ = { app, db, auth, offlineCacheMode };
}
export { app, db, auth, offlineCacheMode };
