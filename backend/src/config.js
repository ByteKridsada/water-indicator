import 'dotenv/config';
import path from 'node:path';

function required(key) {
  const value = process.env[key];
  if (!value) {
    throw new Error(`missing required environment variable: ${key}`);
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
    minConfidence: Number(process.env.AI_MIN_CONFIDENCE || 0.5),
    minIntervalMs: Number(process.env.AI_MIN_INTERVAL_MS || 4000),
    sweepIntervalMs: Number(process.env.AI_SWEEP_INTERVAL_MS || 300000),
    timeoutMs: Number(process.env.AI_TIMEOUT_MS || 60000)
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
