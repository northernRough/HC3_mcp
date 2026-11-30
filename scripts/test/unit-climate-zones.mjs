#!/usr/bin/env node
// Unit test — create_climate_zone, delete_climate_zone, and update_climate_zone
// on a zone with no devices. No live HC3: a fake gateway reproduces what
// scripts/probe-climate-zones*.mjs measured on 5.2x (30 Nov 2026):
//   - POST takes the name and ignores properties, filling in defaults;
//   - PUT merges top-level property keys but REPLACES a day object outright;
//   - PUT refuses `devices: []` ("properties have no devices");
//   - PUT refuses a slot with cooling < heating + 2;
//   - DELETE succeeds whatever profiles say, and drops the zone from them.
//
//   node scripts/test/unit-climate-zones.mjs

import { climate, buildCreateProperties, slotGapErrors, HC3_DEFAULT_DAY, DAYS } from '../../out/mcp/tools/climate.js';
import { strict as assert } from 'node:assert';

const H = climate.handlers;
const clone = v => JSON.parse(JSON.stringify(v));
const httpErr = (status, msg) => { const e = new Error(`HTTP ${status}: ${msg}`); e.status = status; return e; };

const srcDay = {
  morning: { hour: 7, minute: 0, temperatureHeating: 22, temperatureCooling: 24 },
  day: { hour: 10, minute: 0, temperatureHeating: 20, temperatureCooling: 22 },
  evening: { hour: 15, minute: 30, temperatureHeating: 23, temperatureCooling: 25 },
  night: { hour: 0, minute: 0, temperatureHeating: 18, temperatureCooling: 20 },
};
const src = () => ({
  id: 5, name: 'Lounge', active: true, mode: 'Manual',
  properties: {
    mode: 'Heat', ...Object.fromEntries(DAYS.map(d => [d, clone(srcDay)])),
    handSetPointHeating: 10, handSetPointCooling: 24, handTimestamp: 4294967295, handMode: 'Heat',
    vacationSetPointHeating: 20, vacationSetPointCooling: 26, vacationMode: 'Heat', vacationStartTime: 0, vacationEndTime: 0,
    autoSetPointHysteresis: 2, devices: [9001], incompatibleDevices: [], temperatureSensors: [9002],
    currentTemperature: 21.1, calculationStrategy: 'avg',
  },
});
const defaults = () => ({
  mode: 'Heat', ...Object.fromEntries(DAYS.map(d => [d, clone(HC3_DEFAULT_DAY)])),
  handSetPointHeating: 20, handSetPointCooling: 22, handTimestamp: 0, handMode: 'Heat',
  vacationSetPointHeating: 18, vacationSetPointCooling: 26, vacationMode: 'Heat', vacationStartTime: 0, vacationEndTime: 0,
  autoSetPointHysteresis: 2, devices: [], incompatibleDevices: [], temperatureSensors: [], currentTemperature: 0, calculationStrategy: 'avg',
});

/** Fake gateway. `opts.dropOnPut` names a property HC3 "forgets" to store. */
function gateway({ zones = [src()], profiles = [{ id: 1, name: 'Normal', climateZones: [{ id: 5, mode: 'Schedule' }] }], dropOnPut } = {}) {
  const sent = [];
  let nextId = Math.max(0, ...zones.map(z => z.id)) + 1;
  const find = id => zones.find(z => z.id === id);
  return {
    sent, zones, profiles,
    async request(url, method = 'GET', body) {
      if (method !== 'GET') sent.push([method, url, clone(body ?? null)]);
      if (url === '/api/profiles') return { activeProfile: 1, profiles: clone(profiles) };
      if (url.startsWith('/api/panels/climate') && !/\/\d+$/.test(url)) {
        if (method === 'GET') return clone(zones);
        if (method === 'POST') {
          const z = { id: nextId++, name: body.name, active: true, mode: 'Schedule', properties: defaults(), created: 1, modified: 1 };
          zones.push(z); return clone(z);
        }
      }
      const m = url.match(/^\/api\/panels\/climate\/(\d+)$/);
      if (m) {
        const id = Number(m[1]); const z = find(id);
        if (!z) throw httpErr(404, `Not Found (${method} ${url})`);
        if (method === 'GET') return clone(z);
        if (method === 'DELETE') {
          zones.splice(zones.indexOf(z), 1);
          for (const p of profiles) p.climateZones = p.climateZones.filter(c => c.id !== id);
          return null;
        }
        if (method === 'PUT') {
          const { properties, ...top } = body;
          if (properties) {
            if (Array.isArray(properties.devices) && properties.devices.length === 0) throw httpErr(400, 'properties have no devices');
            for (const err of slotGapErrors(properties)) throw httpErr(400, `validation error: ${err}`);
          }
          Object.assign(z, top);
          if (properties) for (const [k, v] of Object.entries(properties)) if (k !== dropOnPut) z.properties[k] = clone(v);
          return null;
        }
      }
      throw new Error(`unexpected ${method} ${url}`);
    },
  };
}

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log(`  ok  ${name}`); }
  catch (e) { failures++; console.log(`FAIL  ${name}\n      ${e.message}`); }
}
const writes = g => g.sent.map(([m, u]) => `${m} ${u}`);

