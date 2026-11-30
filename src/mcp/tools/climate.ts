// Climate-zone tools.

import { ToolModule } from './registry';
import { deepMerge, verifyWrite } from '../util';
import { isNotFound } from '../hc3-client';

export const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
export const SLOTS = ['morning', 'day', 'evening', 'night'] as const;
/** HC3 refuses a slot whose cooling setpoint is less than this above heating (probed 30 Nov 2026: 0, 1, 1.5 refused; 2 accepted). */
export const MIN_SLOT_GAP = 2;
/** What POST /api/panels/climate gives a name-only zone (5.2x, probed 30 Nov 2026). Used to check partial slots before anything is created. */
export const HC3_DEFAULT_DAY = {
  morning: { hour: 7, minute: 0, temperatureHeating: 20, temperatureCooling: 22 },
  day: { hour: 9, minute: 0, temperatureHeating: 19, temperatureCooling: 21 },
  evening: { hour: 17, minute: 0, temperatureHeating: 20, temperatureCooling: 22 },
  night: { hour: 22, minute: 0, temperatureHeating: 18, temperatureCooling: 20 },
};
const ZONE_MODES = ['Schedule', 'Manual', 'Vacation'];
const PROP_MODES = ['Heat', 'Cool', 'Auto', 'Off'];
/** Fields create_climate_zone accepts in `properties`; anything else is refused rather than sent and silently dropped. */
const CREATE_PROPS = new Set<string>([
  'mode', ...DAYS, 'vacationMode', 'vacationSetPointHeating', 'vacationSetPointCooling',
  'devices', 'temperatureSensors', 'calculationStrategy',
]);
/** What copyFrom copies: schedule, heat/cool mode, vacation settings, strategy. Never devices, sensors or a manual (hand*) setting. */
const COPY_PROPS = ['mode', ...DAYS, 'vacationMode', 'vacationSetPointHeating', 'vacationSetPointCooling', 'calculationStrategy'];

/** Every slot in `days` must have cooling >= heating + MIN_SLOT_GAP. Returns the offending slots, HC3's wording. */
export function slotGapErrors(days: Record<string, any>): string[] {
  const bad: string[] = [];
  for (const d of DAYS) {
    const day = days?.[d];
    if (!day) continue;
    for (const s of SLOTS) {
      const slot = day[s];
      if (!slot) continue;
      const h = slot.temperatureHeating, c = slot.temperatureCooling;
      if (typeof h !== 'number' || typeof c !== 'number') {
        bad.push(`${d} ${s}: temperatureHeating and temperatureCooling must both be numbers (got ${JSON.stringify(h)}, ${JSON.stringify(c)})`);
      } else if (c - h < MIN_SLOT_GAP) {
        bad.push(`${d} ${s}: cooling ${c} is ${+(c - h).toFixed(2)} above heating ${h}; HC3 needs at least ${MIN_SLOT_GAP} (heat-only rooms: cooling = heating + 2)`);
      }
    }
  }
  return bad;
}

/** Check a day's shape: only known slots, each slot only hour/minute/temperatureHeating/temperatureCooling. */
function checkDayShape(day: string, value: any): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`create_climate_zone: properties.${day} must be an object of slots (${SLOTS.join(', ')}). Nothing was sent.`);
  }
  for (const [s, slot] of Object.entries(value)) {
    if (!(SLOTS as readonly string[]).includes(s)) {
      throw new Error(`create_climate_zone: properties.${day}.${s} is not a slot; slots are ${SLOTS.join(', ')}. Nothing was sent.`);
    }
    if (slot === null || typeof slot !== 'object') throw new Error(`create_climate_zone: properties.${day}.${s} must be an object. Nothing was sent.`);
    for (const k of Object.keys(slot as any)) {
      if (!['hour', 'minute', 'temperatureHeating', 'temperatureCooling'].includes(k)) {
        throw new Error(`create_climate_zone: properties.${day}.${s}.${k} is not a slot field (hour, minute, temperatureHeating, temperatureCooling). Nothing was sent.`);
      }
    }
  }
}

/**
 * The properties body create_climate_zone PUTs, from a base (HC3's defaults or
 * the copyFrom zone) and the caller's fields. Pure, so it is unit-tested.
 *  - every day is sent WHOLE: HC3 replaces a day object outright, so a partial
 *    day zeroes the slots and times it omits;
 *  - `devices` is left out unless a non-empty list was supplied: HC3 refuses a
 *    properties write carrying `devices: []` ("properties have no devices");
 *  - `temperatureSensors` is sent only if supplied (a new zone starts with []).
 */
