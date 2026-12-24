import { test } from "node:test";
import assert from "node:assert/strict";
import { memberUidsOf, resolveWishAuthorName } from "../member-name.js";

const members = [
  { id: "m1", name: "新名字", uid: "uid-a", uids: ["uid-a", "uid-a2"] },
  { id: "m2", name: "旅伴乙", uid: null, uids: [] },
];

test("改名後舊留言以 authorId 顯示目前成員名稱，不用快照舊名", () => {
  const wish = { authorId: "m1", authorUid: "uid-a", authorName: "舊名字" };
  assert.equal(resolveWishAuthorName(wish, members), "新名字");
});

test("authorId 對不到時以 authorUid 對照綁定 UID", () => {
  const wish = { authorId: null, authorUid: "uid-a2", authorName: "舊名字" };
  assert.equal(resolveWishAuthorName(wish, members), "新名字");
});

test("成員已移除時退回建立當下的快照名稱", () => {
  const wish = { authorId: "gone", authorUid: "uid-gone", authorName: "離開的人" };
  assert.equal(resolveWishAuthorName(wish, members), "離開的人");
});

test("匿名留言沒有快照名稱時顯示匿名旅伴", () => {
  assert.equal(resolveWishAuthorName({ authorId: null, authorUid: null }, members), "匿名旅伴");
  assert.equal(resolveWishAuthorName(null, null), "匿名旅伴");
});

test("authorId/authorUid 都對不到時以 previousNames 舊名對照快照", () => {
  const renamed = [{ id: "m9", name: "新名字", uid: "uid-new", uids: ["uid-new"], previousNames: ["舊名字"] }];
  const wish = { authorId: "gone", authorUid: "uid-gone", authorName: "舊名字" };
  assert.equal(resolveWishAuthorName(wish, renamed), "新名字");
});

test("memberUidsOf 相容 JSON 字串與單一 uid 欄位", () => {
  assert.deepEqual(memberUidsOf({ uid: "u1", uids: '["u2","u1"]' }), ["u2", "u1"]);
  assert.deepEqual(memberUidsOf({ uid: "u1" }), ["u1"]);
  assert.deepEqual(memberUidsOf(null), []);
});
