import { GoogleGenAI } from '@google/genai';
import { AiRateLimitError } from './errors.js';
import { STRIP_PROMPT } from './result.js';

export function createGeminiInterpreter({ apiKey, model, timeoutMs }) {
  const ai = new GoogleGenAI({ apiKey });

  return {
    provider: 'gemini',
    model,
    // Only the image bytes, its MIME type and the fixed prompt leave the server
    async interpret({ buffer, mimeType }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await ai.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType, data: buffer.toString('base64') } },
                { text: STRIP_PROMPT }
              ]
            }
          ],
          config: {
            responseMimeType: 'application/json',
            temperature: 0,
            abortSignal: controller.signal
          }
        });
        return { text: response.text ?? '' };
      } catch (err) {
        if (controller.signal.aborted) {
          throw new Error(`Gemini request timed out after ${timeoutMs} ms`);
        }
        if (err?.status === 429 || /RESOURCE_EXHAUSTED/.test(String(err?.message))) {
          throw new AiRateLimitError(err.message);
        }
        throw err instanceof Error ? err : new Error(String(err));
      } finally {
        clearTimeout(timer);
      }
    }
  };
}
