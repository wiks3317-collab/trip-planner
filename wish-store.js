// 許願池留言 Firestore CRUD 模組。
// 不處理登入、角色與畫面；寫入函式由 app.js 注入，沿用 optimistic 離線寫入。
export function createWishStore({ db, collection, doc, addDoc, updateDoc, deleteDoc, serverTimestamp }) {
  const required = { db, collection, doc, addDoc, updateDoc, deleteDoc, serverTimestamp };
  for (const [name, value] of Object.entries(required)) {
    if (name === "db" ? !value : typeof value !== "function") {
      throw new TypeError(`createWishStore 缺少必要依賴：${name}`);
    }
  }

  function wishesRef(tripId, dayId, spotId) {
    if (![tripId, dayId, spotId].every((v) => typeof v === "string" && v.trim())) {
      throw new TypeError("行程、天數及景點 ID 不可為空");
    }
    return collection(db, "trips", tripId, "days", dayId, "spots", spotId, "wishes");
  }

  async function create(tripId, dayId, spotId, input, author = {}) {
    const uid = author.uid || null;
    const member = author.member || null;
    return addDoc(wishesRef(tripId, dayId, spotId), {
      text: input.text || "",
      imageUrl: input.imageUrl || null,
      mapUrl: input.mapUrl || null,
      mapAddress: input.mapAddress || null,
      authorId: member ? member.id : null,
      authorUid: uid,
      authorName: member ? member.name : "匿名旅伴",
      createdAt: serverTimestamp(),
    });
  }

  async function update(tripId, dayId, spotId, wishId, data) {
    if (typeof wishId !== "string" || !wishId.trim()) throw new TypeError("留言 ID 不可為空");
    await updateDoc(doc(wishesRef(tripId, dayId, spotId), wishId), data);
  }

  async function remove(tripId, dayId, spotId, wishId) {
    if (typeof wishId !== "string" || !wishId.trim()) throw new TypeError("留言 ID 不可為空");
    await deleteDoc(doc(wishesRef(tripId, dayId, spotId), wishId));
  }

  return Object.freeze({ create, update, remove });
}
