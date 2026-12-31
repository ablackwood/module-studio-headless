import { expect, it } from 'vitest';
import { compactReply } from '../scripts/agent-replies';
it('keeps validation issues, images and revision while trimming GLB lists', () => {
  const data = {
    ok: true,
    revision: 3,
    result: { valid: false, numErrors: 1, issues: ['bad'], meshes: [1, 2] },
  };
  const reply = {
    content: [
      { type: 'text' as const, text: JSON.stringify(data) },
      { type: 'image' as const, mimeType: 'image/png', data: 'abc' },
    ],
  };
  const result = compactReply('validate_glb_file', reply);
  if (result.content[0].type !== 'text') throw Error();
  expect(JSON.parse(String(result.content[0].text))).toEqual({
    ok: true,
    revision: 3,
    result: { valid: false, numErrors: 1, issues: ['bad'] },
  });
  expect(result.content[1]).toEqual(reply.content[1]);
  expect(compactReply('other', reply)).toBe(reply);
  expect(compactReply('validate_glb_file', { ...reply, isError: true }).content).toBe(reply.content);
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createStudioMcpServer } from '../scripts/studio-mcp';

async function agent() {
  const server = createStudioMcpServer(undefined, undefined, 'agent');
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const invoke = async (name: string, input: Record<string, unknown>) => {
    const reply = await client.callTool({ name, arguments: input });
    const content = reply.content as { text: string }[];
    return JSON.parse(content[0].text);
  };
  const call = (tool: string, args: Record<string, unknown> = {}, options: Record<string, unknown> = {}) =>
    invoke('studio_call', { tool, args, ...options });
  return { client, invoke, call };
}

it('exposes a small catalog with exact schema lookup and validates before invoking', async () => {
  const { client, invoke, call } = await agent();
  try {
    expect((await client.listTools()).tools.length).toBeLessThan(9);
    const result = await invoke('studio_discover', { query: 'mechanism' });
    expect(result.tools).toContain('describe_mechanism');
    expect((await invoke('studio_discover', { tool: 'new_project' })).schema.properties.name).toBeTruthy();
    expect((await call('new_project', { bad: true })).code).toBe('INVALID_ARGUMENTS');
    expect((await call('constructor')).code).toBe('UNKNOWN_TOOL');
    expect((await call('studio_session_status')).revision).toBe(0);
    expect((await call('new_project', { name: 'A', expectedRevision: 0 })).revision).toBe(1);
  } finally {
    await client.close();
  }
});

it('binds real objects atomically, resolves ID slots and clears aliases on replacement', async () => {
  const { client, invoke, call } = await agent();
  try {
    const { revision } = await call('new_project', { template: 'example', expectedRevision: 0 });
    const {
      result: [{ id }],
    } = await call('list_objects');
    const bind = (set: Record<string, string>) => invoke('studio_alias', { expectedRevision: revision, set });
    expect((await bind({ arm: id, bogus: 'missing' })).ok).toBe(false);
    expect((await invoke('studio_alias', {})).result).toEqual({});
    expect((await bind({ arm: id })).ok).toBe(true);
    const ref = { id: { $alias: 'arm' } };
    expect((await call('get_object', ref)).result.id).toBe(id);
    await call('new_project', { expectedRevision: revision });
    expect((await call('get_object', ref)).code).toBe('UNKNOWN_ALIAS');
  } finally {
    await client.close();
  }
});

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('resumes geometry and aliases on another server without clobbering files or stale edits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'checkpoint-'));
  const a = await agent(),
    b = await agent();
  try {
    const filePath = join(dir, 'model.studio-session');
    const { revision } = await a.call('new_project', { expectedRevision: 0, template: 'example' });
    const {
      result: [{ id }],
    } = await a.call('list_objects');
    await a.invoke('studio_alias', { set: { part: id }, expectedRevision: revision });
    const save = () => a.invoke('studio_session', { action: 'save', filePath, expectedRevision: revision });
    expect((await save()).ok).toBe(true);
    expect((await save()).ok).toBe(false);
    const resume = (expectedRevision: number) =>
      b.invoke('studio_session', { action: 'resume', filePath, expectedRevision });
    expect((await resume(0)).ok).toBe(true);
    expect((await resume(0)).code).toBe('REVISION_CONFLICT');
    await writeFile(filePath, 'invalid');
    expect((await resume(1)).code).toBe('SESSION_FAILED');
    expect((await b.call('get_object', { id: { $alias: 'part' } })).result.id).toBe(id);
    expect((await b.call('studio_session_status')).result.currentFilePath).toBeNull();
  } finally {
    await a.client.close();
    await b.client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('commits atomic scripts only on success and stops non-atomic sequences at a bad reference', async () => {
  const { client, invoke, call } = await agent();
  try {
    const first = { operation: 'addContainer', args: { kind: 'module' } };
    const atomic = (parentId: unknown) =>
      invoke('studio_batch', {
        mode: 'atomic',
        expectedRevision: 0,
        steps: [first, { operation: 'addPreset', args: { parentId, preset: 'box' } }],
      });
    expect((await atomic('missing')).ok).toBe(false);
    expect((await call('studio_session_status')).revision).toBe(0);
    expect((await atomic({ $result: 0 })).revision).toBe(1);
    const seq = await invoke('studio_batch', {
      mode: 'sequence',
      steps: [
        { tool: 'list_objects' },
        { tool: 'get_object', args: { id: { $from: '0.result.0.id' } } },
        { tool: 'get_object', args: { id: { $from: '0.constructor' } } },
        { tool: 'new_project' },
      ],
    });
    expect(seq.failedStep).toBe(2);
    expect(seq.results[1].result.id).toBe(seq.results[0].result[0].id);
    expect((await call('studio_session_status')).revision).toBe(1);
  } finally {
    await client.close();
  }
});

it('isolates change pages by revision, returns no unchanged items and invalidates on replacement', async () => {
  const { client, invoke, call } = await agent();
  try {
    expect((await invoke('studio_changes', { sinceRevision: 0 })).result.total).toBe(0);
    const { revision } = await call('run_operation', {
      operation: 'addContainer',
      args: { kind: 'module' },
      expectedRevision: 0,
    });
    expect(revision).toBe(1);
    const first = await invoke('studio_changes', { sinceRevision: 0, limit: 1 });
    expect(first.result.changes[0]).toMatchObject({ table: 'objectsById', change: 'added' });
    expect(first.result.nextOffset).toBe(1);
    const page = await invoke('studio_changes', { sinceRevision: 0, atRevision: revision, offset: 1 });
    expect(page.result.changes[0].id).toBe('rootObjectIds');
    expect((await invoke('studio_changes', { sinceRevision: 1 })).result.changes).toEqual([]);
    await call('new_project', { expectedRevision: 1 });
    expect((await invoke('studio_changes', { sinceRevision: 0, atRevision: 1, offset: 1 })).code).toBe(
      'REVISION_CONFLICT',
    );
    expect((await invoke('studio_changes', { sinceRevision: 1 })).code).toBe('HISTORY_EXPIRED');
  } finally {
    await client.close();
  }
});

it('reports concise field paths and keeps full errors available', async () => {
  const { client, call } = await agent();
  try {
    const err = await call('new_project', { name: 42 });
    expect(err).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
      details: { path: 'name' },
      hint: expect.stringContaining('studio_discover'),
    });
    const full = await call('new_project', { name: 42 }, { full: true });
    expect(full.issues[0].path).toEqual(['name']);
    const stale = await call('run_operation', {
      operation: 'addContainer',
      args: { kind: 'module' },
      expectedRevision: 9,
    });
    expect(stale.ok).toBe(false);
    expect(stale.hint).toBeTruthy();
    expect((await call('studio_session_status')).revision).toBe(0);
  } finally {
    await client.close();
  }
});

import { receipt } from '../scripts/agent-receipt';
it('preserves warnings, diagnostics, unknown results and invalid reports', () => {
  for (const result of [
    { report: { warnings: ['thin wall'] } },
    { khronos: { numErrors: 1 } },
    { diagnostics: ['clipped'] },
    { valid: false },
    { issues: [{ severity: 1 }] },
  ]) {
    const row = { ok: true, result };
    expect(receipt('export_glb_file', row)).toBe(row);
  }
  const other = { ok: true, result: { id: 'a' } };
  expect(receipt('future_tool', other)).toBe(other);
});
it('keeps intermediate fields addressable after projection without mutating the row', () => {
  const row = { ok: true, revision: 3, result: { objectId: 'abc', exportRootId: 'parent', committed: true } };
  const reduced = receipt('create_plate', row);
  expect(reduced).not.toHaveProperty('result.exportRootId');
  expect(row.result.exportRootId).toBe('parent');
});
it('supports full steps, tuple arguments and precise failure positions in receipt mode', async () => {
  const { client, invoke, call } = await agent();
  try {
    const result = await invoke('studio_batch', {
      mode: 'receipt',
      steps: [
        ['validate_scene', {}],
        { tool: 'validate_scene', full: true },
        ['new_project', { expectedRevision: { $from: '0.revision' } }],
        ['get_object', { id: { $from: '2.constructor' } }],
        ['new_project', { expectedRevision: 0 }],
      ],
    });
    expect(result.failedStep).toBe(3);
    expect(result.failure.code).toBe('STEP_FAILED');
    expect(result.results[0]).toEqual({ result: [] });
    expect(result.results[1].ok).toBe(true);
    expect(result.revision).toBe((await call('studio_session_status')).revision);
  } finally {
    await client.close();
  }
});
it('requires explicit receipt mode before accepting tuple steps', async () => {
  const { client, invoke } = await agent();
  try {
    for (const mode of ['atomic', 'sequence']) {
      const result = await invoke('studio_batch', { mode, steps: [['validate_scene', {}]] });
      expect(result.code).toBe('INVALID_BATCH');
    }
  } finally {
    await client.close();
  }
});
