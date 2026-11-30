#!/usr/bin/env node
// Live check of create_climate_zone / delete_climate_zone themselves on a
// throwaway zone (copyFrom PROBE_ZONE, sensor PROBE_SENSOR, one partial day), removed in finally.
//   sudo node scripts/probe-climate-zones-tool.mjs
import { client } from './probe.mjs';
const SRC = Number(process.env.PROBE_ZONE); if (!SRC) throw new Error('set PROBE_ZONE');
const SENSOR = Number(process.env.PROBE_SENSOR); if (!SENSOR) throw new Error('set PROBE_SENSOR');
const { climate } = await import('../out/mcp/tools/climate.js');
const hc3 = await client(); const H = climate.handlers;
let id;
try {
  const r = await H.create_climate_zone(hc3, { name: 'zz-mcp-probe', copyFrom: SRC,
    properties: { temperatureSensors: [SENSOR], saturday: { night: { temperatureHeating: 16, temperatureCooling: 18 } } } });
  id = r.zoneId;
  const p = r.zone.properties;
  console.log(JSON.stringify({ id, mode: r.zone.mode, sat: p.saturday, mon: p.monday.evening, vac: [p.vacationMode, p.vacationSetPointHeating, p.vacationSetPointCooling], dev: p.devices, sens: p.temperatureSensors, hand: p.handTimestamp, profiles: r.profiles, copied: r.copiedFrom }));
  await H.update_climate_zone(hc3, { zoneId: id, properties: { vacationSetPointHeating: 15 } });
  console.log('update on deviceless zone: ok, vac now', (await hc3.request(`/api/panels/climate/${id}`)).properties.vacationSetPointHeating);
  try { await H.create_climate_zone(hc3, { name: 'zz-mcp-probe-gap', properties: { monday: { day: { temperatureHeating: 20, temperatureCooling: 21 } } } }); console.log('GAP NOT REFUSED'); }
  catch (e) { console.log('gap refusal:', e.message.split('\n')[1]); }
  const d = await H.delete_climate_zone(hc3, { zoneId: id });
  console.log('delete:', JSON.stringify(d)); id = undefined;
} finally {
  if (id) { await hc3.request(`/api/panels/climate/${id}`, 'DELETE'); console.log('cleanup deleted', id); }
  console.log('leftovers', JSON.stringify((await hc3.request('/api/panels/climate')).filter(z => /^zz-mcp-probe/.test(z.name)).map(z => z.id)));
}
