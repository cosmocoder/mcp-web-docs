import { log, playwrightBrowserPool, type PlaywrightBrowserPool, type PlaywrightCrawlerOptions } from 'crawlee';
import { getOutboundProxyUrl } from '../util/outbound-request.js';

// MCP servers must write nothing but JSON-RPC to stdout, and Crawlee's logger sends its info and
// debug lines there. Off rather than raised to warning, because this project logs through
// util/logger, which writes to stderr - a Crawlee line would be a second, unprefixed channel.
log.setLevel(log.LEVELS.OFF);

/** The caller owns the returned browser pool and must destroy it: the crawler never closes a pool it was given. */
export const getBrowserConfig = async (
  requestManager: PlaywrightCrawlerOptions['requestManager'],
  isCrawlOver: () => boolean
): Promise<Omit<PlaywrightCrawlerOptions, 'launchContext'> & { browserPool: PlaywrightBrowserPool }> => ({
  maxRequestsPerCrawl: 1000,
  requestManager,
  maxConcurrency: 5,
  maxRequestsPerMinute: 120,
  maxRequestRetries: 2,
  navigationTimeoutSecs: 30,
  requestHandlerTimeoutSecs: 60,
  browserPool: playwrightBrowserPool({
    maxOpenPagesPerBrowser: 3,
    useFingerprints: true,
    operationTimeoutSecs: 30,
    closeInactiveBrowserAfterSecs: 20,
    postLaunchHooks: [
      // A page request still waiting when a crawl is aborted can launch a browser after the pool is destroyed
      () => {
        if (isCrawlOver()) {
          throw new Error('The crawl is over');
        }
      },
    ],
    launchContext: {
      launchOptions: {
        proxy: { server: await getOutboundProxyUrl(), bypass: '<-loopback>' },
      },
    },
  }),
  preNavigationHooks: [
    async ({ page }) => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.setExtraHTTPHeaders({
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
      });
    },
  ],
});
