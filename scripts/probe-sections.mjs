#!/usr/bin/env node
// Probe — section write endpoints. Throwaway section and room only, removed
// in finally. Measures: POST /api/sections (body + returned id), PUT rename
// and sortOrder (read back), what DELETE does to a section that still holds a
// room, and DELETE of an empty one.
//
//   node scripts/probe-sections.mjs

import { client } from './probe.mjs';

const hc3 = await client();
const stamp = Date.now().toString(36).slice(-5);
const raw = async (path, method = 'GET', body) => {
  try { return { ok: true, v: await hc3.request(path, method, body) }; }
  catch (e) { return { ok: false, err: e.message, status: e.status ?? e.statusCode }; }
};
const show = (label, r) => console.log(`  ${label}: ${JSON.stringify(r).slice(0, 400)}`);

const before = (await hc3.request('/api/sections')).map(s => s.id);
let sectionId, roomId;
try {
  const c = await raw('/api/sections', 'POST', { name: `PROBE_${stamp}` });
  show('POST name only', c);
  sectionId = c.v?.id;
  if (!sectionId) {
    const after = await hc3.request('/api/sections');
    sectionId = after.find(s => !before.includes(s.id))?.id;
    console.log(`  (id not in response; found by diff: ${sectionId})`);
  }
  show('GET new', await raw(`/api/sections/${sectionId}`));

  show('PUT rename', await raw(`/api/sections/${sectionId}`, 'PUT', { name: `PROBE_${stamp}b` }));
  show('GET after rename', await raw(`/api/sections/${sectionId}`));
  show('PUT sortOrder 99', await raw(`/api/sections/${sectionId}`, 'PUT', { sortOrder: 99 }));
  show('GET after sortOrder', await raw(`/api/sections/${sectionId}`));
  show('PUT name 30 chars', await raw(`/api/sections/${sectionId}`, 'PUT', { name: 'P'.repeat(30) }));
  show('GET after long name', await raw(`/api/sections/${sectionId}`));
  show('PUT name back', await raw(`/api/sections/${sectionId}`, 'PUT', { name: `PROBE_${stamp}` }));

  const r = await raw('/api/rooms', 'POST', { name: `PRB_${stamp}`, sectionID: sectionId });
  show('POST room in section', r);
  roomId = r.v?.id;
  show('DELETE section holding a room', await raw(`/api/sections/${sectionId}`, 'DELETE'));
  show('GET section after that', await raw(`/api/sections/${sectionId}`));
  show('GET room after that', await raw(`/api/rooms/${roomId}`));
} finally {
  if (roomId) show('cleanup room', await raw(`/api/rooms/${roomId}`, 'DELETE'));
  const still = (await hc3.request('/api/sections')).some(s => s.id === sectionId);
  if (sectionId && still) show('DELETE empty section', await raw(`/api/sections/${sectionId}`, 'DELETE'));
  const left = (await hc3.request('/api/sections')).filter(s => /^PROBE_|^P{30}$/.test(s.name));
  const leftRooms = (await hc3.request('/api/rooms')).filter(x => /^PRB_/.test(x.name));
  console.log(`  leftover sections: ${JSON.stringify(left)}  leftover rooms: ${JSON.stringify(leftRooms.map(x => x.id))}`);
}
