import { intent } from './intent/schema';
import { input as compileInput, plan } from './intent/plan';
import { lstat } from 'node:fs/promises';
import { receipt } from './agent-receipt';
import { changes } from './agent-changes';
import { shortName, sessionInput, checkpoint, reopen } from './agent-session';
import type { StudioRuntime } from './mcp-runtime';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { compactReply, guidance } from './agent-replies';

type Operation = {
  description: string;
  readOnly: boolean;
  schema: z.ZodObject;
  call: (args: Record<string, unknown>, signal: AbortSignal) => Promise<CallToolResult>;
};
const args = z.record(z.string(), z.unknown());
const callShape = { tool: z.string().min(1), args: args.optional(), full: z.boolean().optional() };
const batchInput = z.strictObject({
  mode: z.enum(['atomic', 'sequence', 'receipt']),
  expectedRevision: z.number().int().nonnegative().optional(),
  steps: z
    .array(
      z.union([
        z.tuple([callShape.tool, args]),
        z.strictObject(callShape),
        z.strictObject({ operation: z.string(), args }),
      ]),
    )
    .min(1)
    .max(64),
});
function substitute(value: unknown, results: unknown[]): unknown {
  if (Array.isArray(value)) return value.map((v) => substitute(v, results));
  if (!value || typeof value !== 'object') return value;
  if ('$from' in value) {
    if (typeof value.$from !== 'string' || Object.keys(value).length !== 1) throw Error('Invalid reference');
    let item: unknown = results;
    const path = value.$from.split('.');
    if (!/^\d+$/.test(path[0])) throw Error('Expected a step number');
    for (const k of path) {
      if (
        !item ||
        typeof item !== 'object' ||
        !Object.hasOwn(item, k) ||
        ['__proto__', 'constructor', 'prototype'].includes(k)
      )
        throw Error('Missing result ' + value.$from);
      item = (item as Record<string, unknown>)[k];
    }
    return item;
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, results)]));
}

function json(data: unknown, isError = false): CallToolResult {
  return { isError, content: [{ type: 'text', text: JSON.stringify(data) }] };
}
function fail(code: string, error: string) {
  return json({ ok: false, code, error: error.slice(0, 420), hint: guidance(code) }, true);
}

export class AgentGateway {
  readonly operations = new Map<string, Operation>();

  constructor(private readonly runtime: StudioRuntime) {
    this.current();
  }
  private history = new Map<number, ReturnType<StudioRuntime['agentSnapshot']>['project']>();
  private generation = -1;
  private aliases = new Map<string, string>();

  private current() {
    const snap = this.runtime.agentSnapshot();
    if (snap.generation !== this.generation) {
      this.aliases.clear();
      this.history.clear();
      this.generation = snap.generation;
    }
    this.history.set(snap.revision, snap.project);
    if (this.history.size > 8) this.history.delete(this.history.keys().next().value!);
    for (const [key, id] of this.aliases) {
      if (!Object.hasOwn(snap.project.objectsById, id)) this.aliases.delete(key);
    }
    return snap;
  }

