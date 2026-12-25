// 成員名稱解析：資料裡存的是建立當下的名稱快照（例如許願池留言的 authorName），
// 顯示時以成員 id／UID 對照目前成員清單的最新名稱，改名後舊資料不用逐筆改寫。
// 成員已離開行程時才退回快照名稱。

export function memberUidsOf(member) {
  let raw = member?.uids;
  // 相容 Firebase Console 可能誤存成 JSON 字串的情況（與 app.js memberUids 相同處理）
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      raw = Array.isArray(parsed) ? parsed : [raw];
    } catch {
      raw = raw.trim() ? [raw] : [];
    }
  }
  const values = Array.isArray(raw) ? [...raw] : [];
  if (member?.uid && !values.includes(member.uid)) values.unshift(member.uid);
  return [...new Set(values.filter((uid) => typeof uid === "string" && uid.trim()))];
}

// 許願池留言作者顯示名稱：先以 authorId 找成員，找不到再以 authorUid 對照綁定 UID，
// 都找不到（成員已移除／匿名）才用建立當下的 authorName 快照。
export function resolveWishAuthorName(wish, members) {
  const list = Array.isArray(members) ? members : [];
  const byId = wish?.authorId ? list.find((m) => m.id === wish.authorId) : null;
  if (byId?.name) return byId.name;
  const byUid = wish?.authorUid
    ? list.find((m) => memberUidsOf(m).includes(wish.authorUid))
    : null;
  if (byUid?.name) return byUid.name;
  // 最後備援：留言的 authorId/authorUid 對不到目前任何成員時（例如成員被移除後
  // 用新帳號重新加入、id 與 UID 都換了），用改名時記錄的舊名 previousNames 對照快照。
  const snapshot = typeof wish?.authorName === "string" ? wish.authorName.trim() : "";
  if (snapshot) {
    const byPrevious = list.find((m) => Array.isArray(m.previousNames)
      && m.previousNames.some((n) => typeof n === "string" && n.trim() === snapshot));
    if (byPrevious?.name) return byPrevious.name;
  }
  return wish?.authorName || "匿名旅伴";
}

// Gmail 預先指派：統籌人把 email 指派給成員欄位，對方用該帳號登入即自動綁定。
export function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : "";
}
export function memberEmailsOf(member) {
  const raw = Array.isArray(member?.emails) ? member.emails : [];
  return [...new Set(raw.map(normalizeEmail).filter(Boolean))];
}
export function findMemberByEmail(members, email) {
  const target = normalizeEmail(email);
  if (!target) return null;
  return (Array.isArray(members) ? members : [])
    .find((m) => m.permission !== "owner" && memberEmailsOf(m).includes(target)) || null;
}
