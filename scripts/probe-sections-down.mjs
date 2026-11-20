#!/usr/bin/env node
// Probe — sortOrder "slide" moving a section DOWN. Three throwaways A,B,C at
// the tail; real sections checked untouched.
import { client } from './probe.mjs';
const hc3 = await client();
const stamp = Date.now().toString(36).slice(-5);
const tail = async ids => {
  const s = (await hc3.request('/api/sections')).sort((a, b) => a.sortOrder - b.sortOrder);
  return s.filter(x => ids.includes(x.id)).map(x => x.name.slice(-1)).join('') + '  ' + JSON.stringify(s.filter(x => ids.includes(x.id)).map(x => x.sortOrder));
};
const realBefore = JSON.stringify((await hc3.request('/api/sections')).map(s => [s.id, s.sortOrder]));
const ids = [];
try {
  for (const n of 'ABC') ids.push((await hc3.request('/api/sections', 'POST', { name: `PROBE_${stamp}${n}` })).id);
  const [A, B, C] = ids;
  const slide = (from, to) => hc3.request('/api/sortOrder', 'POST', { from, to, fromType: 'section', toType: 'section', action: 'slide' });
  console.log('  start            ', await tail(ids));
  await slide(A, C); console.log('  A onto C (down 2)', await tail(ids));
  await slide(C, A); console.log('  C onto A (down?) ', await tail(ids));
  await slide(B, A); console.log('  B onto A         ', await tail(ids));
} finally {
  for (const id of ids) await hc3.request(`/api/sections/${id}`, 'DELETE').catch(e => console.log('cleanup', id, e.message));
  const realAfter = (await hc3.request('/api/sections')).map(s => [s.id, s.sortOrder]);
  console.log('  real unchanged:', JSON.stringify(realAfter) === realBefore, 'leftover probes:', (await hc3.request('/api/sections')).filter(s => /^PROBE_/.test(s.name)).length);
}
