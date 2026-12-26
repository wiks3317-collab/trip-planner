// 全站共用的 Firebase 設定：firebase-config.js 與 admin-firebase-config.js 都從這裡讀取，只需維護這一份。
export const firebaseConfig = {
  apiKey: "AIzaSyBVxVdsmkpKATI81D_uiJdIk9bp5lhngdk",
  // Firebase Hosting 上用同網域認證（PWA 登入才不會被 iOS 跨網域擋掉）
  authDomain: (typeof location !== "undefined"
    && /(\.web\.app|\.firebaseapp\.com)$/.test(location.hostname))
    ? location.hostname
    : "my-trip-planner-d1b84.firebaseapp.com",
  projectId: "my-trip-planner-d1b84",
  storageBucket: "my-trip-planner-d1b84.firebasestorage.app",
  messagingSenderId: "1098126379589",
  appId: "1:1098126379589:web:69cc751290a9374011b12c"
};

// 前端設定值是公開識別資訊，不是伺服器密鑰；真正的存取保護由 Rules、App Check 與 API 限制負責。
const requiredFirebaseFields = ["apiKey", "authDomain", "projectId", "appId"];
const missingFirebaseFields = requiredFirebaseFields.filter((key) => !String(firebaseConfig[key] || "").trim());
if (missingFirebaseFields.length) {
  throw new Error(`Firebase 設定不完整，缺少：${missingFirebaseFields.join(", ")}`);
}

// Firebase App Check（reCAPTCHA v3）網站金鑰。留空 = 不啟用（網站照常運作）。
// 設定步驟見 README「v21p5 安全補強：App Check」。這是「網站金鑰」，本來就可公開，不是密鑰。
export const appCheckSiteKey = "6Led2E0uAAAAADQkgavirfK13c9kxYLvi_90glEv";
