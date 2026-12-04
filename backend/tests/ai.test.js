import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET = 'integration-test-secret';
process.env.AI_PROVIDER = 'none'; // isolate from backend/.env

const { parseInterpretation } = await import('../src/lib/ai/result.js');
const { getInterpreter, setInterpreter } = await import('../src/lib/ai/index.js');

const valid = {
  is_test_strip: true,
  brand_guess: 'Acme 6-in-1',
  readings: [
    { parameter: 'pH', value: 7.2, value_text: '7.2', unit: null, confidence: 0.8 },
    { parameter: 'Nitrate', value: null, value_text: '0.5-1', unit: 'mg/L', confidence: 0.4 }
  ],
  notes: ''
};

test('parseInterpretation accepts a valid strip result', () => {
  const r = parseInterpretation(JSON.stringify(valid));
  assert.equal(r.ok, true);
  assert.equal(r.output.readings.length, 2);
});

test('parseInterpretation accepts fenced JSON', () => {
  const r = parseInterpretation('```json\n' + JSON.stringify(valid) + '\n```');
  assert.equal(r.ok, true);
});

test('parseInterpretation rejects non-JSON', () => {
  assert.equal(parseInterpretation('sorry I cannot').ok, false);
});

test('parseInterpretation rejects confidence above 1', () => {
  const bad = { ...valid, readings: [{ ...valid.readings[0], confidence: 1.5 }] };
  assert.equal(parseInterpretation(JSON.stringify(bad)).ok, false);
});

test('parseInterpretation rejects a strip with no readings', () => {
  const bad = { ...valid, readings: [] };
  assert.equal(parseInterpretation(JSON.stringify(bad)).ok, false);
});

test('parseInterpretation accepts a non-strip with no readings', () => {
  const r = parseInterpretation(JSON.stringify({ ...valid, is_test_strip: false, readings: [] }));
  assert.equal(r.ok, true);
});

test('getInterpreter is null when AI_PROVIDER is unset', () => {
  assert.equal(getInterpreter(), null);
});

test('setInterpreter overrides', () => {
  const fake = { provider: 'fake', model: 'x', interpret: async () => ({ text: '{}' }) };
  setInterpreter(fake);
  assert.equal(getInterpreter(), fake);
  setInterpreter(null);
  assert.equal(getInterpreter(), null);
});

// ---------- numeric config validation ----------
let importSeq = 0;
async function loadConfigWith(env) {
  const keys = ['AI_MIN_CONFIDENCE', 'AI_MIN_INTERVAL_MS', 'AI_SWEEP_INTERVAL_MS', 'AI_TIMEOUT_MS'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  keys.forEach((k) => delete process.env[k]);
  Object.assign(process.env, env);
  try {
    // A unique query string makes Node evaluate config.js again
    return await import(`../src/config.js?validation=${++importSeq}`);
  } finally {
    keys.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])));
  }
}

test('config rejects invalid numeric AI settings and names the key', async () => {
  const bad = [
    ['AI_MIN_CONFIDENCE', 'abc'],
    ['AI_MIN_CONFIDENCE', '1.5'],
    ['AI_MIN_CONFIDENCE', '-0.1'],
    ['AI_MIN_INTERVAL_MS', '-1'],
    ['AI_MIN_INTERVAL_MS', 'x'],
    ['AI_SWEEP_INTERVAL_MS', '0'],
    ['AI_SWEEP_INTERVAL_MS', 'x'],
    ['AI_TIMEOUT_MS', '0'],
    ['AI_TIMEOUT_MS', 'Infinity']
  ];
  for (const [key, value] of bad) {
    await assert.rejects(loadConfigWith({ [key]: value }), new RegExp(key), `${key}=${value}`);
  }
});

test('config accepts valid numeric AI settings including a zero min interval', async () => {
  const { config } = await loadConfigWith({
    AI_MIN_CONFIDENCE: '0',
    AI_MIN_INTERVAL_MS: '0',
    AI_SWEEP_INTERVAL_MS: '1000',
    AI_TIMEOUT_MS: '5000'
  });
  assert.equal(config.ai.minConfidence, 0);
  assert.equal(config.ai.minIntervalMs, 0);
});