// ---- body building ----
await check('buildCreateProperties: days sent whole, partial day merged onto base', () => {
  const p = buildCreateProperties(defaults(), { monday: { evening: { temperatureHeating: 21, temperatureCooling: 23 } } });
  assert.deepEqual(p.monday.evening, { hour: 17, minute: 0, temperatureHeating: 21, temperatureCooling: 23 });
  assert.deepEqual(p.monday.morning, HC3_DEFAULT_DAY.morning);
  for (const d of DAYS) assert.deepEqual(Object.keys(p[d]).sort(), ['day', 'evening', 'morning', 'night']);
});
await check('buildCreateProperties: empty devices left out, non-empty kept; no hand*/current* copied', () => {
  assert.equal('devices' in buildCreateProperties(src().properties, { devices: [] }), false);
  assert.equal('devices' in buildCreateProperties(src().properties, {}), false);
  assert.deepEqual(buildCreateProperties(defaults(), { devices: [7] }).devices, [7]);
  const p = buildCreateProperties(src().properties, {});
  for (const k of Object.keys(p)) assert.ok(!/^hand|^current|^vacationStart|^vacationEnd|incompatible|autoSet/.test(k), `copied ${k}`);
});

await check('create (no copyFrom): POST name only, then one PUT; verified; profiles reported as none', async () => {
  const g = gateway();
  const r = await H.create_climate_zone(g, { name: 'Study', properties: { temperatureSensors: [9003], vacationSetPointHeating: 16 } });
  assert.equal(r.zoneId, 6);
  assert.deepEqual(writes(g), ['POST /api/panels/climate', 'PUT /api/panels/climate/6']);
  assert.deepEqual(g.sent[0][2], { name: 'Study' });
  const put = g.sent[1][2];
  assert.equal('devices' in put.properties, false, 'devices: [] must not be sent');
  assert.deepEqual(put.properties.temperatureSensors, [9003]);
  assert.equal(r.zone.properties.vacationSetPointHeating, 16);
  assert.deepEqual(r.profiles, [{ profileId: 1, name: 'Normal', action: 'none' }]);
  assert.match(r.hint, /did not add the zone to any profile/);
});

// ---- copyFrom ----
await check('copyFrom copies schedule/vacation/strategy, clears devices and sensors', async () => {
  const g = gateway();
  const r = await H.create_climate_zone(g, { name: 'Study', copyFrom: 5 });
  const z = g.zones.find(x => x.id === r.zoneId).properties;
  assert.deepEqual(z.devices, []);
  assert.deepEqual(z.temperatureSensors, []);
  assert.deepEqual(z.wednesday, srcDay);
  assert.deepEqual([z.vacationMode, z.vacationSetPointHeating, z.vacationSetPointCooling], ['Heat', 20, 26]);
  assert.equal(z.handTimestamp, 0, 'manual setting must not be copied');
  assert.equal('temperatureSensors' in g.sent[1][2].properties, false);
  assert.equal(r.copiedFrom.id, 5);
});
await check('copyFrom + supplied sensors and a partial day: supplied wins, rest from source', async () => {
  const g = gateway();
  const r = await H.create_climate_zone(g, { name: 'Study', copyFrom: 5, properties: { temperatureSensors: [9003], friday: { night: { temperatureHeating: 16, temperatureCooling: 18 } } } });
  const z = g.zones.find(x => x.id === r.zoneId).properties;
  assert.deepEqual(z.temperatureSensors, [9003]);
  assert.deepEqual(z.friday.night, { hour: 0, minute: 0, temperatureHeating: 16, temperatureCooling: 18 });
  assert.deepEqual(z.friday.morning, srcDay.morning);
  assert.deepEqual(z.devices, []);
});
await check('copyFrom unknown zone refused, nothing sent', async () => {
  const g = gateway();
  await assert.rejects(H.create_climate_zone(g, { name: 'X', copyFrom: 99 }), /no zone 99 to copy from/);
  assert.equal(g.sent.length, 0);
});

