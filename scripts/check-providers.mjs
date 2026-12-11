import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { allowedGroqModels } from '../server/analysis.mjs';

const source = await readFile(new URL('../server/analysis.mjs', import.meta.url), 'utf8');
const modelHost = 'https://api.groq.com/openai/v1/chat/completions';
assert.equal((source.match(/https:\/\/api\.groq\.com\/openai\/v1\/chat\/completions/g) || []).length, 1, 'Runtime model calls must go only through the declared Groq endpoint.');
assert.deepEqual([...allowedGroqModels].sort(), ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
assert.ok(source.includes(modelHost));
console.log(`Provider policy passed: ${[...allowedGroqModels].join(', ')} via api.groq.com.`);
