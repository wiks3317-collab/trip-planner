// 行程天數與景點 Firestore CRUD 模組。
// 寫入函式由 app.js 注入（包含 optimistic 離線包裝），此模組不自行建立 Firebase 連線。
export function createItineraryStore({
  db, collection, doc, getDoc, getDocs, addDoc, updateDoc, writeBatch, serverTimestamp,
  placeToFields, spotToPlace,
}) {
  const required = { db, collection, doc, getDoc, getDocs, addDoc, updateDoc, writeBatch, serverTimestamp, placeToFields, spotToPlace };
  for (const [name, value] of Object.entries(required)) {
    if (typeof value !== "function" && name !== "db") throw new TypeError(`createItineraryStore 缺少必要依賴：${name}`);
    if (name === "db" && !value) throw new TypeError("createItineraryStore 缺少必要依賴：db");
  }

  const daysRef = (tripId) => collection(db, "trips", tripId, "days");
  const dayRef = (tripId, dayId) => doc(daysRef(tripId), dayId);
  const spotsRef = (tripId, dayId) => collection(dayRef(tripId, dayId), "spots");
  const spotRef = (tripId, dayId, spotId) => doc(spotsRef(tripId, dayId), spotId);
  const wishesRef = (tripId, dayId, spotId) => collection(spotRef(tripId, dayId, spotId), "wishes");

  async function createDay(tripId, title, date, nextOrder = 0) {
    const ref = await addDoc(daysRef(tripId), {
      title, date: date || "", order: nextOrder, blocks: [], blocksVersion: 0, createdAt: serverTimestamp(),
    });
    return ref.id;
  }
  async function updateDayMeta(tripId, dayId, data) {
    await updateDoc(dayRef(tripId, dayId), data);
  }
  // blocks 整包寫入前先比對版本：別人已先存了新版（版本號不同且內容不同）就丟衝突錯誤，
  // 避免後寫者無聲蓋掉先寫者。離線時 getDoc 讀本機快取，仍可寫入排隊上傳。
  const lastBlocksWrite = new Map(); // refPath -> { baseVersion, writtenVersion, blocksJson }
  async function updateBlocksChecked(ref, blocks, baseVersion) {
    const base = Number.isSafeInteger(baseVersion) ? baseVersion : 0;
    const snap = await getDoc(ref).catch(() => null);
    if (snap && snap.exists()) {
      const data = snap.data() || {};
      const serverVersion = Number.isSafeInteger(data.blocksVersion) ? data.blocksVersion : 0;
      const serverJson = JSON.stringify(data.blocks || []);
      const mineJson = JSON.stringify(blocks || []);
      const last = lastBlocksWrite.get(ref.path);
      const isMyOwnLastWrite = last && last.baseVersion === base
        && last.writtenVersion === serverVersion && last.blocksJson === serverJson;
      if (serverVersion !== base && serverJson !== mineJson && !isMyOwnLastWrite) {
        const err = new Error("內容已被其他旅伴更新，請重新整理後再編輯，以免蓋掉對方的修改");
        err.code = "blocks-conflict";
        throw err;
      }
      const nextVersion = Math.max(serverVersion, base) + 1;
      await updateDoc(ref, { blocks, blocksVersion: nextVersion, blocksUpdatedAt: serverTimestamp() });
      lastBlocksWrite.set(ref.path, { baseVersion: base, writtenVersion: nextVersion, blocksJson: mineJson });
      return nextVersion;
    }
    await updateDoc(ref, { blocks, blocksVersion: base + 1, blocksUpdatedAt: serverTimestamp() });
    return base + 1;
  }
  async function updateDayBlocks(tripId, dayId, blocks, baseVersion) {
    return updateBlocksChecked(dayRef(tripId, dayId), blocks, baseVersion);
  }
  async function deleteDay(tripId, dayId) {
    // Firestore 不會因為刪除父文件而自動刪除子集合；先完整盤點，再分批清理。
    // 先完成所有讀取，避免讀取中途失敗時已經開始刪除，造成不必要的部分清理。
    if (![tripId, dayId].every((v) => typeof v === "string" && v.trim())) {
      throw new TypeError("行程及天數 ID 不可為空");
    }
    const spotsSnap = await getDocs(spotsRef(tripId, dayId));
    const spotRows = spotsSnap.docs || [];
    const wishRefs = [];
    for (const spot of spotRows) {
      const wishesSnap = await getDocs(wishesRef(tripId, dayId, spot.id));
      for (const wish of (wishesSnap.docs || [])) wishRefs.push(wish.ref);
    }

    // Firestore batch 上限為 500 次寫入；保留空間，避免未來擴充時超限。
    async function deleteInChunks(refs) {
      for (let i = 0; i < refs.length; i += 400) {
        const batch = writeBatch(db);
        refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
        await batch.commit();
      }
    }

    await deleteInChunks(wishRefs);
    await deleteInChunks(spotRows.map((spot) => spot.ref));
    const batch = writeBatch(db);
    batch.delete(dayRef(tripId, dayId));
    await batch.commit();
  }
  async function moveDay(tripId, days, idx, delta) {
    const next = idx + delta;
    if (idx < 0 || idx >= days.length || next < 0 || next >= days.length) return;
    // 整批重編號 0..n-1：即使舊資料 order 撞號，移動也一定有效，順便修復撞號。
    const reordered = [...days];
    [reordered[idx], reordered[next]] = [reordered[next], reordered[idx]];
    const batch = writeBatch(db);
    reordered.forEach((d, i) => { if (d.order !== i) batch.update(dayRef(tripId, d.id), { order: i }); });
    await batch.commit();
  }
  async function createSpot(tripId, dayId, title, time, place, nextOrder = 0) {
    const ref = await addDoc(spotsRef(tripId, dayId), {
      title, time: time || "", order: nextOrder, blocks: [], blocksVersion: 0, mapUrl: null,
      createdAt: serverTimestamp(), ...placeToFields(place),
    });
    return ref.id;
  }
  async function updateSpotMeta(tripId, dayId, spotId, data) {
    await updateDoc(spotRef(tripId, dayId, spotId), data);
  }
  async function updateSpotBlocks(tripId, dayId, spotId, blocks, baseVersion) {
    return updateBlocksChecked(spotRef(tripId, dayId, spotId), blocks, baseVersion);
  }
  async function deleteRefsInChunks(refs, chunkSize = 400) {
    for (let i = 0; i < refs.length; i += chunkSize) {
      const batch = writeBatch(db);
      refs.slice(i, i + chunkSize).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }
  }

  async function deleteSpot(tripId, dayId, spotId) {
    const wishesSnap = await getDocs(wishesRef(tripId, dayId, spotId));
    // 每個景點的留言可能超過 Firestore 單一 batch 上限，先分批刪除留言，再刪景點。
    await deleteRefsInChunks((wishesSnap.docs || []).map((item) => item.ref));
    const batch = writeBatch(db);
    batch.delete(spotRef(tripId, dayId, spotId));
    await batch.commit();
  }
  function spotPayload(spot, order) {
    return {
      title: spot.title, time: spot.time || "", blocks: spot.blocks || [], blocksVersion: 0, mapUrl: spot.mapUrl || null,
      ...placeToFields(spotToPlace(spot)), order, createdAt: serverTimestamp(),
    };
  }
  function nextOrderOf(snap) {
    let max = -1;
    (snap.docs || []).forEach((d) => {
      const o = d.data()?.order;
      if (typeof o === "number" && Number.isFinite(o) && o > max) max = o;
    });
    return max + 1;
  }
  async function copySpotToDay(tripId, spot, targetDayId) {
    const targetSpotsSnap = await getDocs(spotsRef(tripId, targetDayId));
    await addDoc(spotsRef(tripId, targetDayId), spotPayload(spot, nextOrderOf(targetSpotsSnap)));
  }
  async function moveSpotToDay(tripId, sourceDayId, spot, targetDayId) {
    if (![tripId, sourceDayId, targetDayId, spot?.id].every((v) => typeof v === "string" && v.trim())) {
      throw new TypeError("行程、來源天數、目標天數及景點 ID 不可為空");
    }
    const targetSpotsSnap = await getDocs(spotsRef(tripId, targetDayId));
    const newSpotRef = doc(spotsRef(tripId, targetDayId));
    const wishesSnap = await getDocs(wishesRef(tripId, sourceDayId, spot.id));
    const wishes = wishesSnap.docs || [];
    const targetWishes = wishesRef(tripId, targetDayId, newSpotRef.id);

    // 每則留言需 set + delete 共 2 次寫入；每批最多 200 則，預留安全空間。
    // 第一批同時建立目標景點；全部留言搬移完成後才刪除來源景點。
    if (!wishes.length) {
      const batch = writeBatch(db);
      batch.set(newSpotRef, spotPayload(spot, nextOrderOf(targetSpotsSnap)));
      batch.delete(spotRef(tripId, sourceDayId, spot.id));
      await batch.commit();
      return newSpotRef.id;
    }
    for (let i = 0; i < wishes.length; i += 200) {
      const batch = writeBatch(db);
      if (i === 0) batch.set(newSpotRef, spotPayload(spot, nextOrderOf(targetSpotsSnap)));
      for (const item of wishes.slice(i, i + 200)) {
        batch.set(doc(targetWishes), item.data());
        batch.delete(item.ref);
      }
      await batch.commit();
    }
    const finish = writeBatch(db);
    finish.delete(spotRef(tripId, sourceDayId, spot.id));
    await finish.commit();
    return newSpotRef.id;
  }
  async function moveSpot(tripId, dayId, spots, idx, delta) {
    const next = idx + delta;
    if (idx < 0 || idx >= spots.length || next < 0 || next >= spots.length) return;
    const reordered = [...spots];
    [reordered[idx], reordered[next]] = [reordered[next], reordered[idx]];
    const batch = writeBatch(db);
    reordered.forEach((sp, i) => { if (sp.order !== i) batch.update(spotRef(tripId, dayId, sp.id), { order: i }); });
    await batch.commit();
  }

  return Object.freeze({
    createDay, updateDayMeta, updateDayBlocks, deleteDay, moveDay,
    createSpot, updateSpotMeta, updateSpotBlocks, deleteSpot,
    copySpotToDay, moveSpotToDay, moveSpot,
  });
}
