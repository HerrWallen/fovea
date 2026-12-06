import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ServerAiConfig, loadAiConfig } from './ai.js';
import { type AuthConfig, validateAuthConfig } from './auth.js';
import { validateRelativeDirPath } from './fs-service.js';

export interface AppConfig {
  dataDir: string;
  inboxDir: string;
  assetsDir: string;
  templatesDir: string;
  port: number;
  host: string;
  trustProxy: boolean | string;
  logLevel: string;
  staticDir: string;
  auth: AuthConfig;
  ai: ServerAiConfig;
}

function parseTrustProxy(value: string | undefined): boolean | string {
  if (!value) return false;
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'true' || lower === 'yes' || lower === '1') return true;
  if (lower === 'false' || lower === 'no' || lower === '0') return false;
  return trimmed;
}

function parseCookieSecure(value: string | undefined): boolean {
  if (!value) return true; // Secure är alltid på som standard i produktion/container
  const lower = value.trim().toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  return true;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultStaticDir = path.resolve(currentDir, '../../web/dist');

  const port = Number.parseInt(env.PORT ?? '3000', 10);
  if (Number.isNaN(port) || port < 0 || port > 65535) {
    throw new Error(`Ogiltig PORT: "${env.PORT}". Ange ett portnummer mellan 0 och 65535.`);
  }

  const auth = validateAuthConfig({
    username: env.AUTH_USERNAME,
    passwordHash: env.AUTH_PASSWORD_HASH,
    sessionSecret: env.SESSION_SECRET,
    cookieSecure: parseCookieSecure(env.COOKIE_SECURE),
  });

  const rawInboxDir = env.INBOX_DIR?.trim() ?? '';
  const inboxSegments = validateRelativeDirPath(rawInboxDir, 'INBOX_DIR');

  const rawAssetsDir = env.ASSETS_DIR?.trim();
  const assetsSegments = validateRelativeDirPath(
    rawAssetsDir && rawAssetsDir.length > 0 ? rawAssetsDir : 'attachments',
    'ASSETS_DIR',
  );

  return {
    dataDir: env.DATA_DIR?.trim() ?? '',
    inboxDir: inboxSegments.join('/'),
    assetsDir: assetsSegments.join('/') || 'attachments',
    templatesDir: validateRelativeDirPath(env.TEMPLATES_DIR, 'TEMPLATES_DIR').join('/'),
    port,
    host: env.HOST?.trim() || '0.0.0.0',
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    logLevel: env.LOG_LEVEL?.trim() || 'info',
    staticDir: env.STATIC_DIR?.trim() || defaultStaticDir,
    auth,
    ai: loadAiConfig(env),
  };
}
