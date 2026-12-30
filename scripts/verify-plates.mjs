import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const folder = resolve(process.argv[2] ?? 'output/plate-verification');
await mkdir(folder, { recursive: true });
for (const job of ['create', 'edit', 'reject']) {
  const client = new Client({ name: 'plate-verification', version: '1' });
  const steps = JSON.parse(await readFile(new URL('../examples/plate-' + job + '.json', import.meta.url), 'utf8'));
  const results = [];
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('bin/mcp.mjs')] }));
    for (const step of steps) {
      const args = JSON.parse(JSON.stringify(step.args), (_, v) =>
        v?.$from ? v.$from.split('.').reduce((a, k) => a[k], results) : v,
      );
      for (const key of ['filePath', 'outputPath']) if (args[key]) args[key] = resolve(folder, args[key]);
      const reply = await client.callTool({ name: step.tool, arguments: args });
      const data = JSON.parse(reply.content[0].text);
      if (job === 'reject' && step.tool === 'update_part_parameters') {
        assert(reply.isError);
        assert.equal(data.code, 'HOLE_OUTSIDE_PLATE');
        assert.equal(data.details.path, 'features[1].x');
        const after = await client.callTool({
          name: 'inspect_part_parameters',
          arguments: { objectId: args.objectId },
        });
        assert.deepEqual(JSON.parse(after.content[0].text), results[2]);
      } else assert(!reply.isError, reply.content[0].text);
      results.push(data);
    }
    await writeFile(resolve(folder, job + '.json'), JSON.stringify({ ok: job !== 'reject', result: results }, null, 2));
  } finally {
    await client.close();
  }
}