// ---- slot gap ----
await check('slot gap under 2 refused before anything is created, slot named', async () => {
  const g = gateway();
  await assert.rejects(
    H.create_climate_zone(g, { name: 'X', properties: { tuesday: { day: { temperatureHeating: 21, temperatureCooling: 22.5 } } } }),
    e => /tuesday day: cooling 22.5 is 1.5 above heating 21; HC3 needs at least 2/.test(e.message) && /Nothing was sent/.test(e.message),
  );
  assert.equal(g.sent.length, 0);
});
await check('slot gap of exactly 2 accepted', async () => {
  const g = gateway();
  await H.create_climate_zone(g, { name: 'X', properties: { tuesday: { day: { temperatureHeating: 21, temperatureCooling: 23 } } } });
  assert.equal(g.sent.length, 2);
});
await check('other refusals send nothing: bad mode, unknown property, bad slot key, duplicate name, device owned by another zone', async () => {
  const g = gateway();
  await assert.rejects(H.create_climate_zone(g, { name: 'X', mode: 'Heat' }), /mode must be one of Schedule/);
  await assert.rejects(H.create_climate_zone(g, { name: 'X', properties: { handMode: 'Heat' } }), /properties.handMode is not accepted/);
  await assert.rejects(H.create_climate_zone(g, { name: 'X', properties: { monday: { noon: {} } } }), /monday.noon is not a slot/);
  await assert.rejects(H.create_climate_zone(g, { name: 'Lounge' }), /already exists \(id 5\)/);
  await assert.rejects(H.create_climate_zone(g, { name: 'X', properties: { devices: [9001] } }), /device 9001 already belongs to zone 5 \(Lounge\)/);
  assert.equal(g.sent.length, 0);
});

// ---- read-back ----
await check('read-back mismatch throws and names the field, zone left in place', async () => {
  const g = gateway({ dropOnPut: 'temperatureSensors' });
  await assert.rejects(
    H.create_climate_zone(g, { name: 'X', properties: { temperatureSensors: [9003] } }),
    e => /does not read back as submitted/.test(e.message) && /properties.temperatureSensors: submitted \[9003\], stored \[\]/.test(e.message),
  );
  assert.ok(g.zones.some(z => z.name === 'X'));
});
await check('PUT refused by HC3: half-made zone deleted, HC3 error returned', async () => {
  const g = gateway();
  const orig = g.request.bind(g);
  g.request = async (u, m, b) => { if (m === 'PUT') { g.sent.push([m, u, b]); throw httpErr(400, 'boom'); } return orig(u, m, b); };
  await assert.rejects(H.create_climate_zone(g, { name: 'X' }), /refused the properties write: HTTP 400: boom.*has been deleted again/s);
  assert.ok(!g.zones.some(z => z.name === 'X'));
});

// ---- delete ----
await check('delete refused while a profile names the zone, profiles listed, nothing sent', async () => {
  const g = gateway();
  await assert.rejects(H.delete_climate_zone(g, { zoneId: 5 }), /1 profile\(s\) still name it — 1 Normal \(Schedule\).*force: true/);
  assert.equal(g.sent.length, 0);
});
await check('delete with force: deleted, 404 confirmed, dropped profiles reported', async () => {
  const g = gateway();
  const r = await H.delete_climate_zone(g, { zoneId: 5, force: true });
  assert.deepEqual(r.droppedFromProfiles, [{ profileId: 1, name: 'Normal', mode: 'Schedule' }]);
  assert.deepEqual(writes(g), ['DELETE /api/panels/climate/5']);
});
await check('delete of a zone no profile names needs no force', async () => {
  const g = gateway({ profiles: [{ id: 1, name: 'Normal', climateZones: [] }] });
  const r = await H.delete_climate_zone(g, { zoneId: 5 });
  assert.equal(r.deleted, 5);
});
await check('delete of an unknown zone lists the real ones', async () => {
  const g = gateway();
  await assert.rejects(H.delete_climate_zone(g, { zoneId: 42 }), /no zone 42\. Zones: 5 Lounge/);
});

// ---- update_climate_zone on a deviceless zone ----
await check('update_climate_zone on a zone with no devices does not send devices: []', async () => {
  const g = gateway();
  const { zoneId } = await H.create_climate_zone(g, { name: 'X' });
  g.sent.length = 0;
  await H.update_climate_zone(g, { zoneId, properties: { vacationSetPointHeating: 15 } });
  assert.equal('devices' in g.sent[0][2].properties, false);
});

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nunit-climate-zones: all passed');
