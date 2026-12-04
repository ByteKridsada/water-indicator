import { z } from 'zod';

// Shape the model must return for one photo
const readingSchema = z.object({
  parameter: z.string().min(1),
  value: z.number().nullable(),
  value_text: z.string(),
  unit: z.string().nullable(),
  confidence: z.number().min(0).max(1)
});

const stripResultSchema = z
  .object({
    is_test_strip: z.boolean(),
    brand_guess: z.string().nullable(),
    readings: z.array(readingSchema),
    notes: z.string()
  })
  .refine((r) => !r.is_test_strip || r.readings.length > 0, {
    message: 'a test strip must have at least one reading',
    path: ['readings']
  });

export const STRIP_PROMPT = `You are reading a photo of a water-quality test strip or a colour test kit result.

1. Decide whether the photo shows a water-quality test strip or a colour test kit result. If it does not, return is_test_strip false, an empty readings array, and a short explanation in notes.
2. If it does, report every parameter pad on the strip, in order. For each pad give the parameter name (as printed on the strip or as commonly known), the estimated numeric value (or null if it is only a range or block), its unit (or null), and value_text with the value as a string, including ranges or blocks such as "0.5-1".
3. No colour chart is provided, so the values are estimates from the typical colour scale for that parameter. Lower confidence when the lighting or focus is poor or the brand is uncertain.
4. Never invent pads that are not visible.

Reply with JSON only, with no other text, in exactly this shape:
{
  "is_test_strip": boolean,
  "brand_guess": string or null,
  "readings": [
    { "parameter": string, "value": number or null, "value_text": string, "unit": string or null, "confidence": number between 0 and 1 }
  ],
  "notes": string
}`;

// Strip one surrounding markdown code fence, then parse and validate
export function parseInterpretation(text) {
  let body = String(text ?? '').trim();
  const fenced = body.match(/^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?```$/);
  if (fenced) body = fenced[1].trim();

  let json;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false, error: 'response is not valid JSON' };
  }
  const parsed = stripResultSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0].message };
  }
  return { ok: true, output: parsed.data };
}
