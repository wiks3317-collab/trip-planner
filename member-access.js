// 成員儲存時的存取權計畫（純計算）：決定哪些認領綁定與 Gmail 指派要撤銷。
import { memberEmailsOf } from "./member-name.js?v=22p13";

const uidsOf = (m) => [...new Set([...(Array.isArray(m?.uids) ? m.uids : []), m?.uid].filter(Boolean))];

export function planMemberAccess({ merged, baseMembers = [], bindings = [], ownerUid }) {
  const members = merged.map((m) => ({ ...m, uids: uidsOf(m) }));
  const byId = new Map(members.map((m) => [m.id, m]));
  const baseById = new Map(baseMembers.map((m) => [m.id, m]));
  const dropped = [];

  for (const b of bindings) {
    const target = byId.get(b.memberId);
    const removedByUser = target && b.uid !== ownerUid
      && uidsOf(baseById.get(b.memberId)).includes(b.uid) && !target.uids.includes(b.uid);
    if (!target || removedByUser) dropped.push(b);
    else if (!target.uids.includes(b.uid)) target.uids.push(b.uid); // 編輯期間新認領者保留
  }

  const droppedEmails = new Set(dropped.map((b) => String(b.email || "").toLowerCase()).filter(Boolean));
  for (const m of members) {
    const emails = memberEmailsOf(m).filter((e) => !droppedEmails.has(e));
    if (emails.length && m.permission !== "owner") m.emails = emails;
    else delete m.emails;
    m.uid = m.uids[0] || null;
  }

  const inviteMap = (list) => new Map(list.filter((m) => m.permission !== "owner")
    .flatMap((m) => memberEmailsOf(m).map((e) => [e, { memberId: m.id, permission: m.permission }])));
  const desired = inviteMap(members);
  const previous = inviteMap(baseMembers);
  const setInvites = [...desired].filter(([e, v]) => {
    const p = previous.get(e);
    return !p || p.memberId !== v.memberId || p.permission !== v.permission;
  });
  const deleteEmails = [...new Set([...previous.keys(), ...droppedEmails])].filter((e) => !desired.has(e));

  return { members, dropUids: dropped.map((b) => b.uid), setInvites, deleteEmails };
}
