import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getEncoding } from 'js-tiktoken';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const loader = process.argv[4] === 'loader';
const cases = loader ? ['loader'] : ['plate-create', 'plate-edit', 'pallet', 'hydraulic-lift', 'excavator'];
const out = resolve(process.argv[2] ?? 'output/benchmark-' + Date.now());
const workflows = resolve(process.argv[3] ?? join(here, 'workflows'));
const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
const save = (name, obj) => writeFile(join(out, name + '.json'), JSON.stringify(obj, null, 2) + '\n');
await mkdir(dirname(out), { recursive: true });
await mkdir(out);
const enc = getEncoding('o200k_base');
const count = (x) => enc.encode(JSON.stringify(x), [], []).length;
const profile = process.env.STUDIO_BENCH_PROFILE || 'classic';
assert(['classic', 'compact', 'agent', 'batch', 'receipt', 'intent'].includes(profile));
const receipts = profile === 'receipt';
const compiled = profile === 'intent';
const agent = compiled || receipts || profile === 'agent' || profile === 'batch';
const report = {
  version: 1,
  engine: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  node: process.version,
  tokenizer: 'o200k_base',
  profile: process.env.STUDIO_BENCH_PROFILE || 'classic',
  cases: [],
};
for (const name of cases) {
  const steps = await json(join(workflows, name + '.json')).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    if (workflows === join(here, 'rigging'))
      return json(
        join(
          here,
          name === 'pallet' ? 'assembly' : name === 'plate-create' ? 'cad' : 'workflows',
          name + '.json',
        ),
      );
    if (workflows === join(here, 'assembly'))
      return json(
        join(
          here,
          name === 'plate-create'
            ? 'cad'
            : name === 'excavator' || name === 'loader'
              ? 'library'
              : name === 'pallet'
                ? 'procedural'
                : 'workflows',
          name + '.json',
        ),
      );
    if (loader && workflows === join(here, 'cad')) return json(join(here, 'procedural', 'loader.json'));
    if (workflows === join(here, 'library'))
      return json(
        join(
          here,
          name === 'plate-create' ? 'cad' : name === 'pallet' ? 'procedural' : 'workflows',
          name + '.json',
        ),
      );
    if (workflows === join(here, 'cad') && ['pallet', 'excavator'].includes(name))
      return json(join(here, 'procedural', name + '.json'));
    if (![join(here, 'cad'), join(here, 'procedural')].includes(workflows)) throw error;
    return json(join(here, 'workflows', name + '.json'));
  });
  const client = new Client({ name: 'studio-bench', version: '1' });
  const results = [],
    trace = [];

  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('bin/mcp.mjs'), ...(profile === 'classic' ? [] : [agent ? '--agent' : '--compact'])],
      }),
    );
    const recorded = [];
    const norm = (x) => JSON.stringify(x, (_, v) => (typeof v === 'string' ? v.replaceAll(out, '<run>') : v));
    const record = (kind, input, output) =>
      recorded.push({
        kind,
        input: enc.encode(norm(input), [], []).length,
        output: enc.encode(norm(output), [], []).length,
      });

    const measuredCall = async (msg, ...rest) => {
      const reply = await client.callTool(msg, ...rest);
      const data = JSON.parse(reply.content[0].text);
      record('operation', { tool: msg.name, args: msg.arguments }, data);
      return reply;
    };
    {
      const { tools } = await client.listTools();
      record('catalog', { method: 'tools/list' }, tools);
      report.catalog = { tools: tools.length, tokens: count(tools) };
    }
    const ready = performance.now();
    let calls = 0;
    if (compiled) {
      const { plan } = await import('../scripts/intent/plan.ts');
      const request = structuredClone(steps);
      request.output = resolve(out, request.output);
      if (request.intent.source) request.intent.source = resolve(out, request.intent.source);
      const operations = plan(request).steps;
      async function invoke(tool, args, expected) {
        const start = performance.now();
        const reply = await measuredCall({ name: tool, arguments: args }, undefined, { timeout: 120000 });
        const data = JSON.parse(reply.content[0].text);
        if (expected) {
          assert(reply.isError);
          assert.equal(data.code, expected);
        } else assert(data.ok && !reply.isError, JSON.stringify(data).slice(0, 900));
        const cost = recorded.at(-1),
          images = reply.content.filter((x) => x.type === 'image').length;
        const rows = tool === 'studio_compile' ? data.results : [data];
        const ops = tool === 'studio_compile' ? operations : [args];
        assert.equal(rows.length, ops.length);
        rows.forEach((row, i) => {
          results.push(row);
          trace.push({
            tool: ops[i].tool,
            images: i ? 0 : images,
            request: i ? 0 : cost.input,
            response: i ? 0 : cost.output,
            ms: i ? 0 : Math.round(performance.now() - start),
            error: row.code,
            batch: calls,
          });
        });
        calls++;
      }
      await invoke('studio_compile', request);
      if (name === 'plate-edit') {
        const objectId = results[1].result[0].id;
        const probes = await json(join(here, 'workflows', 'plate-edit.json'));
        const bad = probes.at(-2);
        await invoke(
          'studio_call',
          { tool: bad.tool, args: { objectId, expectedRevision: results[4].revision, set: bad.args.set } },
          bad.expectError,
        );
        await invoke('studio_call', { tool: 'inspect_part_parameters', args: { objectId } });
      }
    } else if (receipts || profile === 'batch') {
      // The plate's intentional rejection terminates one sequence. Inspect afterwards.
      const stop = steps.findIndex((s) => s.expectError);
      const groups = stop < 0 ? [steps] : [steps.slice(0, stop + 1), steps.slice(stop + 1)];
      for (const group of groups.filter((g) => g.length)) {
        const offset = results.length;
        const payload = {
          mode: receipts ? 'receipt' : 'sequence',
          steps: group.map(({ tool, args = {} }) => (receipts ? [tool, args] : { tool, args })),
        };
        const wire = JSON.parse(JSON.stringify(payload), (key, v) => {
          if (v?.$from && offset) return v.$from.split('.').reduce((a, k) => a[k], results);
          return v;
        });
        for (const step of wire.steps) {
          const args = receipts ? step[1] : step.args;
          for (const key of ['filePath', 'outputPath']) if (args[key]) args[key] = resolve(out, args[key]);
        }
        const start = performance.now();
        const reply = await measuredCall({ name: 'studio_batch', arguments: wire }, undefined, {
          timeout: 120000,
        });
        const data = JSON.parse(reply.content[0].text);
        const expected = group.at(-1).expectError;
        if (expected) {
          assert(reply.isError);
          assert.equal(data.code, expected);
          assert.equal(data.failedStep, group.length - 1);
        } else assert(data.ok && !reply.isError, JSON.stringify(data.failure));
        const rows = expected ? [...data.results, data.failure] : data.results;
        assert.equal(rows.length, group.length);
        const images = reply.content.filter((b) => b.type === 'image').length;
        assert.equal(reply.content.length, 1 + images);
        const request = receipts ? recorded.at(-1).input : count({ tool: 'studio_batch', args: payload });
        const response = count(
          JSON.parse(
            JSON.stringify(data, (_, v) => (typeof v === 'string' ? v.replaceAll(out, '<run>') : v)),
          ),
        );
        const ms = Math.round(performance.now() - start);
        // Preserve per-operation evidence. Attribute each transport cost once.
        rows.forEach((row, i) => {
          results.push(row);
          trace.push({
            tool: group[i].tool,
            images: i ? 0 : images,
            request: i ? 0 : request,
            response: i ? 0 : response,
            ms: i ? 0 : ms,
            error: row.code,
            batch: offset,
          });
        });
        calls++;
      }
    } else
      for (const { tool, args = {}, expectError } of steps) {
        calls++;
        const request = JSON.parse(JSON.stringify(args), (_, v) =>
          v?.$from ? v.$from.split('.').reduce((a, k) => a[k], results) : v,
        );
        for (const k of ['filePath', 'outputPath']) if (request[k]) request[k] = resolve(out, request[k]);
        const start = performance.now();
        const reply = await measuredCall(
          agent
            ? { name: 'studio_call', arguments: { tool, args: request } }
            : { name: tool, arguments: request },
          undefined,
          { timeout: 120000 },
        );
        const ms = Math.round(performance.now() - start);
        const images = reply.content.filter((b) => b.type === 'image').length;
        assert.equal(reply.content.length, 1 + images);
        assert.equal(reply.content[0].type, 'text');
        const data = JSON.parse(reply.content[0].text);
        if (expectError) {
          assert(reply.isError);
          assert.equal(data.code, expectError);
        } else assert(!reply.isError && data.ok, tool + ' ' + reply.content[0].text.slice(0, 400));
        results.push(data);
        trace.push({
          tool,
          images,
          request: count({ tool, args }),
          response: count(
            JSON.parse(
              JSON.stringify(data, (_, v) => (typeof v === 'string' ? v.replaceAll(out, '<run>') : v)),
            ),
          ),
          ms,
          error: data.code,
        });
      }
    const ms = Math.round(performance.now() - ready);
    await save(name, { results, trace, recorded });
    const sum = (k) => trace.reduce((n, t) => n + t[k], 0);
    const row = {
      name,
      calls,
      images: sum('images'),
      request: sum('request'),
      response: sum('response'),
      total: sum('request') + sum('response'),
      ms,
    };
    report.cases.push(row);
    console.log(row);
  } finally {
    await client.close();
  }
}

