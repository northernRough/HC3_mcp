#!/usr/bin/env node
// Probe 2 — section delete with a room inside, and per-item sortOrder
// variants. Throwaways only; no collection-level writes (a PUT on
// /api/sections could reorder the real ones).
import { client } from './probe.mjs';
const hc3 = await client();
const stamp = Date.now().toString(36).slice(-5);
const raw = async (path, method = 'GET', body) => {
  try { return { ok: true, v: await hc3.request(path, method, body) }; }
  catch (e) { return { ok: false, err: e.message.slice(0, 250) }; }
};
const show = (l, r) => console.log(`  ${l}: ${JSON.stringify(r).slice(0, 300)}`);
const rooms0 = await hc3.request('/api/rooms');
const sample = rooms0.find(r => r.icon && r.category);
console.log(`  sample room fields: category=${sample?.category} icon=${sample?.icon}`);
const made = [], madeRooms = [];
try {
  const a = await raw('/api/sections', 'POST', { name: `PROBE_${stamp}a`, sortOrder: 50 });
  show('POST with sortOrder 50', a); made.push(a.v?.id);
  const full = { ...a.v, sortOrder: 60 };
  show('PUT full body sortOrder 60', await raw(`/api/sections/${a.v.id}`, 'PUT', full));
  show('GET', await raw(`/api/sections/${a.v.id}`));

  const r = await raw('/api/rooms', 'POST', { name: `PRB_${stamp}`, sectionID: a.v.id, category: sample.category, icon: sample.icon });
  show('POST room (name, sectionID, category, icon)', r); if (r.v?.id) madeRooms.push(r.v.id);
  const rNoIcon = await raw('/api/rooms', 'POST', { name: `PRB_${stamp}n`, sectionID: a.v.id, category: sample.category });
  show('POST room without icon', rNoIcon); if (rNoIcon.v?.id) madeRooms.push(rNoIcon.v.id);
  const rNoCat = await raw('/api/rooms', 'POST', { name: `PRB_${stamp}c`, sectionID: a.v.id, icon: sample.icon });
  show('POST room without category', rNoCat); if (rNoCat.v?.id) madeRooms.push(rNoCat.v.id);
  const rNoSec = await raw('/api/rooms', 'POST', { name: `PRB_${stamp}s`, category: sample.category, icon: sample.icon });
  show('POST room without sectionID', rNoSec); if (rNoSec.v?.id) madeRooms.push(rNoSec.v.id);

  if (madeRooms[0]) {
    show('DELETE section holding a room', await raw(`/api/sections/${a.v.id}`, 'DELETE'));
    show('GET section', await raw(`/api/sections/${a.v.id}`));
    show('GET room', await raw(`/api/rooms/${madeRooms[0]}`));
  }
} finally {
  for (const id of madeRooms) show(`cleanup room ${id}`, await raw(`/api/rooms/${id}`, 'DELETE'));
  const secs = await hc3.request('/api/sections');
  for (const id of made) if (id && secs.some(s => s.id === id)) show(`cleanup section ${id}`, await raw(`/api/sections/${id}`, 'DELETE'));
  const left = (await hc3.request('/api/sections')).filter(s => /^PROBE_/.test(s.name));
  const leftRooms = (await hc3.request('/api/rooms')).filter(x => /^PRB_/.test(x.name));
  console.log(`  leftover: sections ${JSON.stringify(left)} rooms ${JSON.stringify(leftRooms.map(x => [x.id, x.sectionID]))}`);
  console.log(`  real sections: ${JSON.stringify((await hc3.request('/api/sections')).map(s => [s.id, s.sortOrder]))}`);
}
