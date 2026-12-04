// One-image trial of the AI interpreter. Touches no database.
// Usage (from backend/): AI_PROVIDER=gemini GEMINI_API_KEY=... GEMINI_MODEL=... npm run ai:try -- <image>
// config.js still needs JWT_SECRET, which backend/.env provides.
import fs from 'node:fs';
import { config } from '../src/config.js';
import { detectImageType } from '../src/middleware/upload.js';
import { getInterpreter } from '../src/lib/ai/index.js';
import { parseInterpretation } from '../src/lib/ai/result.js';

const file = process.argv[2];
if (!file) {
  console.error('usage: npm run ai:try -- <image path>');
  process.exit(1);
}

const interpreter = getInterpreter();
if (!interpreter) {
  console.error(`AI is disabled (AI_PROVIDER=${config.ai.provider}); set AI_PROVIDER=gemini with GEMINI_API_KEY and GEMINI_MODEL`);
  process.exit(1);
}

try {
  const buffer = fs.readFileSync(file);
  const { mime } = detectImageType(buffer);
  const { text } = await interpreter.interpret({ buffer, mimeType: mime });
  const parsed = parseInterpretation(text);
  console.log(JSON.stringify({ mime, raw: text, parsed }, null, 2));
  process.exit(parsed.ok ? 0 : 2);
} catch (err) {
  console.error(`trial failed: ${err.message}`);
  process.exit(1);
}
