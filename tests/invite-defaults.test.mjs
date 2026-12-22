// 邀請連結安全預設測試：預設 7 天到期／最多 5 次、明確 null 才永久／無限、
// 過期與用完的狀態判定（前端 resolve 與分享清單都靠 inviteLinkStatus）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createShareUi, inviteDefaults, INVITE_DEFAULT_DAYS, INVITE_DEFAULT_MAX_USES,
} from "../share-ui.js";

function makeUi(captured) {
  return createShareUi({
    STRICT_TIMEOUT_MS: 1000,
    Timestamp: { fromDate: (d) => ({ __ts: d.getTime(), toMillis: () => d.getTime() }) },
    collection: () => ({}),
    currentUid: () => "owner-uid",
    db: {},
    doc: (db, ...path) => path.join("/"),
    genShortCode: () => "TESTCODE1234",
    isOffline: () => false,
    rawWriteBatch: () => ({
      set: (ref, payload) => captured.push({ ref, payload }),
      commit: async () => {},
    }),
    serverTimestamp: () => "SERVER_TS",
    state: { tripId: "trip1" },
    withTimeout: (p) => p,
  });
}

test("inviteDefaults：7 天後到期、最多 5 次", () => {
  const now = new Date("2026-12-22T00:00:00Z");
  const d = inviteDefaults(now);
  assert.equal(INVITE_DEFAULT_DAYS, 7);
  assert.equal(INVITE_DEFAULT_MAX_USES, 5);
  assert.equal(d.maxUses, 5);
  assert.equal(d.expiresAt.getTime() - now.getTime(), 7 * 24 * 60 * 60 * 1000);
});

test("createTripInviteLink 未指定期限／次數時套用安全預設（非永久）", async () => {
  const captured = [];
  const ui = makeUi(captured);
  const before = Date.now();
  const { code, error } = await ui.createTripInviteLink({});
  assert.equal(error, null);
  assert.equal(code, "TESTCODE1234");
  assert.equal(captured.length, 2); // shortlinks + inviteLinks 鏡像
  const payload = captured[0].payload;
  assert.equal(payload.maxUses, 5);
  assert.equal(payload.usedCount, 0);
  const expiryMs = payload.expiresAt.__ts;
  assert.ok(expiryMs >= before + 7 * 24 * 60 * 60 * 1000 - 1000);
  assert.ok(expiryMs <= Date.now() + 7 * 24 * 60 * 60 * 1000 + 1000);
});

test("createTripInviteLink 明確傳 null 才永久／無限（統籌人可調整）", async () => {
  const captured = [];
  const ui = makeUi(captured);
  await ui.createTripInviteLink({ expiresAt: null, maxUses: null });
  assert.equal(captured[0].payload.expiresAt, null);
  assert.equal(captured[0].payload.maxUses, null);
});

test("inviteLinkStatus：過期／用完／撤銷都失效", () => {
  const ui = makeUi([]);
  const future = { toMillis: () => Date.now() + 60000 };
  const past = { toMillis: () => Date.now() - 60000 };
  assert.equal(ui.inviteLinkStatus({ revoked: false, expiresAt: future, maxUses: 5, usedCount: 4 }), "active");
  assert.equal(ui.inviteLinkStatus({ revoked: false, expiresAt: past, maxUses: 5, usedCount: 0 }), "expired");
  assert.equal(ui.inviteLinkStatus({ revoked: false, expiresAt: future, maxUses: 5, usedCount: 5 }), "exhausted");
  assert.equal(ui.inviteLinkStatus({ revoked: true, expiresAt: future, maxUses: 5, usedCount: 0 }), "revoked");
  assert.equal(ui.inviteLinkStatus({ revoked: false, expiresAt: null, maxUses: null, usedCount: 99 }), "active");
  assert.equal(ui.isInviteLinkValid({ revoked: false, expiresAt: future, maxUses: 1, usedCount: 1 }), false);
  assert.equal(ui.inviteLinkStatusLabel("exhausted"), "已用完");
});
