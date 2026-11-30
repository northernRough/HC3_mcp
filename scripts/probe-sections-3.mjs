#!/usr/bin/env node
// Probe 3 — where does a device go when its room is deleted along with its
// section? Throwaway section + room + QuickApp. Plus GET-only discovery of a
// sort-order route, against a nonsense control.
import { client, withQuickApp } from './probe.mjs';
const hc3 = await client();
const stamp = Date.now().toString(36).slice(-5);
const raw = async (path, method = 'GET', body) => {
  try { return { ok: true, v: await hc3.request(path, method, body) }; }
  catch (e) { return { ok: false, err: e.message.slice(0, 200) }; }
};
const show = (l, r) => console.log(`  ${l}: ${JSON.stringify(r).slice(0, 260)}`);

console.log('SORT ORDER ROUTES (GET only)');
for (const p of ['/api/sortOrder', '/api/sections/sortOrder', '/api/sections/order', '/api/thisIsNotARoute']) {
  const r = await raw(p);
  show(p, r.ok ? { ok: true, type: typeof r.v, len: JSON.stringify(r.v ?? '').length, head: JSON.stringify(r.v).slice(0, 80) } : r);
}

console.log('\nCASCADE');
const def = (await hc3.request('/api/rooms')).find(r => r.isDefault);
console.log(`  default room: ${def?.id}`);
let secId, roomId;
try {
  secId = (await hc3.request('/api/sections', 'POST', { name: `PROBE_${stamp}` })).id;
  roomId = (await hc3.request('/api/rooms', 'POST', { name: `PRB_${stamp}`, sectionID: secId, category: 'other', icon: 'unsigned' })).id;
  await withQuickApp(async (qa) => {
    await hc3.request(`/api/devices/${qa}`, 'PUT', { roomID: roomId });
    show('QA roomID before', (await hc3.request(`/api/devices/${qa}`)).roomID);
    show('DELETE section', await raw(`/api/sections/${secId}`, 'DELETE'));
    show('room after', await raw(`/api/rooms/${roomId}`));
    const d = await raw(`/api/devices/${qa}`);
    show('QA after', d.ok ? { exists: true, roomID: d.v.roomID } : d);
  });
} finally {
  if (roomId) await raw(`/api/rooms/${roomId}`, 'DELETE');
  if (secId) await raw(`/api/sections/${secId}`, 'DELETE');
  const ls = (await hc3.request('/api/sections')).filter(s => /^PROBE_/.test(s.name));
  const lr = (await hc3.request('/api/rooms')).filter(x => /^PRB_/.test(x.name));
  const ld = (await hc3.request('/api/devices')).filter(x => /^PROBE_/.test(x.name));
  console.log(`  leftover: sections ${ls.length} rooms ${lr.length} devices ${ld.map(x => x.id)}`);
}
