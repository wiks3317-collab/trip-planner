import test from "node:test";
import assert from "node:assert/strict";
import { buildIcs } from "../ics-export.js";

test("ics：有時間、整天、沒日期略過、跳脫", () => {
  const r = buildIcs([
    { id: "d1", date: "2027-01-02", spots: [{ id: "a", title: "午餐,拉麵", time: "12:30" }, { id: "b", title: "逛街" }] },
    { id: "d2", date: "", spots: [{ id: "c", title: "x" }] },
  ]);
  assert.equal(r.count, 2);
  assert.match(r.text, /DTSTART:20270102T123000/);
  assert.match(r.text, /DTSTART;VALUE=DATE:20270102/);
  assert.match(r.text, /午餐\\,拉麵/);
});
