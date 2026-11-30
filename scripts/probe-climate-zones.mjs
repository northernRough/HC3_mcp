#!/usr/bin/env node
// Probe — climate zone create/delete. Throwaway zones named zz-mcp-probe*,
// no devices or sensors, removed in finally. Measures:
//   - the minimum body POST /api/panels/climate accepts, its status and body,
//     and the id HC3 assigns;
//   - the defaults HC3 fills in for a name-only zone;
//   - whether POST takes a full properties block, and whether it enforces the
//     heating/cooling slot gap that PUT enforces;
//   - whether HC3 adds a new zone to the existing profiles by itself, and with
//     what action;
//   - what DELETE returns, what a GET of the deleted id returns, and whether
//     the profiles drop the zone.
//
//   sudo node scripts/probe-climate-zones.mjs     (reads /etc/hc3-mcp/.env)
// Env: PROBE_ZONE=<existing zone id to copy from, read only>

import { client } from './probe.mjs';
const SRC = Number(process.env.PROBE_ZONE); if (!SRC) throw new Error('set PROBE_ZONE');

const hc3 = await client();
const raw = async (path, method = 'GET', body) => {
  try { return { ok: true, v: await hc3.request(path, method, body) }; }
  catch (e) { return { ok: false, err: e.message, status: e.status ?? e.statusCode }; }
};
const show = (label, r, n = 600) => console.log(`  ${label}: ${JSON.stringify(r).slice(0, n)}`);
const zoneIds = async () => (await hc3.request('/api/panels/climate')).map(z => z.id);
const profileView = async id => {
  const p = await hc3.request('/api/profiles');
  return p.profiles.map(x => ({ profile: x.id, name: x.name, entry: (x.climateZones ?? []).find(z => z.id === id) ?? 'none' }));
};

const created = [];
const findNew = async before => (await zoneIds()).filter(i => !before.includes(i));

try {
  const before = await zoneIds();
  console.log(`  zones before: ${JSON.stringify(before)}`);

  // 1. name only
  const a = await raw('/api/panels/climate', 'POST', { name: 'zz-mcp-probe' });
  show('POST {name}', a);
  let idA = typeof a.v?.id === 'number' ? a.v.id : (await findNew(before))[0];
  if (idA !== undefined) created.push(idA);
  if (idA === undefined) {
    // 1b. name + top-level fields
    const b = await raw('/api/panels/climate', 'POST', { name: 'zz-mcp-probe', active: true, mode: 'Schedule' });
    show('POST {name,active,mode}', b);
    idA = typeof b.v?.id === 'number' ? b.v.id : (await findNew(before))[0];
    if (idA !== undefined) created.push(idA);
  }
  if (idA === undefined) throw new Error('no zone created by either minimal body');
  console.log(`  id assigned: ${idA} (max before was ${Math.max(...before)})`);
  show('GET new (defaults)', await raw(`/api/panels/climate/${idA}`), 4000);
  show('profiles for new zone', await profileView(idA), 1500);

  // 2. full properties at POST, copied from an existing zone (PROBE_ZONE) minus devices/sensors
  const den = await hc3.request('/api/panels/climate/' + SRC);
  const props = { ...den.properties, devices: [], temperatureSensors: [] };
  for (const k of ['currentTemperature', 'currentTemperatureHeating', 'currentTemperatureCooling', 'incompatibleDevices']) delete props[k];
  props.monday = { ...props.monday, morning: { ...props.monday.morning, temperatureHeating: 19.5, temperatureCooling: 21.5 } };
  const before2 = await zoneIds();
  const c = await raw('/api/panels/climate', 'POST', { name: 'zz-mcp-probe-2', active: true, mode: 'Schedule', properties: props });
  show('POST full properties', c, 300);
  const idC = typeof c.v?.id === 'number' ? c.v.id : (await findNew(before2))[0];
  if (idC !== undefined) {
    created.push(idC);
    const g = await hc3.request(`/api/panels/climate/${idC}`);
    show('GET full: mode/monday.morning/vacation/strategy/devices', {
      mode: g.mode, active: g.active, pmode: g.properties.mode, mon: g.properties.monday?.morning,
      vac: [g.properties.vacationMode, g.properties.vacationSetPointHeating, g.properties.vacationSetPointCooling],
      strat: g.properties.calculationStrategy, devices: g.properties.devices, sensors: g.properties.temperatureSensors,
      hand: [g.properties.handMode, g.properties.handTimestamp],
    }, 1500);
  }

  // 3. slot gap at POST
  const bad = { ...props, monday: { ...props.monday, morning: { ...props.monday.morning, temperatureHeating: 22, temperatureCooling: 22 } } };
  const before3 = await zoneIds();
  const d = await raw('/api/panels/climate', 'POST', { name: 'zz-mcp-probe-3', properties: bad });
  show('POST bad slot gap (cool==heat)', d, 400);
  const idD = typeof d.v?.id === 'number' ? d.v.id : (await findNew(before3))[0];
  if (idD !== undefined) {
    created.push(idD);
    const g = await hc3.request(`/api/panels/climate/${idD}`);
    show('  -> stored monday.morning', g.properties.monday?.morning);
  }
  const bad1 = { ...props, monday: { ...props.monday, morning: { ...props.monday.morning, temperatureHeating: 22, temperatureCooling: 23 } } };
  if (idC !== undefined) show('PUT gap 1.0 on probe-2', await raw(`/api/panels/climate/${idC}`, 'PUT', { properties: bad1 }), 300);
  const bad15 = { ...props, monday: { ...props.monday, morning: { ...props.monday.morning, temperatureHeating: 22, temperatureCooling: 23.5 } } };
  if (idC !== undefined) show('PUT gap 1.5 on probe-2', await raw(`/api/panels/climate/${idC}`, 'PUT', { properties: bad15 }), 300);

  // 4. delete
  const del = await raw(`/api/panels/climate/${idA}`, 'DELETE');
  show('DELETE', del);
  created.splice(created.indexOf(idA), 1);
  show('GET deleted id', await raw(`/api/panels/climate/${idA}`), 300);
  show('profiles after delete', await profileView(idA), 800);
  show('DELETE again (already gone)', await raw(`/api/panels/climate/${idA}`, 'DELETE'), 300);
} finally {
  for (const id of created) show(`cleanup DELETE ${id}`, await raw(`/api/panels/climate/${id}`, 'DELETE'), 200);
  const left = (await hc3.request('/api/panels/climate')).filter(z => /^zz-mcp-probe/.test(z.name));
  console.log(`  leftover probe zones: ${JSON.stringify(left.map(z => [z.id, z.name]))}`);
}
