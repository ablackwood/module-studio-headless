import { link, mkdir, open, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { encodeProject, decodeProject } from '../src/io/project';
import type { Project } from '../src/model/types';
import { assertSafeOutputPath } from './mcp-runtime';

export const shortName = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/);
const header = z.strictObject({
  format: z.literal('studio-session-v1'),
  aliases: z.array(z.tuple([shortName, z.string().min(1)])).max(256),
});
const headerLimit = 64 * 1024;
export const sessionInput = z.strictObject({
  action: z.enum(['save', 'resume']),
  filePath: z.string().min(1).max(4096),
  expectedRevision: z.number().int().nonnegative(),
});

// Length-prefixed JSON and the original bounded native archive. No external path references.
export async function checkpoint(
  path: string,
  project: Project,
  aliases: Map<string, string>,
  signal: AbortSignal,
) {
  const target = assertSafeOutputPath(path, '.studio-session');
  const meta = Buffer.from(JSON.stringify(header.parse({ format: 'studio-session-v1', aliases: [...aliases] })));
  if (meta.length > headerLimit) throw Error('Alias metadata exceeds 64 KiB.');
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(meta.length);
  const bytes = Buffer.concat([prefix, meta, await encodeProject(project)]);
  await mkdir(dirname(target), { recursive: true });
  const tmp = target + '.' + crypto.randomUUID() + '.tmp';
  try {
    await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600, signal });
    signal.throwIfAborted();
    await link(tmp, target); // publish only complete, previously nonexistent checkpoints
  } finally {
    await unlink(tmp).catch(() => {});
  }
  return bytes.length;
}

export async function reopen(path: string, signal: AbortSignal) {
  const file = await open(assertSafeOutputPath(path, '.studio-session'), 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024 + headerLimit + 4)
      throw Error('Invalid checkpoint size or type.');
    const data = await file.readFile({ signal });
    const size = data.readUInt32LE(0);
    if (size > headerLimit || size + 4 >= data.length) throw Error('Invalid checkpoint header.');
    const meta = header.parse(JSON.parse(data.toString('utf8', 4, 4 + size)));
    const project = await decodeProject(new Uint8Array(data.subarray(4 + size)));
    const aliases = new Map(meta.aliases);
    if (
      aliases.size !== meta.aliases.length ||
      meta.aliases.some(([, id]) => !Object.hasOwn(project.objectsById, id))
    )
      throw Error('Invalid checkpoint bindings.');
    return { project, aliases };
  } finally {
    await file.close();
  }
}
