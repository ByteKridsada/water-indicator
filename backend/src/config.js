import 'dotenv/config';
import path from 'node:path';

function required(key) {
  const value = process.env[key];
  if (!value) {
    throw new Error(`missing required environment variable: ${key}`);
  }
  return value;
}

// Reads a numeric env var and fails at startup when it is not a usable number
function numberFromEnv(key, fallback, { min, max, minInclusive = true }) {
  const raw = process.env[key];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  const aboveMin = minInclusive ? value >= min : value > min;
  if (!Number.isFinite(value) || !aboveMin || (max !== undefined && value > max)) {
    throw new Error(`invalid ${key}: ${raw}`);
  }
  return value;
}

// AI interpretation of test-strip photos; off by default so the app starts without it
function readAiConfig() {
  const provider = process.env.AI_PROVIDER || 'none';
  if (provider !== 'none' && provider !== 'gemini') {
    throw new Error(`unknown AI_PROVIDER: ${provider}`);
  }
  const gemini = provider === 'gemini';
  return {
    provider,
    geminiApiKey: gemini ? required('GEMINI_API_KEY') : process.env.GEMINI_API_KEY || '',
    geminiModel: gemini ? required('GEMINI_MODEL') : process.env.GEMINI_MODEL || '',
    minConfidence: numberFromEnv('AI_MIN_CONFIDENCE', 0.5, { min: 0, max: 1 }),
    minIntervalMs: numberFromEnv('AI_MIN_INTERVAL_MS', 4000, { min: 0 }),
    sweepIntervalMs: numberFromEnv('AI_SWEEP_INTERVAL_MS', 300000, { min: 0, minInclusive: false }),
    timeoutMs: numberFromEnv('AI_TIMEOUT_MS', 180000, { min: 0, minInclusive: false })
  };
}

export const config = {
  port: Number(process.env.PORT || 4000),
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret: required('JWT_SECRET'),
  jwtTtl: process.env.JWT_TTL || '12h',
  uploadDir: path.resolve(process.env.UPLOAD_DIR || './uploads'),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES || 5 * 1024 * 1024),
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS || 10),
  // LINE integration; all optional so the app starts without it
  line: {
    channelSecret: process.env.LINE_CHANNEL_SECRET || '',
    channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN || '',
    loginChannelId: process.env.LINE_LOGIN_CHANNEL_ID || '',
    liffId: process.env.LIFF_ID || ''
  },
  ai: readAiConfig(),
  seedAdmin: {
    email: process.env.ADMIN_EMAIL || '',
    password: process.env.ADMIN_PASSWORD || ''
  }
};
