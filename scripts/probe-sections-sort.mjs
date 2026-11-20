#!/usr/bin/env node
// Probe — POST /api/sortOrder for sections. Two throwaway sections at the end
// of the list; every call names only throwaway ids. The real sections' order
// is checked after each call and the run aborts if it moved.
import { client } from './probe.mjs';
const hc3 = await client();
const stamp = Date.now().toString(36).slice(-5);
const raw = async (path, method = 'GET', body) => {
  try { return { ok: true, v: await hc3.request(path, method, body) }; }
  catch (e) { return { ok: false, err: e.message.replace(/^HTTP /, '').slice(0, 220) }; }
};
const order = async () => Object.fromEntries((await hc3.request('/api/sections')).map(s => [s.id, s.sortOrder]));
const realBefore = await order();
const realIds = Object.keys(realBefore);
let A, B;
try {
  A = (await hc3.request('/api/sections', 'POST', { name: `PROBE_${stamp}A` })).id;
  B = (await hc3.request('/api/sections', 'POST', { name: `PROBE_${stamp}B` })).id;
  var o0 = await order(); console.log(`  start: A=${A}:${o0[A]} B=${B}:${o0[B]}`);
  const base = { fromType: 'section', toType: 'section', action: 'slide' };
  const tries = [
    { ...base, from: B, to: A },          // 'to' as a target id: B onto A
    { ...base, from: B, to: B },          // no-op control
    { ...base, from: A, to: o0[A] + 1 },  // 'to' as a position (A's tail slot +1)
  ];
  for (const body of tries) {
    const r = await raw('/api/sortOrder', 'POST', body);
    const o = await order();
    const realMoved = realIds.filter(id => o[id] !== realBefore[id]);
    console.log(`  ${JSON.stringify(body)}\n     -> ${JSON.stringify(r).slice(0, 220)}  A:${o[A]} B:${o[B]}${realMoved.length ? '  REAL MOVED ' + JSON.stringify(realMoved) : ''}`);
    if (realMoved.length) { console.log('  ABORT: a real section moved'); break; }
  }
} finally {
  for (const id of [A, B]) if (id) await raw(`/api/sections/${id}`, 'DELETE');
  const after = await order();
  const diff = realIds.filter(id => after[id] !== realBefore[id]).map(id => [id, realBefore[id], after[id]]);
  console.log(`  leftover probes: ${Object.keys(after).filter(id => !realIds.includes(id))}  real order changed: ${JSON.stringify(diff)}`);
}