export function buildCreateProperties(base: Record<string, any>, supplied: Record<string, any> = {}): Record<string, any> {
  const out: Record<string, any> = {};
  for (const k of COPY_PROPS) {
    if (base?.[k] !== undefined) out[k] = (DAYS as readonly string[]).includes(k) ? JSON.parse(JSON.stringify(base[k])) : base[k];
  }
  for (const [k, v] of Object.entries(supplied)) {
    if ((DAYS as readonly string[]).includes(k)) {
      out[k] = deepMerge(out[k] ?? HC3_DEFAULT_DAY, v);
    } else if (k === 'devices') {
      if (Array.isArray(v) && v.length > 0) out.devices = v;
    } else {
      out[k] = v;
    }
  }
  return out;
}

export const climate: ToolModule = {
  schemas: [
    {
      name: 'get_climate_zones',
      description: 'Get all climate zones',
      inputSchema: {
        type: 'object',
        properties: {
          detailed: {
            type: 'boolean',
            description: 'Return detailed climate zone information (default: false)',
          },
        },
      },
    },
    {
      name: 'get_climate_zone',
      description: 'Get specific climate zone by ID',
      inputSchema: {
        type: 'object',
        properties: {
          zoneId: {
            type: 'number',
            description: 'Climate zone ID',
          },
        },
        required: ['zoneId'],
      },
    },
    {
      name: 'update_climate_zone',
      description: 'Update climate zone fields in a single atomic PUT. Use `topLevel` for zone-body fields (e.g., `name`, `active`, `mode`) and `properties` for nested zone properties (e.g., `handSetPointHeating`, `vacationMode`, schedule objects like `monday.morning`). At least one must be provided. `properties` is written via read-modify-write: the tool fetches the current zone, deep-merges submitted scalars and nested-object keys into the existing properties, then PUTs the merged result. This preserves unsubmitted sibling keys inside schedule sub-objects. Array-valued properties (`devices`, `incompatibleDevices`, `temperatureSensors`) are fully replaced by whatever is submitted, so submit the complete array if editing them. Writes are verified by refetching and comparing each submitted field; throws on any mismatch rather than silently succeeding. HC3 enforces a minimum gap between each slot\'s heating and cooling setpoints and refuses the whole write with HTTP 400 "<day> <slot> incorrect distance between temperatureCooling and temperatureHeating": widen that slot\'s gap and resend.',
      inputSchema: {
        type: 'object',
        properties: {
          zoneId: {
            type: 'number',
            description: 'Climate zone ID',
          },
          topLevel: {
            type: 'object',
            description: 'Top-level zone fields to modify (e.g., {name: "New Name", active: true, mode: "Schedule"}). Sent at the root of the PUT body.',
          },
          properties: {
            type: 'object',
            description: 'Nested zone properties to modify. Scalars (handSetPointHeating, vacationMode, etc.) and schedule sub-objects (monday.morning, etc.) are deep-merged into the current zone via read-modify-write, so sibling keys are preserved. Array-valued properties (devices, incompatibleDevices, temperatureSensors) are fully replaced — submit the full current array if editing them.',
          },
        },
        required: ['zoneId'],
      },
    },
    {
      name: 'create_climate_zone',
      description: 'Create a climate zone. HC3\'s POST /api/panels/climate takes only the name and **silently ignores any properties in the same body** (a full schedule comes back as defaults; verified 30 Nov 2026), so this POSTs the name and then PUTs the rest, and re-fetches to verify every submitted field (throws on any mismatch). HC3 defaults for a bare zone: Schedule, Heat, 07:00 20/22, 09:00 19/21, 17:00 20/22, 22:00 18/20, vacation Heat 18/26, no devices or sensors. Traps handled here: every day is sent whole, because HC3 replaces a day object outright and zeroes the slots it omits; each slot needs temperatureCooling at least 2 above temperatureHeating or HC3 refuses the whole write (400 "<day> <slot> incorrect distance ..."), so this is checked before anything is created and the bad slots named; HC3 refuses a properties write carrying `devices: []`, so an empty device list is simply left out. `copyFrom` starts from another zone\'s schedule, heat/cool mode, vacation settings and calculation strategy; devices and temperatureSensors are NEVER copied (they stay empty unless supplied), so a new zone cannot take over another zone\'s thermostat, and no manual (hand*) setting is copied. HC3 does **not** add a new zone to any profile: the result lists each profile\'s action for it (normally "none"). This tool never changes profiles; use set_profile_climate_zone_action. If the follow-up PUT is refused, the half-made zone is deleted and the HC3 error returned.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Zone name.' },
          active: { type: 'boolean', description: 'Default true.' },
          mode: { type: 'string', enum: ZONE_MODES, description: 'Zone mode, default "Schedule". "Manual" sets a manual mode; only use it if asked.' },
          copyFrom: { type: 'number', description: 'Existing zone id to copy schedule, heat/cool mode, vacation settings and calculationStrategy from. Devices and sensors are not copied.' },
          properties: {
            type: 'object',
            description: 'Optional, applied over copyFrom (or HC3\'s defaults): mode ("Heat"|"Cool"|"Auto"|"Off"); monday..sunday, each {morning, day, evening, night} of {hour, minute, temperatureHeating, temperatureCooling} (partial days are merged onto the base and sent whole); vacationMode, vacationSetPointHeating, vacationSetPointCooling; devices (thermostat/hvacSystem device ids; must not belong to another zone); temperatureSensors (sensor device ids); calculationStrategy (e.g. "avg", "min", "max").',
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'delete_climate_zone',
      description: 'Delete a climate zone via DELETE /api/panels/climate/{id}. HC3 deletes it **even when a profile still names it, and silently drops it from those profiles** (verified 30 Nov 2026), so this refuses while any profile has an entry for the zone and lists those profiles; pass force: true to delete anyway. Verified afterwards: the GET by id must 404 and no profile may still name it.',
      inputSchema: {
        type: 'object',
        properties: {
          zoneId: { type: 'number', description: 'Climate zone id.' },
          force: { type: 'boolean', description: 'Delete even though profiles name the zone (their entries for it are dropped by HC3).' },
        },
        required: ['zoneId'],
      },
    },
  ],

  handlers: {
    async get_climate_zones(hc3, args: { detailed?: boolean }): Promise<any> {
      const detailed = args.detailed ? '?detailed=true' : '';
      return await hc3.request(`/api/panels/climate${detailed}`);
    },

    async get_climate_zone(hc3, args: { zoneId: number }): Promise<any> {
      return await hc3.request(`/api/panels/climate/${args.zoneId}`);
    },

    async update_climate_zone(hc3, args: {
      zoneId: number;
      topLevel?: Record<string, any>;
      properties?: Record<string, any>;
    }): Promise<any> {
      const { zoneId, topLevel, properties } = args;

      const topLevelKeys = topLevel ? Object.keys(topLevel) : [];
      const propertiesKeys = properties ? Object.keys(properties) : [];
      if (topLevelKeys.length === 0 && propertiesKeys.length === 0) {
        throw new Error(
          'update_climate_zone requires at least one of topLevel or properties with at least one field.'
        );
      }

      const body: Record<string, any> = {};
      if (topLevelKeys.length > 0) {
        Object.assign(body, topLevel);
      }
      if (propertiesKeys.length > 0) {
        // Read-modify-write so partial submissions in nested schedule objects
        // (e.g. {monday: {morning: {...}}}) don't wipe sibling keys.
        const current = await hc3.request(`/api/panels/climate/${zoneId}`);
        const currentProps = current?.properties ?? {};
        body.properties = deepMerge(currentProps, properties);
        // HC3 refuses any properties write carrying `devices: []` ("properties
        // have no devices"), so on a zone with no devices the merged body must
        // leave the key out (verified 30 Nov 2026).
        if (Array.isArray(body.properties.devices) && body.properties.devices.length === 0) delete body.properties.devices;
      }

      await hc3.request(`/api/panels/climate/${zoneId}`, 'PUT', body);
      const after = await hc3.request(`/api/panels/climate/${zoneId}`);
      verifyWrite(topLevel, properties, after, `climate zone ${zoneId}`);

      const submittedSummary: Record<string, any> = {};
      if (topLevelKeys.length > 0) submittedSummary.topLevel = topLevel;
      if (propertiesKeys.length > 0) submittedSummary.properties = properties;
      return {
        zoneId,
        submitted: submittedSummary,
        verified: true
      };
    },
    async create_climate_zone(hc3, args: {
      name: string; active?: boolean; mode?: string; copyFrom?: number; properties?: Record<string, any>;
    }): Promise<any> {
      const name = args?.name;
      if (typeof name !== 'string' || name.trim() === '') throw new Error('create_climate_zone requires a non-empty name.');
      if (args.active !== undefined && typeof args.active !== 'boolean') throw new Error('create_climate_zone: active must be a boolean.');
      if (args.mode !== undefined && !ZONE_MODES.includes(args.mode)) {
        throw new Error(`create_climate_zone: mode must be one of ${ZONE_MODES.join(', ')} (got ${JSON.stringify(args.mode)}). Nothing was sent.`);
      }
      const supplied = args.properties ?? {};
      if (supplied === null || typeof supplied !== 'object' || Array.isArray(supplied)) throw new Error('create_climate_zone: properties must be an object.');
      for (const k of Object.keys(supplied)) {
        if (!CREATE_PROPS.has(k)) {
          throw new Error(`create_climate_zone: properties.${k} is not accepted here (accepted: ${[...CREATE_PROPS].join(', ')}). Nothing was sent.`);
        }
      }
      if (supplied.mode !== undefined && !PROP_MODES.includes(supplied.mode)) {
        throw new Error(`create_climate_zone: properties.mode must be one of ${PROP_MODES.join(', ')} (got ${JSON.stringify(supplied.mode)}). Nothing was sent.`);
      }
      for (const k of ['devices', 'temperatureSensors']) {
        const v = supplied[k];
        if (v !== undefined && (!Array.isArray(v) || !v.every((x: any) => typeof x === 'number'))) {
          throw new Error(`create_climate_zone: properties.${k} must be an array of device ids. Nothing was sent.`);
        }
      }
      for (const d of DAYS) if (supplied[d] !== undefined) checkDayShape(d, supplied[d]);

      // detailed=true: the plain list may omit properties, and devices are needed below.
      const zones: any[] = await hc3.request('/api/panels/climate?detailed=true');
      if (zones.some(z => z.name === name)) {
        throw new Error(`create_climate_zone: a zone named ${JSON.stringify(name)} already exists (id ${zones.find(z => z.name === name).id}). Nothing was sent.`);
      }
      let source: any;
      if (args.copyFrom !== undefined) {
        if (typeof args.copyFrom !== 'number') throw new Error('create_climate_zone: copyFrom must be a zone id.');
        try { source = await hc3.request(`/api/panels/climate/${args.copyFrom}`); }
        catch (e) {
          if (isNotFound(e)) throw new Error(`create_climate_zone: no zone ${args.copyFrom} to copy from. Zones: ${zones.map(z => `${z.id} ${z.name}`).join(', ')}. Nothing was sent.`);
          throw e;
        }
      }
      // A device already driven by another zone would be taken over.
      for (const dev of supplied.devices ?? []) {
        const owner = zones.find(z => (z.properties?.devices ?? []).includes(dev));
        if (owner) throw new Error(`create_climate_zone: device ${dev} already belongs to zone ${owner.id} (${owner.name}). Nothing was sent.`);
      }

      // Check the slots against the base we know before anything is created.
      const preBase = source?.properties ?? Object.fromEntries(DAYS.map(d => [d, HC3_DEFAULT_DAY]));
      const pre = buildCreateProperties(preBase, supplied);
      const preBad = slotGapErrors(pre);
      if (preBad.length) {
        throw new Error(`create_climate_zone: HC3 would refuse these slots (it needs temperatureCooling >= temperatureHeating + ${MIN_SLOT_GAP}):\n  - ${preBad.join('\n  - ')}\nNothing was sent.`);
      }

      const created: any = await hc3.request('/api/panels/climate', 'POST', { name });
      const zoneId = created?.id;
      if (typeof zoneId !== 'number') {
        throw new Error(`create_climate_zone: HC3 returned no id. Raw: ${JSON.stringify(created).slice(0, 300)}`);
      }
      const fresh: any = await hc3.request(`/api/panels/climate/${zoneId}`);
      // Build on what HC3 actually stored (its defaults), or the copy source.
      const props = buildCreateProperties(source?.properties ?? fresh?.properties ?? {}, supplied);
      const bad = slotGapErrors(props);
      const topLevel: Record<string, any> = { name };
      if (args.active !== undefined) topLevel.active = args.active;
      if (args.mode !== undefined) topLevel.mode = args.mode;

      const rollback = async (why: string): Promise<never> => {
        let rolled = 'deleted again';
        try { await hc3.request(`/api/panels/climate/${zoneId}`, 'DELETE'); }
        catch (e: any) { rolled = `NOT deleted (${e?.message}); remove it with delete_climate_zone ${zoneId}`; }
        throw new Error(`create_climate_zone: ${why} Zone ${zoneId} was created and has been ${rolled}.`);
      };
      if (bad.length) await rollback(`HC3's defaults differ from those expected and these slots would be refused:\n  - ${bad.join('\n  - ')}\n`);

      const body: Record<string, any> = { ...topLevel };
      if (Object.keys(props).length) body.properties = props;
      try {
        await hc3.request(`/api/panels/climate/${zoneId}`, 'PUT', body);
      } catch (e: any) {
        await rollback(`HC3 refused the properties write: ${e?.message}.`);
      }

      const after: any = await hc3.request(`/api/panels/climate/${zoneId}`);
      try {
        verifyWrite(topLevel, props, after, `climate zone ${zoneId}`);
        if (!supplied.devices?.length && (after?.properties?.devices ?? []).length) {
          throw new Error(`climate zone ${zoneId} has devices ${JSON.stringify(after.properties.devices)} though none were supplied.`);
        }
        if (!supplied.temperatureSensors && (after?.properties?.temperatureSensors ?? []).length) {
          throw new Error(`climate zone ${zoneId} has temperatureSensors ${JSON.stringify(after.properties.temperatureSensors)} though none were supplied.`);
        }
      } catch (e: any) {
        throw new Error(`create_climate_zone: zone ${zoneId} was created but does not read back as submitted. ${e.message}\nIt has been left in place; fix it with update_climate_zone or remove it with delete_climate_zone.`);
      }

      const profiles: any = await hc3.request('/api/profiles');
      const inProfiles = (profiles?.profiles ?? []).map((p: any) => {
        const entry = (p.climateZones ?? []).find((z: any) => z.id === zoneId);
        return { profileId: p.id, name: p.name, action: entry ? { mode: entry.mode, ...(entry.properties ? { properties: entry.properties } : {}) } : 'none' };
      });
      return {
        zoneId,
        ...(source ? { copiedFrom: { id: source.id, name: source.name, fields: COPY_PROPS.filter(k => source.properties?.[k] !== undefined) } } : {}),
        zone: after,
        profiles: inProfiles,
        hint: inProfiles.every((p: any) => p.action === 'none')
          ? 'HC3 did not add the zone to any profile; set its action per profile with set_profile_climate_zone_action.'
          : 'Some profiles already name the zone (see profiles).',
      };
    },

    async delete_climate_zone(hc3, args: { zoneId: number; force?: boolean }): Promise<any> {
      if (typeof args?.zoneId !== 'number') throw new Error('delete_climate_zone requires numeric zoneId.');
      let zone: any;
      try { zone = await hc3.request(`/api/panels/climate/${args.zoneId}`); }
      catch (e) {
        if (isNotFound(e)) {
          const zones: any[] = await hc3.request('/api/panels/climate');
          throw new Error(`delete_climate_zone: no zone ${args.zoneId}. Zones: ${zones.map(z => `${z.id} ${z.name}`).join(', ')}.`);
        }
        throw e;
      }
      const naming = async () => ((await hc3.request('/api/profiles') as any)?.profiles ?? [])
        .map((p: any) => ({ p, entry: (p.climateZones ?? []).find((z: any) => z.id === args.zoneId) }))
        .filter((x: any) => x.entry)
        .map((x: any) => ({ profileId: x.p.id, name: x.p.name, mode: x.entry.mode }));
      const before = await naming();
      if (before.length && args.force !== true) {
        throw new Error(
          `delete_climate_zone refuses zone ${args.zoneId} (${zone?.name}): ${before.length} profile(s) still name it — ` +
          `${before.map((x: any) => `${x.profileId} ${x.name} (${x.mode})`).join(', ')}. HC3 would delete it anyway and silently drop those entries. ` +
          `Pass force: true to do that. Nothing was changed.`
        );
      }
      await hc3.request(`/api/panels/climate/${args.zoneId}`, 'DELETE');
      let stillThere = false;
      try { await hc3.request(`/api/panels/climate/${args.zoneId}`); stillThere = true; }
      catch (e) { if (!isNotFound(e)) throw e; }
      if (stillThere) throw new Error(`delete_climate_zone: HC3 accepted the DELETE but zone ${args.zoneId} still reads back.`);
      const after = await naming();
      if (after.length) {
        throw new Error(`delete_climate_zone: zone ${args.zoneId} is gone but profile(s) still name it: ${after.map((x: any) => `${x.profileId} ${x.name}`).join(', ')}.`);
      }
      return { deleted: args.zoneId, name: zone?.name, droppedFromProfiles: before };
    },
  },
};
