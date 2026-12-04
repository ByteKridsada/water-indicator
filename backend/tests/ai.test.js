import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET = 'integration-test-secret';
delete process.env.AI_PROVIDER;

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