  private resolve(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((v) => this.resolve(v));
    if (value === null || typeof value !== 'object') return value;
    if ('$alias' in value) {
      const id = typeof value.$alias === 'string' && this.aliases.get(value.$alias);
      if (!id || Object.keys(value).length !== 1) throw Error('Expected a bound {$alias: name} reference.');
      return id;
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.resolve(v)]));
  }

  private async run(input: z.infer<z.ZodObject<typeof callShape>>, signal: AbortSignal) {
    const op = this.operations.get(input.tool);
    if (!op) return fail('UNKNOWN_TOOL', input.tool);
    signal.throwIfAborted();
    this.current();
    let resolved;
    try {
      resolved = this.resolve(input.args ?? {});
    } catch {
      return fail('UNKNOWN_ALIAS', 'Use studio_alias to list or bind object aliases.');
    }
    const parsed = await op.schema.safeParseAsync(resolved);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (input.full)
        return json({ ok: false, code: 'INVALID_ARGUMENTS', issues: parsed.error.issues }, true);
      return json(
        {
          ok: false,
          code: 'INVALID_ARGUMENTS',
          error: issue.message.slice(0, 300),
          details: { path: issue.path.join('.') || 'args', issueCount: parsed.error.issues.length },
          hint: guidance('INVALID_ARGUMENTS'),
        },
        true,
      );
    }
    let reply;
    try {
      signal.throwIfAborted();
      reply = await op.call(parsed.data, signal);
    } catch (e) {
      return fail(signal.aborted ? 'CANCELLED' : 'ENGINE_ERROR', e instanceof Error ? e.message : String(e));
    }
    this.current();
    return input.full ? reply : compactReply(input.tool, reply);
  }

  register(server: McpServer) {
    server.registerTool(
      'studio_compile',
      {
        description:
          'Build and verify plate, revise, pallet, hydraulic-lift, machine or wheel-loader intent. New absolute output stem. Saves editable project and STL or GLB. Earlier steps persist on failure. Use a fresh session. Discover studio_compile with query set to a type for its schema.',
        inputSchema: compileInput,
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
      async (request, { signal }) => {
        if (this.current().revision !== request.expectedRevision)
          return fail('STALE_REVISION', 'Read studio_session_status');
        let job;
        try {
          job = plan(request);
          for (const path of job.paths) {
            const found = await lstat(path).catch((e: NodeJS.ErrnoException) => {
              if (e.code !== 'ENOENT') throw e;
            });
            if (found) throw Error('Output exists: ' + path);
          }
        } catch (e) {
          return fail('INVALID_ARGUMENTS', e instanceof Error ? e.message : String(e));
        }
        const results: unknown[] = [],
          media: CallToolResult['content'] = [];
        const finish = (output: unknown, error = false) => {
          const response = json(output, error);
          response.content.push(...media);
          return response;
        };
        for (const { tool, args } of job.steps) {
          try {
            const reply = await this.run(
              { tool, args: substitute(args, results) as Record<string, unknown> },
              signal,
            );
            const [first, ...extra] = reply.content;
            media.push(...extra);
            if (first?.type !== 'text') throw Error('Expected tool result');
            const row = JSON.parse(first.text);
            if (reply.isError || !row.ok)
              return finish(
                { ok: false, failedStep: results.length, tool, revision: this.current().revision, ...row },
                true,
              );
            if (
              (tool === 'list_objects' && row.result.length !== 1) ||
              (tool === 'validate_scene' && row.result.length) ||
              (tool === 'validate_glb_file' && !row.result.valid) ||
              (tool === 'validate_mechanism_envelope' && !row.result.valid) ||
              (tool === 'preview_mechanism_pose' && !row.result.ok)
            ) {
              return finish(
                {
                  ok: false,
                  code: 'DESIGN_CHECK_FAILED',
                  tool,
                  failedStep: results.length,
                  revision: this.current().revision,
                  result: row.result,
                },
                true,
              );
            }
            results.push(row);
          } catch (e) {
            return finish(
              {
                ok: false,
                code: signal.aborted ? 'CANCELLED' : 'STEP_FAILED',
                tool,
                failedStep: results.length,
                error: String(e).slice(0, 420),
              },
              true,
            );
          }
        }
        return finish({
          ok: true,
          revision: this.current().revision,
          corrections: job.corrections,
          results: results.map((row, i) => receipt(job.steps[i].tool, row)),
        });
      },
    );
    server.registerTool(
      'studio_changes',
      {
        description:
          'Net changes since an observed revision of this project (last 8). Use returned revision as atRevision for later pages. Refresh scene_summary on HISTORY_EXPIRED.',
        annotations: { readOnlyHint: true },
        inputSchema: z.strictObject({
          sinceRevision: z.number().int().nonnegative(),
          atRevision: z.number().int().nonnegative().optional(),
          offset: z.number().int().nonnegative().default(0),
          limit: z.number().int().min(1).max(128).default(32),
        }),
      },
      async ({ sinceRevision, atRevision, offset, limit }) => {
        const { revision, project } = this.current();
        if ((offset > 0 || atRevision !== undefined) && atRevision !== revision)
          return fail('REVISION_CONFLICT', 'Restart paging from offset zero.');
        const old = this.history.get(sinceRevision);
        if (!old) return fail('HISTORY_EXPIRED', 'Read scene_summary for a fresh revision.');
        const all = changes(old, project);
        return json({
          ok: true,
          revision,
          result: {
            total: all.length,
            changes: all.slice(offset, offset + limit),
            nextOffset: offset + limit < all.length ? offset + limit : null,
          },
        });
      },
    );
    server.registerTool(
      'studio_batch',
      {
        description:
          'atomic: expectedRevision plus synchronous batchable {operation,args} steps with {$result:0}, one undo. sequence: {tool,args,full?} steps with {"$from":"0.result.id"}. Stops at first failure, earlier effects including files remain. Keep expectedRevision on individual writes. receipt: sequence with short results. Accepts [tool,args] pairs. Use full:true on object steps for all fields.',
        annotations: { readOnlyHint: false, destructiveHint: true },
        inputSchema: batchInput,
      },
      async ({ mode, steps, expectedRevision }, { signal }) => {
        if (mode === 'atomic') {
          if (expectedRevision === undefined || steps.some((s) => !('operation' in s)))
            return fail('INVALID_BATCH', 'Supply expectedRevision and operation steps.');
          return this.run({ tool: 'run_script', args: { steps, expectedRevision } }, signal);
        }
        const calls = steps.map((s) =>
          Array.isArray(s) && mode === 'receipt' ? { tool: s[0], args: s[1], full: false } : s,
        );
        if (expectedRevision !== undefined || calls.some((s) => !('tool' in s)))
          return fail('INVALID_BATCH', 'Use tool steps and per-step revisions.');
        const results: unknown[] = [];
        const media: CallToolResult['content'] = [];
        const report = () =>
          mode === 'receipt'
            ? {
                revision: this.current().revision,
                results: results.map((row, i) => {
                  const step = calls[i];
                  return 'tool' in step && !step.full ? receipt(step.tool, row) : row;
                }),
              }
            : { results };
        for (const step of calls) {
          if (!('tool' in step)) return fail('INVALID_BATCH', 'Use tool steps.');
          let reply;
          try {
            const resolved = substitute(step.args ?? {}, results) as Record<string, unknown>;
            reply = await this.run({ ...step, args: resolved }, signal);
          } catch (e) {
            reply = fail(
              signal.aborted ? 'CANCELLED' : 'STEP_FAILED',
              e instanceof Error ? e.message : String(e),
            );
          }
          const [first, ...rest] = reply.content;
          media.push(...rest);
          let record;
          try {
            record = first?.type === 'text' ? JSON.parse(first.text) : null;
          } catch {
            record = null;
          }
          if (!record || reply.isError || record.ok === false) {
            const response = json(
              {
                ok: false,
                code: record?.code ?? 'STEP_FAILED',
                failedStep: results.length,
                ...report(),
                failure: record,
              },
              true,
            );
            response.content.push(...media);
            return response;
          }
          results.push(record);
        }
        const response = json({ ok: true, ...report() });
        response.content.push(...media);
        return response;
      },
    );

    server.registerTool(
      'studio_session',
      {
        description:
          'Save project and aliases to a new absolute .studio-session file, or resume into this process. Requires current expectedRevision. Resume replaces the active project and resets its save path.',
        inputSchema: sessionInput,
        annotations: { destructiveHint: true, readOnlyHint: false },
      },
      async ({ action, filePath, expectedRevision }, { signal }) => {
        const { project, revision } = this.current();
        if (expectedRevision !== revision)
          return fail('REVISION_CONFLICT', 'Read studio_session_status before replacing or saving.');
        try {
          if (action === 'save') {
            const bytes = await checkpoint(filePath, project, this.aliases, signal);
            return json({ ok: true, revision, result: { filePath, bytes } });
          }
          const now = await reopen(filePath, signal);
          signal.throwIfAborted();
          if (this.current().revision !== revision)
            return fail('REVISION_CONFLICT', 'Active project changed while loading.');
          const next = this.runtime.restoreSession(now.project, revision);
          this.current();
          this.aliases = now.aliases;
          return json({
            ok: true,
            revision: next,
            result: { projectId: now.project.id, aliases: [...this.aliases.keys()] },
          });
        } catch (e) {
          return fail(
            signal.aborted ? 'CANCELLED' : 'SESSION_FAILED',
            e instanceof Error ? e.message : String(e),
          );
        }
      },
    );
    server.registerTool(
      'studio_alias',
      {
        description:
          'List current object aliases or bind names to object IDs at expectedRevision. Use null to unbind. Pass {"$alias":"arm"} in any argument instead of its ID.',
        inputSchema: z.strictObject({
          set: z.record(shortName, z.string().min(1).nullable()).optional(),
          expectedRevision: z.number().int().nonnegative().optional(),
        }),
      },
      async ({ set, expectedRevision }) => {
        const { project, revision } = this.current();
        if (set) {
          if (expectedRevision !== revision)
            return fail('REVISION_CONFLICT', 'Read studio_session_status before binding.');
          const draft = new Map(this.aliases);
          for (const [key, id] of Object.entries(set)) {
            if (id === null) draft.delete(key);
            else if (!Object.hasOwn(project.objectsById, id)) return fail('UNKNOWN_OBJECT', id);
            else draft.set(key, id);
          }
          if (draft.size > 256) return fail('ALIAS_LIMIT', 'Limit 256 aliases per project.');
          this.aliases = draft;
        }
        return json({ ok: true, revision, result: Object.fromEntries(this.aliases) });
      },
    );
    server.registerTool(
      'studio_discover',
      {
        description: 'Search operation names or request one exact tool for its input schema and description.',
        annotations: { readOnlyHint: true },
        inputSchema: z.strictObject({ query: z.string().optional(), tool: z.string().optional() }),
      },
      async ({ query, tool }) => {
        if (tool !== undefined) {
          if (tool === 'studio_compile') {
            const selected = query ? intent.options.find((o) => o.shape.type.value === query) : intent;
            if (!selected) return fail('INVALID_ARGUMENTS', 'Unknown design type');
            return json({
              ok: true,
              tool,
              readOnly: false,
              schema: z.toJSONSchema(compileInput.extend({ intent: selected }), {
                io: 'input',
                unrepresentable: 'any',
              }),
            });
          }
          const op = this.operations.get(tool);
          if (!op) return fail('UNKNOWN_TOOL', tool);
          return json({
            ok: true,
            tool,
            description: op.description,
            readOnly: op.readOnly,
            schema: z.toJSONSchema(op.schema, { io: 'input', unrepresentable: 'any' }),
          });
        }
        return json({
          ok: true,
          tools: [...this.operations]
            .filter(([name, op]) =>
              (name + ' ' + op.description).toLowerCase().includes(query?.toLowerCase() ?? ''),
            )
            .map(([name]) => name),
        });
      },
    );
    server.registerTool(
      'studio_call',
      {
        description:
          'Invoke a discovered tool with validated args. Replies are compact. Use full:true for all fields. Read studio_session_status before editing and supply expectedRevision.',
        annotations: { readOnlyHint: false, destructiveHint: true },
        inputSchema: z.strictObject(callShape),
      },
      (input, extra) => this.run(input, extra.signal),
    );
  }
}
