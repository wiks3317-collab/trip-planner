import test from "node:test";
import assert from "node:assert/strict";
import { planMemberAccess } from "../member-access.js";

const owner = { id: "o", permission: "owner", uids: ["U0"] };
const amy = { id: "a", permission: "editor", uids: ["U1"], emails: ["amy@gmail.com"] };
const bindings = [{ uid: "U1", memberId: "a", email: "amy@gmail.com" }];
const run = (merged, base = [owner, amy]) => planMemberAccess({ merged, baseMembers: base, bindings, ownerUid: "U0" });

test("解除 UID：撤銷綁定與指派，不會被補回", () => {
  const r = run([owner, { ...amy, uids: [], uid: null }]);
  assert.deepEqual(r.members[1].uids, []);
  assert.equal(r.members[1].emails, undefined);
  assert.deepEqual(r.dropUids, ["U1"]);
  assert.deepEqual(r.deleteEmails, ["amy@gmail.com"]);
});
test("移除成員：一併撤銷", () => {
  const r = run([owner]);
  assert.deepEqual(r.dropUids, ["U1"]);
  assert.deepEqual(r.deleteEmails, ["amy@gmail.com"]);
});
test("編輯期間才認領的 UID 保留", () => {
  const before = { ...amy, uids: [] };
  const r = run([owner, before], [owner, before]);
  assert.deepEqual(r.members[1].uids, ["U1"]);
  assert.deepEqual(r.dropUids, []);
});
