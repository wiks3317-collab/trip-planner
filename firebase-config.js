// ============================================================
// Firebase 設定檔
// 請依照 README.md 的教學，建立你自己的 Firebase 專案後，
// 把下面的設定值換成你自己的（在 Firebase 主控台 > 專案設定 > 你的應用程式 可以找到）
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  linkWithPopup,
  signInWithCredential,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";

import { initializeAppCheck, ReCaptchaV3Provider } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app-check.js";
import { firebaseConfig, appCheckSiteKey } from "./firebase-options.js"; // 設定值集中在 firebase-options.js

const app = initializeApp(firebaseConfig);

// v21p5：App Check。必須在 getFirestore／getAuth 之前初始化。
// 金鑰留空時完全略過，不影響現有功能；本機開發（localhost）自動使用 debug token。
if (appCheckSiteKey) {
  if (["localhost", "127.0.0.1"].includes(location.hostname)) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  initializeAppCheck(app, { provider: new ReCaptchaV3Provider(appCheckSiteKey), isTokenAutoRefreshEnabled: true });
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

onAuthStateChanged(auth, (user) => {
  clearTimeout(authTimeout);
  authReadyResolve(user || null);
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
      throw err;
    }
  }
  const r = await signInWithPopup(auth, googleProvider);
  return { user: r.user, linked: false, previousUid: null };
}

export async function appSignOut() {
  await signOut(auth);
}

window.__FIREBASE__ = { app, db, auth, offlineCacheMode };
export { app, db, auth, offlineCacheMode };
