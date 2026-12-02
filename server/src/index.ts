import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { validateDataDir } from './fs-service.js';

async function main() {
  const config = loadConfig();
  const rootRealPath = await validateDataDir(config.dataDir);

  const app = await buildApp({
    rootRealPath,
    inboxDir: config.inboxDir,
    assetsDir: config.assetsDir,
    auth: config.auth,
    ai: config.ai,
    trustProxy: config.trustProxy,
    logLevel: config.logLevel,
    staticDir: config.staticDir,
  });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Avslutar simp-md...');
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info({ dataDir: rootRealPath, port: config.port, host: config.host }, 'simp-md redo');
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[simp-md] Startfel: ${message}`);
  process.exit(1);
});
