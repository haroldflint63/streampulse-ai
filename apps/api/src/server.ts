import dotenv from 'dotenv';
import { build } from './app.js';
import { readConfig } from './config.js';
import { log } from './util/logger.js';

// Started by npm the working folder is apps/api, and the settings are at the root of the repository.
dotenv.config({ path: ['.env', '../../.env'], quiet: true });

async function main(): Promise<void> {
  const config = readConfig();
  const { app, bus, store } = await build(config);
  await app.listen({ port: config.port, host: config.host });
  log.info('[boot] listening', {
    port: config.port,
    bus: bus.kind,
    storage: store.kind,
    demo: config.demo,
  });
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.once(sig, async () => {
      log.info(`[shutdown] ${sig}`);
      await app.close().catch((err) => log.error('[shutdown]', { err: String(err) }));
      process.exit(0);
    });
  }
}

main().catch((err) => {
  log.error('[boot] stopped', { err: String(err) });
  process.exit(1);
});
