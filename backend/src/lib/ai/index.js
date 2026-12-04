import { config } from '../../config.js';
import { createGeminiInterpreter } from './gemini.js';

export { AiRateLimitError } from './errors.js';

let override; // undefined = no override; set by tests only
let cached = null;

// Returns the configured interpreter, or null when AI_PROVIDER is "none"
export function getInterpreter() {
  if (override !== undefined && override !== null) return override;
  if (config.ai.provider === 'gemini') {
    cached ??= createGeminiInterpreter({
      apiKey: config.ai.geminiApiKey,
      model: config.ai.geminiModel,
      timeoutMs: config.ai.timeoutMs
    });
    return cached;
  }
  return null;
}

// Tests only: replace the interpreter with a fake (null restores the configured one)
export function setInterpreter(fake) {
  override = fake;
}
