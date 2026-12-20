// itinerary-store：order max+1、移動重編號、blocks 版本衝突
import { test } from "node:test";
import assert from "node:assert/strict";
import { createItineraryStore } from "../itinerary-store.js";

function makeStore(docs = {}) {
  const writes = [];
  const ref = (path) => ({ path, id: path.split("/").pop() });
  const store = createItineraryStore({
    db: {},
    collection: (parent, ...seg) => ref([parent.path || "", ...seg].join("/")),
    doc: (parent, id) => ref(id ? `${parent.path}/${id}` : `${parent.path}/new${Math.random()}`),
    getDoc: async (r) => ({ exists: () => r.path in docs, data: () => docs[r.path] }),
    getDocs: async (col) => ({
      size: Object.keys(docs).filter((p) => p.startsWith(col.path + "/")).length,
      docs: Object.entries(docs)
        .filter(([p]) => p.startsWith(col.path + "/") && !p.slice(col.path.length + 1).includes("/"))
        .map(([p, data]) => ({ id: p.split("/").pop(), ref: ref(p), data: () => data })),
    }),
    addDoc: async (col, data) => { writes.push({ type: "add", path: col.path, data }); return { id: "new" }; },
    updateDoc: async (r, data) => { writes.push({ type: "update", path: r.path, data }); docs[r.path] = { ...docs[r.path], ...data }; },
    writeBatch: () => {
      const ops = [];
      return {
        update: (r, data) => ops.push({ path: r.path, data }),
        set: (r, data) => ops.push({ path: r.path, data }),
        delete: (r) => ops.push({ path: r.path, data: null }),
        commit: async () => { writes.push({ type: "batch", ops }); },
      };
    },
    serverTimestamp: () => "TS",
    placeToFields: () => ({ placeId: null, lat: null, lng: null, placeName: null, placeAddress: null, placeSource: null }),
    spotToPlace: () => null,
  });
  return { store, writes, docs };
}

test("createDay/createSpot 使用傳入的 nextOrder 並初始化 blocksVersion", async () => {
  const { store, writes } = makeStore();
  await store.createDay("t1", "第一天", "2026-12-20", 5);
  assert.equal(writes[0].data.order, 5);
  assert.equal(writes[0].data.blocksVersion, 0);
});

test("copySpotToDay order 為目標最大值 +1（非筆數）", async () => {
  const docs = {
    "/trips/t1/days/d2/spots/s1": { order: 0 },
    "/trips/t1/days/d2/spots/s2": { order: 7 },
  };
  const { store, writes } = makeStore(docs);
  await store.copySpotToDay("t1", { title: "景點", blocks: [] }, "d2");
  assert.equal(writes[0].data.order, 8);
});

test("moveDay 撞號時整批重編號仍有效", async () => {
  const { store, writes } = makeStore();
  const days = [{ id: "a", order: 1 }, { id: "b", order: 1 }, { id: "c", order: 1 }];
  await store.moveDay("t1", days, 0, 1);
  const ops = writes[0].ops;
  const byId = Object.fromEntries(ops.map((o) => [o.path.split("/").pop(), o.data.order]));
  assert.deepEqual(byId, { b: 0, c: 2 }); // a 的 order 本來就是 1，不需寫入
});

test("blocks 版本衝突：別人先存新版時丟 blocks-conflict", async () => {
  const docs = { "/trips/t1/days/d1": { blocks: [{ type: "text", content: "別人寫的" }], blocksVersion: 3 } };
  const { store } = makeStore(docs);
  await assert.rejects(
    () => store.updateDayBlocks("t1", "d1", [{ type: "text", content: "我寫的" }], 2),
    (err) => err.code === "blocks-conflict",
  );
});

test("blocks 版本一致可寫入並遞增；自己連續編輯不誤判衝突", async () => {
  const docs = { "/trips/t1/days/d1": { blocks: [], blocksVersion: 0 } };
  const { store } = makeStore(docs);
  const v1 = await store.updateDayBlocks("t1", "d1", [{ type: "text", content: "一" }], 0);
  assert.equal(v1, 1);
  // 畫面還沒重繪、baseVersion 仍是 0 的第二次編輯
  const v2 = await store.updateDayBlocks("t1", "d1", [{ type: "text", content: "二" }], 0);
  assert.equal(v2, 2);
  assert.equal(docs["/trips/t1/days/d1"].blocks[0].content, "二");
});
