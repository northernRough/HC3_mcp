#!/usr/bin/env node
// Unit test — get_sections. No live HC3: a fake client serves canned
// /api/sections and /api/rooms.
//
//   node scripts/test/unit-sections.mjs

import { rooms } from '../../out/mcp/tools/rooms.js';
import { strict as assert } from 'node:assert';

const get = rooms.handlers.get_sections;
const DATA = {
  '/api/sections': [
    { id: 20, name: 'Upstairs', sortOrder: 2 },
    { id: 10, name: 'Downstairs', sortOrder: 1 },
    { id: 30, name: 'Empty', sortOrder: 3 },
  ],
  '/api/rooms': [
    { id: 1, name: 'Kitchen', sectionID: 10, sortOrder: 2 },
    { id: 2, name: 'Hall', sectionID: 10, sortOrder: 1 },
    { id: 3, name: 'Bedroom', sectionID: 20 },
    { id: 4, name: 'Orphan', sectionID: 99 },
  ],
};
const fake = { async request(url) { assert.ok(url in DATA, `unexpected ${url}`); return DATA[url]; } };

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log(`  ok  ${name}`); }
  catch (e) { failures++; console.log(`FAIL  ${name}\n      ${e.message}`); }
}

await check('sections in sortOrder, rooms grouped and ordered', async () => {
  const r = await get(fake, {});
  assert.deepEqual(r.sections.map(s => s.name), ['Downstairs', 'Upstairs', 'Empty']);
  assert.deepEqual(r.sections[0].rooms, [{ id: 2, name: 'Hall' }, { id: 1, name: 'Kitchen' }]);
  assert.deepEqual(r.sections[2].rooms, []);
});
await check('rooms pointing at a missing section are unsectioned', async () => {
  const r = await get(fake, {});
  assert.deepEqual(r.unsectioned, [{ id: 4, name: 'Orphan', sectionID: 99 }]);
});
await check('sectionId returns one section', async () => {
  const r = await get(fake, { sectionId: 20 });
  assert.equal(r.name, 'Upstairs');
  assert.deepEqual(r.rooms, [{ id: 3, name: 'Bedroom' }]);
});
await check('unknown sectionId is refused and lists the real ones', async () => {
  await assert.rejects(get(fake, { sectionId: 5 }), /no section 5\. Sections: 10 Downstairs/);
});
await check('no arguments at all works', async () => {
  const r = await get(fake);
  assert.equal(r.sections.length, 3);
});

// ---- write tools: guards that must refuse BEFORE anything is sent ----
function recorder(sections, roomsList) {
  const sent = [];
  return { sent, async request(url, method = 'GET', body) {
    if (method !== 'GET') { sent.push([method, url, body]); }
    if (url === '/api/sections') return sections;
    if (url === '/api/rooms') return roomsList;
    const m = url.match(/^\/api\/rooms\/(\d+)$/);
    if (m && method === 'GET') return roomsList.find(r => r.id === Number(m[1]));
    if (m && method === 'PUT') { const r = roomsList.find(x => x.id === Number(m[1])); Object.assign(r, body); return r; }
    if (/^\/api\/sections\/\d+$/.test(url) && method === 'DELETE') {
      const id = Number(url.split('/').pop()); const i = sections.findIndex(x => x.id === id); sections.splice(i, 1); return null;
    }
    if (/^\/api\/sections\/\d+$/.test(url) && method === 'GET') {
      const id = Number(url.split('/').pop()); const f = sections.find(x => x.id === id);
      if (!f) { const e = new Error('HTTP 404: Not Found'); e.status = 404; throw e; } return f;
    }
    throw new Error(`unexpected ${method} ${url}`);
  } };
}
const H = rooms.handlers;
const secs = () => [{ id: 10, name: 'A', sortOrder: 1 }, { id: 20, name: 'B', sortOrder: 2 }];

await check('create_section refuses a name over 20 chars, sends nothing', async () => {
  const f = recorder(secs(), []);
  await assert.rejects(H.create_section(f, { name: 'x'.repeat(21) }), /cuts section names to 20/);
  assert.equal(f.sent.length, 0);
});
await check('move_section refuses before-itself and unknown ids, sends nothing', async () => {
  const f = recorder(secs(), []);
  await assert.rejects(H.move_section(f, { sectionId: 10, beforeSectionId: 10 }), /before itself/);
  await assert.rejects(H.move_section(f, { sectionId: 10, beforeSectionId: 99 }), /no section 99/);
  await assert.rejects(H.move_section(f, { sectionId: 10 }), /exactly one/);
  await assert.rejects(H.move_section(f, { sectionId: 10, beforeSectionId: 20, toEnd: true }), /exactly one/);
  assert.equal(f.sent.length, 0);
});
await check('delete_section refuses a section with rooms, sends nothing', async () => {
  const f = recorder(secs(), [{ id: 1, name: 'R', sectionID: 10 }]);
  await assert.rejects(H.delete_section(f, { sectionId: 10 }), /holds 1 room\(s\) \(R\).*reassign_to/);
  await assert.rejects(H.delete_section(f, { sectionId: 10, reassign_to: 10 }), /not another existing section/);
  assert.equal(f.sent.length, 0);
});
await check('delete_section refuses the only section', async () => {
  const f = recorder([{ id: 10, name: 'A', sortOrder: 1 }], []);
  await assert.rejects(H.delete_section(f, { sectionId: 10 }), /only section/);
  assert.equal(f.sent.length, 0);
});
await check('delete_section with reassign_to moves rooms, then deletes', async () => {
  const rs = [{ id: 1, name: 'R', sectionID: 10 }, { id: 2, name: 'S', sectionID: 20 }];
  const f = recorder(secs(), rs);
  const r = await H.delete_section(f, { sectionId: 10, reassign_to: 20 });
  assert.deepEqual(r.roomsMoved, [{ id: 1, name: 'R' }]);
  assert.equal(rs[0].sectionID, 20);
  assert.deepEqual(f.sent.map(x => x[0] + ' ' + x[1]), ['PUT /api/rooms/1', 'DELETE /api/sections/10']);
});
await check('create_room refuses missing sectionID/category/icon, sends nothing', async () => {
  const f = recorder(secs(), []);
  await assert.rejects(H.create_room(f, { name: 'X', sectionID: 10, category: 'other' }), /missing icon/);
  await assert.rejects(H.create_room(f, { name: 'X' }), /missing sectionID, category, icon/);
  assert.equal(f.sent.length, 0);
});

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nunit-sections: all passed');
