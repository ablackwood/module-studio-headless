import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { requestSchema, runModelRequest } from './model-request';

const [file, output] = process.argv.slice(2);
if (file === '--schema') {
  await writeFile('request.schema.json', JSON.stringify(requestSchema(), null, 2) + '\n');
} else {
  const input = file ? await readFile(file, 'utf8') : process.env.MODEL_REQUEST;
  if (!input) throw new Error('Supply a JSON request file or MODEL_REQUEST.');
  const report = await runModelRequest(input, resolve(output ?? 'model-output'));
  console.log(JSON.stringify({ passed: report.passed, files: report.files }));
}
