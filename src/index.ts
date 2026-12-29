#!/usr/bin/env node

process.env.CRAWLEE_LOG_LEVEL = 'OFF';
// Numeric, not 'OFF': @apify/log looks names up with a truthiness check and LogLevel.OFF
// is 0, so 'OFF' becomes Number('OFF') = NaN and the Log it builds on import throws.
// Must stay above the crawlee import — the logger reads this once, when it loads.
process.env.APIFY_LOG_LEVEL = '0';
// A crawl queue never outlives its crawl. On disk, requests still in flight after an abort block its removal.
process.env.CRAWLEE_PERSIST_STORAGE = 'false';

const { log } = await import('crawlee');
log.setLevel(log.LEVELS.OFF);

const [{ WebDocsServer }, { logger }] = await Promise.all([import('./server.js'), import('./util/logger.js')]);

const server = new WebDocsServer();
server.run().catch((error) => logger.error('Server failed to start:', error));

const SHUTDOWN_TIMEOUT_MS = 6_000;
let shutdownPromise: Promise<void> | undefined;

function handleShutdown(signal: NodeJS.Signals): Promise<void> {
  return (shutdownPromise ??= (async () => {
    logger.info(`Received ${signal}, cancelling operations and shutting down...`);

    let exited = false;
    const exit = (code: number): void => {
      if (!exited) {
        exited = true;
        clearTimeout(timeout);
        process.exit(code);
      }
    };
    const timeout = setTimeout(() => {
      logger.error(`Shutdown timed out after ${SHUTDOWN_TIMEOUT_MS / 1_000} seconds`);
      exit(1);
    }, SHUTDOWN_TIMEOUT_MS);

    try {
      await server.close();
      exit(0);
    }
    catch (error) {
      logger.error('Failed to shut down cleanly:', error);
      exit(1);
    }
  })());
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void handleShutdown(signal));
}
