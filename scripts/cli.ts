import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import pkg from '../package.json' with { type: 'json' };

const steps = z.array(z.strictObject({
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
})).min(1);

function substitute(value: unknown, results: unknown[]): unknown {
  if (Array.isArray(value)) return value.map(item => substitute(item, results));
  if (!value || typeof value !== 'object') return value;
  if (Object.hasOwn(value, '$from')) {
    const { $from } = z.strictObject({ $from: z.string().regex(/^\d+(\.\w+)*$/) }).parse(value);
    let current: unknown = results;
    for (const key of $from.split('.')) {
      if (!current || typeof current !== 'object' || !Object.hasOwn(current, key)) {
        throw new Error(`Unknown result reference: ${$from}`);
      }
      current = Reflect.get(current, key);
    }
    return current;
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, results)]));
}

async function execute(client: Client, input: unknown) {
  const results: unknown[] = [];
  for (const { tool, args } of steps.parse(input)) {
    try {
      const params = z.record(z.string(), z.unknown()).parse(substitute(args, results));
      if (tool === 'render_preview' && !params.outputPath) throw new Error('CLI previews require outputPath.');
      for (const key of ['filePath', 'outputPath']) {
        const path = params[key];
        if (typeof path === 'string' && path.length) params[key] = resolve(path);
      }
      const response = CallToolResultSchema.parse(
        await client.callTool({ name: tool, arguments: params }, undefined, { timeout: 420_000 }),
      );
      const block = response.content[0];
      if (block?.type !== 'text') throw new Error('Expected a textual MCP response.');
      if (response.isError) throw new Error(block.text);
      const result: unknown = JSON.parse(block.text);
      if (tool === 'validate_glb_file' && z.object({ result: z.object({ valid: z.boolean() }) }).parse(result).result.valid === false) {
        throw new Error(block.text);
      }
      results.push(result);
    } catch (error) {
      throw new Error(`Step ${results.length} (${tool}): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return results;
}

const usage = 'studio tools | schema TOOL | run JOB.json|- | inspect PROJECT.moduleproj | validate MODEL.glb | render PROJECT.moduleproj OUTPUT.png [iso|front|right|top|sheet] [ROOT_ID] [--transparent] [--flat] [--no-shadows]';

export async function main(argv: string[]) {
  const [command, arg] = argv;
  if (!command || command === '--help' || command === '-h') return { usage };
  const render = command === 'render' ? parseArgs({
    args: argv.slice(1), allowPositionals: true,
    options: { transparent: { type: 'boolean' }, flat: { type: 'boolean' }, 'no-shadows': { type: 'boolean' } },
  }) : undefined;
  if (render ? render.positionals.length < 2 || render.positionals.length > 4 : argv.length !== (command === 'tools' ? 1 : 2)) {
    throw new Error(usage);
  }
  const client = new Client({ name: 'studio-cli', version: pkg.version });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../bin/mcp.mjs', import.meta.url))],
    stderr: 'inherit',
  });
  try {
    await client.connect(transport);
    if (render) {
      const [filePath, outputPath, view = 'iso', rootId] = render.positionals;
      return await execute(client, [
        { tool: 'open_project_file', args: { filePath } },
        { tool: 'render_preview', args: {
          outputPath, view, rootId, transparent: render.values.transparent,
          shading: render.values.flat ? 'flat' : 'smooth', shadows: render.values['no-shadows'] ? false : undefined,
        } },
      ]);
    }
    switch (command) {
      case 'tools':
      case 'schema': {
        const { tools } = await client.listTools();
        if (command === 'tools') return tools.map(tool => tool.name);
        const tool = tools.find(tool => tool.name === arg);
        if (!tool) throw new Error(`Unknown tool: ${arg}`);
        return tool;
      }
      case 'run':
        return await execute(client, JSON.parse(arg === '-' ? await text(process.stdin) : await readFile(arg, 'utf8')));
      case 'inspect':
        return await execute(client, [{ tool: 'open_project_file', args: { filePath: arg } }, { tool: 'scene_summary' }]);
      case 'validate':
        return await execute(client, [{ tool: 'validate_glb_file', args: { filePath: arg } }]);
      default:
        throw new Error(usage);
    }
  } finally {
    await client.close();
  }
}
