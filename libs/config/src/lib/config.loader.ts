import { config as dotenvConfig } from 'dotenv';
import { envSchema, EnvSchema } from './env.schema';
import { AppConfig } from './config.types';

let cachedConfig: AppConfig | null = null;

export function loadEnv(): EnvSchema {
  dotenvConfig();

  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    console.error('❌ Invalid environment variables:');
    console.error(result.error.format());
    throw new Error('Invalid environment configuration');
  }

  return result.data;
}

export function getConfig(): AppConfig {
  if (cachedConfig) {
    return cachedConfig;
  }

  const env = loadEnv();

  cachedConfig = {
    server: {
      port: env.PORT,
      nodeEnv: env.NODE_ENV,
      apiPrefix: env.API_PREFIX,
      corsOrigin: env.CORS_ORIGIN,
    },
    database: {
      host: env.DATABASE_HOST,
      port: env.DATABASE_PORT,
      name: env.DATABASE_NAME,
      user: env.DATABASE_USER,
      password: env.DATABASE_PASSWORD,
      url: env.DATABASE_URL,
    },
    redis: {
      host: env.REDIS_HOST,
      port: env.REDIS_PORT,
      password: env.REDIS_PASSWORD || undefined,
    },
    log: {
      level: env.LOG_LEVEL,
    },
    jwt: {
      secret: env.JWT_SECRET,
      expiresIn: env.JWT_EXPIRES_IN,
    },
    openai: {
      apiKey: env.OPENAI_API_KEY,
      orgId: env.OPENAI_ORG_ID,
      model: env.OPENAI_MODEL,
      baseUrl: env.OPENAI_BASE_URL,
    },
    encryption: {
      key: env.ENCRYPTION_KEY,
    },
    whatsapp: {
      apiBaseUrl: env.WHATSAPP_API_BASE_URL,
      appBaseUrl: env.APP_BASE_URL,
    },
  };

  return cachedConfig;
}

export function resetConfig(): void {
  cachedConfig = null;
}

