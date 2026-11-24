import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AppConfig {
  dataDir: string;
  port: number;
  host: string;
  trustProxy: boolean | string;
  logLevel: string;
  staticDir: string;
}

function parseTrustProxy(value: string | undefined): boolean | string {
  if (!value) return false;
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'true' || lower === 'yes' || lower === '1') return true;
  if (lower === 'false' || lower === 'no' || lower === '0') return false;
  return trimmed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultStaticDir = path.resolve(currentDir, '../../web/dist');

  const port = Number.parseInt(env.PORT ?? '3000', 10);
  if (Number.isNaN(port) || port < 0 || port > 65535) {
    throw new Error(`Ogiltig PORT: "${env.PORT}". Ange ett portnummer mellan 0 och 65535.`);
  }

  return {
    dataDir: env.DATA_DIR?.trim() ?? '',
    port,
    host: env.HOST?.trim() || '0.0.0.0',
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    logLevel: env.LOG_LEVEL?.trim() || 'info',
    staticDir: env.STATIC_DIR?.trim() || defaultStaticDir,
  };
}
