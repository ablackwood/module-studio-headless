#!/usr/bin/env node
import 'tsx/esm';

try {
  const { main } = await import('../scripts/cli.ts');
  const result = await main(process.argv.slice(2));
  process.stdout.write(JSON.stringify({ ok: true, result }) + '\n');
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }) + '\n');
  process.exitCode = 1;
}
