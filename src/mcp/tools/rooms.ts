// Room-management tools.

import { ToolModule } from './registry';
import { deepMerge, verifyWrite } from '../util';
import { isNotFound } from '../hc3-client';

const SECTION_NAME_MAX = 20;
function checkSectionName(tool: string, name: unknown): string {
  if (typeof name !== 'string' || name.trim() === '') throw new Error(`${tool} requires a non-empty name.`);
  if (name.length > SECTION_NAME_MAX) {
    throw new Error(`${tool}: name ${JSON.stringify(name)} is ${name.length} characters. HC3 silently cuts section names to ${SECTION_NAME_MAX}; use a shorter name. Nothing was sent.`);
  }
  return name;
}

export const rooms: ToolModule = {
  schemas: [
      {
        name: 'get_rooms',
        description: 'Get all rooms in the Fibaro HC3 system',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'get_room',
        description: 'Get a single room by id. Wraps GET /api/rooms/{id}.',
        inputSchema: {
          type: 'object',
          properties: { roomId: { type: 'number', description: 'Room id' } },
          required: ['roomId']
        }
      },
      {
        name: 'get_sections',
        description: 'List room sections: the grouping above rooms (e.g. a "Bedrooms" section holding the bedroom and ensuite rooms). Reads GET /api/sections and GET /api/rooms and returns each section, in sortOrder, with its rooms ({id, name}). Rooms whose sectionID matches no section are listed under `unsectioned`. Pass sectionId for one section. Use the ids with create_room/modify_room `sectionID` to move a room between sections. Read-only.',
        inputSchema: {
          type: 'object',
          properties: {
            sectionId: { type: 'number', description: 'Optional: return only this section.' },
          },
        },
      },
      {
        name: 'create_section',
        description: 'Create a room section (the grouping above rooms) via POST /api/sections. HC3 adds it at the END of the order; use move_section to place it. Names over 20 characters are refused here because HC3 silently cuts them to 20. Verified by read-back. Returns {sectionId, section}.',
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string', description: 'Section name, at most 20 characters.' } },
          required: ['name'],
        },
      },
      {
        name: 'modify_section',
        description: 'Rename a section via PUT /api/sections/{id}, verified by read-back. Only the name can be changed this way: HC3 accepts a sortOrder in the same PUT and ignores it, so order is changed with move_section. Names over 20 characters are refused (HC3 would cut them silently).',
        inputSchema: {
          type: 'object',
          properties: {
            sectionId: { type: 'number', description: 'Section id (get_sections).' },
            name: { type: 'string', description: 'New name, at most 20 characters.' },
          },
          required: ['sectionId', 'name'],
        },
      },
      {
        name: 'move_section',
        description: 'Reorder sections the way the HC3 web UI does (POST /api/sortOrder, action "slide"). Pass `beforeSectionId` to put the section immediately above that one (whichever direction it moves), or `toEnd: true` to make it last — one slide cannot do that, so the sections below it are slid above it one by one. Verified 20 Nov 2026 on throwaway sections. Refuses unknown ids and a section placed before itself: HC3 sends a section to the TOP when the target is not a section id, and stops answering for 15 s when the two are equal. Returns the new order.',
        inputSchema: {
          type: 'object',
          properties: {
            sectionId: { type: 'number', description: 'Section to move.' },
            beforeSectionId: { type: 'number', description: 'Put it immediately above this section. Use the current first section to make it first.' },
            toEnd: { type: 'boolean', description: 'Make it the last section instead.' },
          },
          required: ['sectionId'],
        },
      },
      {
        name: 'delete_section',
        description: 'Delete a section via DELETE /api/sections/{id}. **HC3 deletes every room in the section along with it** (devices survive, moved to the default room; the rooms\' names, icons and settings are lost) — verified 20 Nov 2026. So this refuses a section that still has rooms unless `reassign_to` names another section: the rooms are moved there first (each verified), then the section is deleted. Refuses to delete the last section. Verified by read-back.',
        inputSchema: {
          type: 'object',
          properties: {
            sectionId: { type: 'number', description: 'Section to delete.' },
            reassign_to: { type: 'number', description: 'Section to move this section\'s rooms into before deleting. Required if it has rooms.' },
          },
          required: ['sectionId'],
        },
      },
      {
        name: 'create_room',
        description: 'Create a new room via POST /api/rooms. HC3 refuses the create (400 "name, sectionID, category or icon not given") unless all four are present, so all four are required here (verified 20 Nov 2026). Returns the room with its HC3-assigned id. Post-create verify by refetch.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Room display name' },
            sectionID: { type: 'number', description: 'Parent section id (list them with get_sections). Required by HC3.' },
            icon: { type: 'string', description: 'Icon name, e.g. "unsigned" (HC3\'s plain default) or one an existing room uses (get_rooms). Required by HC3.' },
            category: { type: 'string', description: 'Room category, e.g. "other", "livingroom", "bedroom". Required by HC3.' },
            visible: { type: 'boolean', description: 'Visible in UI. Defaults true.' }
          },
          required: ['name', 'sectionID', 'category', 'icon']
        }
      },
      {
        name: 'modify_room',
        description: 'Update room fields (name, sectionID — ids from get_sections, icon, category, visible, defaultSensors, defaultThermostat, sortOrder) via PUT /api/rooms/{id}. Read-modify-write + post-write verify.',
        inputSchema: {
          type: 'object',
          properties: {
            roomId: { type: 'number', description: 'Room id to modify' },
            fields: { type: 'object', description: 'Partial update of the room record.' }
          },
          required: ['roomId', 'fields']
        }
      },
      {
        name: 'delete_room',
        description: 'Delete a room via DELETE /api/rooms/{id}. Safety: reads devices first and refuses if the room has devices unless reassign_to is supplied (a target roomId to batch-move the devices to before deletion). Cannot delete the default room (id of a room with isDefault=true).',
        inputSchema: {
          type: 'object',
          properties: {
            roomId: { type: 'number', description: 'Room id to delete' },
            reassign_to: { type: 'number', description: 'If the room has devices, batch-move them to this room before deletion. Without this, the tool refuses if the room has devices.' }
          },
          required: ['roomId']
        }
      },
      {
        name: 'assign_devices_to_room',
        description: 'Batch-move devices to a room via POST /api/rooms/{roomId}/groupAssignment. Useful after Z-Wave re-inclusion to quickly re-place the new ids. Body: {deviceIds: [...]}.',
        inputSchema: {
          type: 'object',
          properties: {
            roomId: { type: 'number', description: 'Target room id' },
            deviceIds: { type: 'array', items: { type: 'number' }, description: 'Device ids to move' }
          },
          required: ['roomId', 'deviceIds']
        }
      },
  ],

  handlers: {
    async get_rooms(hc3): Promise<any> {
      return await hc3.request('/api/rooms');
    },

    async get_room(hc3, args: { roomId: number }): Promise<any> {
      if (typeof args?.roomId !== 'number') throw new Error('get_room requires numeric roomId.');
      return await hc3.request(`/api/rooms/${args.roomId}`);
    },

    async get_sections(hc3, args: { sectionId?: number } = {}): Promise<any> {
      if (args?.sectionId !== undefined && typeof args.sectionId !== 'number') {
        throw new Error('get_sections: sectionId must be a number.');
      }
      const [sections, rooms] = await Promise.all([
        hc3.request('/api/sections'),
        hc3.request('/api/rooms'),
      ]);
      if (!Array.isArray(sections) || !Array.isArray(rooms)) {
        throw new Error('get_sections: HC3 did not return arrays for /api/sections and /api/rooms.');
      }
      const ids = new Set(sections.map((x: any) => x.id));
      const roomsOf = (id: number) => rooms
        .filter((r: any) => r.sectionID === id)
        .sort((a: any, b: any) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
        .map((r: any) => ({ id: r.id, name: r.name }));
      const out = [...sections]
        .sort((a: any, b: any) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
        .map((x: any) => ({ id: x.id, name: x.name, sortOrder: x.sortOrder, rooms: roomsOf(x.id) }));
      if (args?.sectionId !== undefined) {
        const one = out.find(x => x.id === args.sectionId);
        if (!one) {
          throw new Error(`get_sections: no section ${args.sectionId}. Sections: ${out.map(x => `${x.id} ${x.name}`).join(', ')}.`);
        }
        return one;
      }
      const unsectioned = rooms
        .filter((r: any) => !ids.has(r.sectionID))
        .map((r: any) => ({ id: r.id, name: r.name, sectionID: r.sectionID }));
      return { sections: out, unsectioned };
    },

    async create_section(hc3, args: { name: string }): Promise<any> {
      const name = checkSectionName('create_section', args?.name);
      const created: any = await hc3.request('/api/sections', 'POST', { name });
      const id = created?.id;
      if (typeof id !== 'number') {
        throw new Error(`create_section: HC3 returned no id. Raw: ${JSON.stringify(created).slice(0, 300)}`);
      }
      const after: any = await hc3.request(`/api/sections/${id}`);
      if (after?.name !== name) {
        throw new Error(`create_section: section ${id} was created but stored name ${JSON.stringify(after?.name)}, not ${JSON.stringify(name)}.`);
      }
      return { sectionId: id, section: after, hint: 'Added at the end of the order; move_section places it.' };
    },

    async modify_section(hc3, args: { sectionId: number; name: string }): Promise<any> {
      if (typeof args?.sectionId !== 'number') throw new Error('modify_section requires numeric sectionId.');
      const name = checkSectionName('modify_section', args?.name);
      const current: any = await hc3.request(`/api/sections/${args.sectionId}`);
      await hc3.request(`/api/sections/${args.sectionId}`, 'PUT', { name });
      const after: any = await hc3.request(`/api/sections/${args.sectionId}`);
      if (after?.name !== name) {
        throw new Error(`modify_section: section ${args.sectionId} still reads ${JSON.stringify(after?.name)} after renaming to ${JSON.stringify(name)}.`);
      }
      return { sectionId: args.sectionId, from: current?.name, to: after.name };
    },

    async move_section(hc3, args: { sectionId: number; beforeSectionId?: number; toEnd?: boolean }): Promise<any> {
      if (typeof args?.sectionId !== 'number') throw new Error('move_section requires numeric sectionId.');
      const hasBefore = args.beforeSectionId !== undefined;
      if (hasBefore === (args.toEnd === true)) {
        throw new Error('move_section needs exactly one of beforeSectionId or toEnd: true.');
      }
      if (hasBefore && typeof args.beforeSectionId !== 'number') throw new Error('move_section: beforeSectionId must be a number.');
      if (args.beforeSectionId === args.sectionId) {
        throw new Error('move_section: a section cannot go before itself (HC3 hangs for 15 s on this request, so it was not sent).');
      }
      const sorted = async () => [...(await hc3.request('/api/sections') as any[])]
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      const slide = (from: number, to: number) => hc3.request('/api/sortOrder', 'POST', {
        from, to, fromType: 'section', toType: 'section', action: 'slide',
      });
      const before = await sorted();
      const names = before.map(x => `${x.id} ${x.name}`).join(', ');
      for (const id of [args.sectionId, ...(hasBefore ? [args.beforeSectionId!] : [])]) {
        if (!before.some(x => x.id === id)) {
          throw new Error(`move_section: no section ${id}. Sections in order: ${names}. Nothing was sent (HC3 moves a section to the top when the target is not a section id).`);
        }
      }
      let slides = 0;
      if (hasBefore) {
        const i = before.findIndex(x => x.id === args.sectionId);
        if (before[i + 1]?.id !== args.beforeSectionId) { await slide(args.sectionId, args.beforeSectionId!); slides++; }
      } else {
        const i = before.findIndex(x => x.id === args.sectionId);
        for (const below of before.slice(i + 1)) { await slide(below.id, args.sectionId); slides++; }
      }
      const after = await sorted();
      const at = after.findIndex(x => x.id === args.sectionId);
      const ok = hasBefore ? after[at + 1]?.id === args.beforeSectionId : at === after.length - 1;
      if (!ok) {
        throw new Error(
          `move_section: HC3 accepted ${slides} slide(s) but section ${args.sectionId} is not where asked ` +
          `(${hasBefore ? `before ${args.beforeSectionId}` : 'last'}). Order now: ${after.map(x => x.name).join(', ')}.`
        );
      }
      return {
        moved: args.sectionId,
        slides,
        order: after.map((x, i) => ({ position: i + 1, id: x.id, name: x.name })),
      };
    },

    async delete_section(hc3, args: { sectionId: number; reassign_to?: number }): Promise<any> {
      if (typeof args?.sectionId !== 'number') throw new Error('delete_section requires numeric sectionId.');
      const sections: any[] = await hc3.request('/api/sections');
      const section = sections.find(x => x.id === args.sectionId);
      if (!section) {
        throw new Error(`delete_section: no section ${args.sectionId}. Sections: ${sections.map(x => `${x.id} ${x.name}`).join(', ')}.`);
      }
      if (sections.length <= 1) {
        throw new Error(`delete_section refuses section ${args.sectionId} (${section.name}): it is the only section, and every room needs one.`);
      }
      const allRooms: any[] = await hc3.request('/api/rooms');
      const inside = allRooms.filter(r => r.sectionID === args.sectionId);
      if (inside.length > 0) {
        if (typeof args.reassign_to !== 'number') {
          throw new Error(
            `delete_section refuses section ${args.sectionId} (${section.name}): it holds ${inside.length} room(s) ` +
            `(${inside.map(r => r.name).join(', ')}), and HC3 deletes a section's rooms along with it. ` +
            `Pass reassign_to=<sectionId> to move them first. Nothing was changed.`
          );
        }
        if (args.reassign_to === args.sectionId || !sections.some(x => x.id === args.reassign_to)) {
          throw new Error(`delete_section: reassign_to ${args.reassign_to} is not another existing section. Nothing was changed.`);
        }
        for (const r of inside) {
          const current: any = await hc3.request(`/api/rooms/${r.id}`);
          await hc3.request(`/api/rooms/${r.id}`, 'PUT', { ...current, sectionID: args.reassign_to });
          const after: any = await hc3.request(`/api/rooms/${r.id}`);
          if (after?.sectionID !== args.reassign_to) {
            throw new Error(
              `delete_section: room ${r.id} (${r.name}) did not move to section ${args.reassign_to} (reads ${after?.sectionID}). ` +
              `Stopped before deleting; rooms already moved stay moved.`
            );
          }
        }
        const left = (await hc3.request('/api/rooms') as any[]).filter(r => r.sectionID === args.sectionId);
        if (left.length) {
          throw new Error(`delete_section: ${left.length} room(s) still in section ${args.sectionId} after moving (${left.map(r => r.name).join(', ')}). Not deleted.`);
        }
      }
      await hc3.request(`/api/sections/${args.sectionId}`, 'DELETE');
      let stillExists = false;
      try { await hc3.request(`/api/sections/${args.sectionId}`); stillExists = true; }
      catch (e: any) { if (!isNotFound(e)) throw e; }
      if (stillExists) throw new Error(`delete_section: post-delete verify failed — section ${args.sectionId} still exists.`);
      return {
        deleted: args.sectionId,
        name: section.name,
        roomsMoved: inside.map(r => ({ id: r.id, name: r.name })),
        movedTo: inside.length ? args.reassign_to : null,
      };
    },

    async create_room(hc3, args: {
      name: string;
      sectionID?: number;
      icon?: string;
      category?: string;
      visible?: boolean;
    }): Promise<any> {
      if (!args?.name) throw new Error('create_room requires name.');
      const missing = (['sectionID', 'category', 'icon'] as const).filter(k => args[k] === undefined || args[k] === '');
      if (missing.length) {
        throw new Error(
          `create_room: missing ${missing.join(', ')}. HC3 refuses a room without name, sectionID, category and icon ` +
          `(400 "Missing parameters"). Section ids come from get_sections; category "other" and icon "unsigned" are HC3's plain defaults. Nothing was created.`
        );
      }
      if (args.name.length > 20) {
        throw new Error(
          `create_room: name ${JSON.stringify(args.name)} is ${args.name.length} chars. ` +
          `HC3 silently truncates room names at 20 chars; use a shorter name.`
        );
      }
      const body: Record<string, any> = { name: args.name };
      if (args.sectionID !== undefined) body.sectionID = args.sectionID;
      if (args.icon !== undefined) body.icon = args.icon;
      if (args.category !== undefined) body.category = args.category;
      if (args.visible !== undefined) body.visible = args.visible;
      const created: any = await hc3.request('/api/rooms', 'POST', body);
      const newId = created?.id;
      if (typeof newId !== 'number') {
        throw new Error(`create_room: HC3 returned no id. Raw: ${JSON.stringify(created).slice(0, 300)}`);
      }
      const after: any = await hc3.request(`/api/rooms/${newId}`);
      if (after?.name !== args.name) {
        throw new Error(`create_room: post-create name mismatch. Submitted ${JSON.stringify(args.name)}, stored ${JSON.stringify(after?.name)}.`);
      }
      return { roomId: newId, room: after };
    },

    async modify_room(hc3, args: {
      roomId: number;
      fields: Record<string, any>;
    }): Promise<any> {
      if (typeof args?.roomId !== 'number') throw new Error('modify_room requires numeric roomId.');
      if (!args?.fields || typeof args.fields !== 'object' || Array.isArray(args.fields) || Object.keys(args.fields).length === 0) {
        throw new Error('modify_room requires a non-empty fields object.');
      }
      const current: any = await hc3.request(`/api/rooms/${args.roomId}`);
      const merged = deepMerge(current, args.fields);
      await hc3.request(`/api/rooms/${args.roomId}`, 'PUT', merged);
      const after: any = await hc3.request(`/api/rooms/${args.roomId}`);
      verifyWrite(args.fields, undefined, after, `room ${args.roomId}`);
      return { roomId: args.roomId, changedFields: Object.keys(args.fields), room: after };
    },

    async delete_room(hc3, args: { roomId: number; reassign_to?: number }): Promise<any> {
      if (typeof args?.roomId !== 'number') throw new Error('delete_room requires numeric roomId.');
      const room: any = await hc3.request(`/api/rooms/${args.roomId}`);
      if (room?.isDefault) {
        throw new Error(`delete_room refuses room ${args.roomId} (${room.name}): it is the default room and cannot be deleted.`);
      }
      const devices: any[] = await hc3.request(`/api/devices?roomID=${args.roomId}`);
      if (devices.length > 0) {
        if (typeof args.reassign_to !== 'number') {
          throw new Error(
            `delete_room refuses room ${args.roomId} (${room.name}): has ${devices.length} devices. ` +
            `Pass reassign_to=<targetRoomId> to batch-move them first, or move them manually.`
          );
        }
        await hc3.request(`/api/rooms/${args.reassign_to}/groupAssignment`, 'POST', {
          deviceIds: devices.map(d => d.id)
        });
      }
      await hc3.request(`/api/rooms/${args.roomId}`, 'DELETE');
      let stillExists = false;
      try {
        await hc3.request(`/api/rooms/${args.roomId}`);
        stillExists = true;
      } catch (e: any) {
        if (!isNotFound(e)) throw e;
      }
      if (stillExists) {
        throw new Error(
          `delete_room: post-delete verify failed — room ${args.roomId} still exists.`
        );
      }
      return {
        deleted: args.roomId,
        name: room.name,
        devicesReassigned: devices.length,
        reassignedTo: devices.length > 0 ? args.reassign_to : null
      };
    },

    async assign_devices_to_room(hc3, args: {
      roomId: number;
      deviceIds: number[];
    }): Promise<any> {
      if (typeof args?.roomId !== 'number') throw new Error('assign_devices_to_room requires numeric roomId.');
      if (!Array.isArray(args?.deviceIds) || args.deviceIds.length === 0) {
        throw new Error('assign_devices_to_room requires a non-empty deviceIds array.');
      }
      await hc3.request(`/api/rooms/${args.roomId}/groupAssignment`, 'POST', {
        deviceIds: args.deviceIds
      });
      const mismatches: Array<{ deviceId: number; reportedRoom: number }> = [];
      await Promise.all(args.deviceIds.map(async id => {
        try {
          const d: any = await hc3.request(`/api/devices/${id}`);
          if (d?.roomID !== args.roomId) mismatches.push({ deviceId: id, reportedRoom: d?.roomID });
        } catch {
          mismatches.push({ deviceId: id, reportedRoom: -1 });
        }
      }));
      if (mismatches.length > 0) {
        throw new Error(
          `assign_devices_to_room: post-assign verify failed for ${mismatches.length}/${args.deviceIds.length} devices. ` +
          `Mismatches: ${JSON.stringify(mismatches.slice(0, 10))}`
        );
      }
      return { roomId: args.roomId, assigned: args.deviceIds.length };
    },
  },
};
