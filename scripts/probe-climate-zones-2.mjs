#!/usr/bin/env node
// Probe 2 — climate zone writes after create. Throwaway zone, throwaway
// hvacSystemHeat QuickApp as its device, throwaway profile; all removed in
// finally. Nothing pre-existing is written. Measures:
//   - which PUTs a deviceless zone accepts (top-level only; properties without
//     a devices key; temperatureSensors only);
//   - whether a throwaway QuickApp satisfies "properties have no devices";
//   - the minimum heating/cooling slot gap PUT accepts (0, 1, 1.5, 2);
//   - whether one PUT sets schedule + vacation + strategy + sensors together;
//   - whether a new profile lists existing zones by itself;
//   - what DELETE of a zone does when a profile names it.
//
//   sudo node scripts/probe-climate-zones-2.mjs
// Env: PROBE_ZONE=<existing zone id to copy from, read only>, PROBE_SENSOR=<a temperature sensor id>

import { client, withQuickApp } from './probe.mjs';
const SRC = Number(process.env.PROBE_ZONE); if (!SRC) throw new Error('set PROBE_ZONE');
const SENSOR = Number(process.env.PROBE_SENSOR); if (!SENSOR) throw new Error('set PROBE_SENSOR');

const hc3 = await client();
const raw = async (path, method = 'GET', body) => {
  try { return { ok: true, v: await hc3.request(path, method, body) }; }
  catch (e) { return { ok: false, err: e.message.slice(0, 260) }; }
};
const brief = r => r.ok ? 'ok' : r.err;
const show = (label, v, n = 500) => console.log(`  ${label}: ${typeof v === 'string' ? v : JSON.stringify(v).slice(0, n)}`);

const matched = (await hc3.request('/api/devices')).filter(d => new RegExp(process.env.PROBE_DEVICE_MATCH || '^$', 'i').test(d.name));
show('devices matching PROBE_DEVICE_MATCH', matched.map(d => [d.id, d.type, d.name, d.parentId]), 1500);

let zoneId, profileId;
try {
  const z = await hc3.request('/api/panels/climate', 'POST', { name: 'zz-mcp-probe' });
  zoneId = z.id;
  show('zone', zoneId);
  const get = () => hc3.request(`/api/panels/climate/${zoneId}`);

  show('PUT top-level {name, active, mode}', brief(await raw(`/api/panels/climate/${zoneId}`, 'PUT', { name: 'zz-mcp-probe-b', active: true, mode: 'Schedule' })));
  show('  read-back name/mode', (({ name, mode, active }) => ({ name, mode, active }))(await get()));
  show('PUT properties {vacationSetPointHeating} (no devices key)', brief(await raw(`/api/panels/climate/${zoneId}`, 'PUT', { properties: { vacationSetPointHeating: 17 } })));
  show('PUT properties {temperatureSensors:[]} only', brief(await raw(`/api/panels/climate/${zoneId}`, 'PUT', { properties: { temperatureSensors: [] } })));
  show('PUT full properties from GET, unchanged', brief(await raw(`/api/panels/climate/${zoneId}`, 'PUT', { properties: (await get()).properties })));

  await withQuickApp(async qa => {
    const cur = (await get()).properties;
    show('PUT properties {devices:[qa]} merged', brief(await raw(`/api/panels/climate/${zoneId}`, 'PUT', { properties: { ...cur, devices: [qa] } })));
    show('  read-back devices', (await get()).properties.devices);
    show('PUT properties {vacationSetPointHeating:17} only, device attached', brief(await raw(`/api/panels/climate/${zoneId}`, 'PUT', { properties: { vacationSetPointHeating: 17 } })));
    show('  read-back vac/devices', (({ vacationSetPointHeating, devices }) => ({ vacationSetPointHeating, devices }))((await get()).properties));

    for (const gap of [0, 1, 1.5, 2]) {
      const p = (await get()).properties;
      const mon = { ...p.monday, morning: { ...p.monday.morning, temperatureHeating: 21, temperatureCooling: 21 + gap } };
      const r = await raw(`/api/panels/climate/${zoneId}`, 'PUT', { properties: { ...p, monday: mon } });
      show(`gap ${gap}`, brief(r));
    }
    const den = (await hc3.request('/api/panels/climate/' + SRC)).properties;
    const sched = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(d => [d, den[d]]));
    const p = (await get()).properties;
    const all = { ...p, ...sched, vacationMode: den.vacationMode, vacationSetPointHeating: den.vacationSetPointHeating,
      vacationSetPointCooling: den.vacationSetPointCooling, calculationStrategy: 'min', temperatureSensors: [SENSOR] };
    show('PUT schedule+vacation+strategy+sensor in one', brief(await raw(`/api/panels/climate/${zoneId}`, 'PUT', { properties: all })));
    const g = (await get()).properties;
    show('  read-back', { mon: g.monday.evening, vac: [g.vacationMode, g.vacationSetPointHeating, g.vacationSetPointCooling], strat: g.calculationStrategy, sens: g.temperatureSensors, dev: g.devices }, 800);
    show('PUT devices:[] while sensors set', brief(await raw(`/api/panels/climate/${zoneId}`, 'PUT', { properties: { ...g, devices: [] } })));

    // profile behaviour
    const pc = await raw('/api/profiles', 'POST', { name: 'zz-mcp-probe' });
    profileId = pc.v?.id;
    show('POST profile', pc.ok ? { id: profileId, zones: (pc.v.climateZones ?? []).length } : pc.err);
    if (profileId) {
      const prof = await hc3.request(`/api/profiles/${profileId}`);
      show('  new profile names probe zone?', (prof.climateZones ?? []).find(x => x.id === zoneId) ?? 'none');
      show('  new profile zone ids', (prof.climateZones ?? []).map(x => x.id));
      show('PUT profile zone action', brief(await raw(`/api/profiles/${profileId}/climateZones/${zoneId}`, 'PUT', { mode: 'Schedule' })));
      show('  profile entry now', ((await hc3.request(`/api/profiles/${profileId}`)).climateZones ?? []).find(x => x.id === zoneId) ?? 'none');
      const other = await hc3.request('/api/profiles');
      show('  other profiles name probe zone?', other.profiles.filter(x => x.id !== profileId && (x.climateZones ?? []).some(c => c.id === zoneId)).map(x => x.id));
    }
    show('DELETE zone while profile names it', brief(await raw(`/api/panels/climate/${zoneId}`, 'DELETE')));
    const gone = await raw(`/api/panels/climate/${zoneId}`);
    show('  GET zone', brief(gone));
    if (!gone.ok) zoneId = undefined;
    if (profileId) show('  profile entry after delete', ((await hc3.request(`/api/profiles/${profileId}`)).climateZones ?? []).find(x => x.id === Number(z.id)) ?? 'none');
  }, { type: 'com.fibaro.hvacSystemHeat' });
} finally {
  if (zoneId) show(`cleanup zone ${zoneId}`, brief(await raw(`/api/panels/climate/${zoneId}`, 'DELETE')));
  if (profileId) show(`cleanup profile ${profileId}`, brief(await raw(`/api/profiles/${profileId}`, 'DELETE')));
  const left = (await hc3.request('/api/panels/climate')).filter(x => /^zz-mcp-probe/.test(x.name));
  const leftP = (await hc3.request('/api/profiles')).profiles.filter(x => /^zz-mcp-probe/.test(x.name));
  show('leftovers', { zones: left.map(x => x.id), profiles: leftP.map(x => x.id) });
}
