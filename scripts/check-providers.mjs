import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { allowedGroqModels, GROQ_ENDPOINT } from '../server/analysis.mjs';

const serverDir = new URL('../server/', import.meta.url);
const files = (await readdir(serverDir)).filter((f) => f.endsWith('.mjs'));
const forbiddenHosts = [
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'api.mistral.ai',
  'api.cohere.com',
  'api.together.xyz',
  'openrouter.ai',
];

let groqEndpointCount = 0;
for (const file of files) {
  const source = await readFile(new URL(file, serverDir), 'utf8');
  groqEndpointCount += (source.match(/https:\/\/api\.groq\.com\/openai\/v1\/chat\/completions/g) || []).length;
  for (const host of forbiddenHosts) {
    assert.ok(!source.includes(host), `Forbidden/undeclared provider host "${host}" found in server/${file}.`);
  }
}

assert.equal(groqEndpointCount, 1, `Runtime model calls must go only through the single declared endpoint (${GROQ_ENDPOINT}).`);
assert.deepEqual([...allowedGroqModels].sort(), ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
console.log(`Provider policy passed: ${[...allowedGroqModels].join(', ')} via ${GROQ_ENDPOINT}.`);