const { verify } = await import(loader ? './loader/verify.mjs' : './verify.mjs');
await verify(out);
if (process.env.STUDIO_BENCH_QA === '1' || process.env.STUDIO_BENCH_GAME === '1') {
  const { quality } = await import('./quality.mjs');
  await quality(out, loader);
}
if (process.env.STUDIO_BENCH_VISUAL === '1') {
  const { visual } = await import('./visual.mjs');
  await visual(out);
}
if (process.env.STUDIO_BENCH_GAME === '1') {
  const { game } = await import('./game.mjs');
  await game(out);
}
const checks = await json(join(out, 'checks.json'));
const replay = [];
for (const name of cases) {
  const log = await json(join(out, name + '.json'));
  const ops = log.recorded.filter((op) => op.kind === 'operation');
  const input = ops.reduce((sum, op) => sum + op.input, 0);
  const reply = ops.reduce((sum, op) => sum + op.output, 0);
  const {
    dimensions,
    triangles,
    volume,
    minimumRadius,
    bodies,
    warnings,
    maxPinErrorMm,
    strokeMm,
    maxErrorMm,
  } = checks[name];
  const verification = count({
    pass: true,
    dimensions,
    triangles,
    volume,
    minimumRadius,
    bodies,
    warnings,
    maxPinErrorMm,
    strokeMm,
    maxErrorMm,
  });
  replay.push({ name, input, reply, verification, total: input + reply + verification });
}
await save('replay', replay);
await save('metrics', report);
