import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap.js';
import { loadConfig } from './config.js';

async function main() {
  const config = loadConfig();
  const app = await createApp(config);
  app.enableShutdownHooks();
  await app.listen(config.port, config.host);
  new Logger('Bootstrap').log(
    `elpis-observe listening on http://${config.host}:${config.port} (db: ${config.databasePath})`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
