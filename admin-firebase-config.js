// ============================================================
// 管理員後台專用 Firebase 設定檔（admin.html 專用）
//
// 這份檔案跟 firebase-config.js 是分開的、各自獨立初始化：
// - firebase-config.js／app.js：一般使用者頁面，用「匿名登入」。
// - admin-firebase-config.js／admin.js：管理員後台，用「Google 登入」。
// 兩者互不影響：一般使用者完全不會載入這份檔案，這份檔案也不會
// 動到 app.js 既有的任何邏輯。
//
// ⚠️ 请把下面 firebaseConfig 換成跟 firebase-config.js 裡「完全相同」的
// 那組設定值（同一個 Firebase 專案）。兩份檔案目前是各自獨立維護，
// 如果之後在 Firebase 主控台建立了新的網頁應用程式設定，記得兩份都要更新。
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getFirestore,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  reauthenticateWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app-check.js";
import { firebaseConfig, appCheckSiteKey } from "./firebase-options.js?v=21p50"; // 設定值集中在 firebase-options.js

// 用不同的 app 名稱（"admin"）初始化，避免萬一同一個瀏覽器分頁裡
// 同時載入到一般頁面邏輯時互相干擾（正常情況下 admin.html 與
// index.html 是完全不同的頁面，不會同時存在，這只是多一層保險）。
const adminApp = initializeApp(firebaseConfig, "admin");
// v21p5：App Check（金鑰留空則略過），必須在 getFirestore／getAuth 之前初始化。
if (appCheckSiteKey) {
  if (["localhost", "127.0.0.1"].includes(location.hostname)) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  initializeAppCheck(adminApp, { provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey), isTokenAutoRefreshEnabled: true });
}
const db = getFirestore(adminApp);
const auth = getAuth(adminApp);
const googleProvider = new GoogleAuthProvider();

// popup 被擋（App 內建瀏覽器）時改走 redirect；回來後取回結果，
// onAuthStateChanged 會自然接手顯示後台。
getRedirectResult(auth).catch(() => {});

async function adminSignIn() {
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    return cred.user;
  } catch (err) {
    if (err.code === "auth/popup-blocked" || err.code === "auth/popup-closed-by-user") {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    throw err;
  }
}

// 高風險操作重新驗證：用 reauthenticate（而非重新 signIn）確保還是同一個管理員帳號，
// 不會在驗證過程中被換成另一個 Google 帳號。
async function adminReauthenticate() {
  const cur = auth.currentUser;
  if (!cur) throw new Error("尚未登入");
  const provider = new GoogleAuthProvider();
  if (cur.email) provider.setCustomParameters({ login_hint: cur.email });
  const cred = await reauthenticateWithPopup(cur, provider);
  if (cred.user.uid !== cur.uid) throw new Error("重新驗證的帳號與目前登入身份不同，已取消操作");
  await cred.user.getIdToken(true);
  return cred.user;
}

async function adminSignOut() {
  await signOut(auth);
}

export { adminApp, db, auth, googleProvider, adminSignIn, adminReauthenticate, adminSignOut, onAuthStateChanged };
