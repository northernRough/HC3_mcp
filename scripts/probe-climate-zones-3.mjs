#!/usr/bin/env node
// Probe 3 — does a deviceless zone STORE a properties PUT that omits the
// `devices` key, and does a partial properties PUT keep the keys it omits?
// Throwaway zone, removed in finally.   sudo node scripts/probe-climate-zones-3.mjs
import { client } from './probe.mjs';
const SRC = Number(process.env.PROBE_ZONE); if (!SRC) throw new Error('set PROBE_ZONE');
const SENSOR = Number(process.env.PROBE_SENSOR); if (!SENSOR) throw new Error('set PROBE_SENSOR');
const hc3 = await client();
const show = (l, v) => console.log(`  ${l}: ${JSON.stringify(v).slice(0, 700)}`);
let id;
try {
  id = (await hc3.request('/api/panels/climate', 'POST', { name: 'zz-mcp-probe' })).id;
  const get = async () => (await hc3.request(`/api/panels/climate/${id}`)).properties;
  const den = (await hc3.request('/api/panels/climate/' + SRC)).properties;
  await hc3.request(`/api/panels/climate/${id}`, 'PUT', { properties: { vacationSetPointHeating: 17 } });
  let p = await get();
  show('partial PUT vac 17 -> vac, monday.morning (default 20/22), sensors', [p.vacationSetPointHeating, p.monday.morning, p.temperatureSensors]);
  const days = Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map(d => [d, den[d]]));
  await hc3.request(`/api/panels/climate/${id}`, 'PUT', { properties: { ...days, vacationMode: 'Heat', vacationSetPointHeating: 20, vacationSetPointCooling: 26, calculationStrategy: 'min', temperatureSensors: [SENSOR] } });
  p = await get();
  show('schedule+vac+sensor, no devices key', { eve: p.sunday.evening, vac: [p.vacationSetPointHeating, p.vacationSetPointCooling], strat: p.calculationStrategy, sens: p.temperatureSensors, dev: p.devices });
  await hc3.request(`/api/panels/climate/${id}`, 'PUT', { properties: { monday: { morning: { temperatureHeating: 21, temperatureCooling: 23 } } } });
  p = await get();
  show('nested partial monday.morning heat/cool only -> morning, monday.day', [p.monday.morning, p.monday.day]);
  try { await hc3.request(`/api/panels/climate/${id}`, 'PUT', { properties: { monday: { morning: { temperatureHeating: 21, temperatureCooling: 22 } } } }); show('gap 1 on deviceless', 'accepted'); }
  catch (e) { show('gap 1 on deviceless', e.message.slice(0, 200)); }
} finally {
  if (id) { await hc3.request(`/api/panels/climate/${id}`, 'DELETE'); console.log(`  deleted ${id}`); }
  show('leftovers', (await hc3.request('/api/panels/climate')).filter(z => /^zz-mcp-probe/.test(z.name)).map(z => z.id));
}
