import type { PlaywrightCrawlerOptions } from 'crawlee';
import type { Page } from 'playwright';

const mockPlaywrightBrowserPool = vi.hoisted(() => vi.fn().mockReturnValue('browser pool'));

vi.mock('crawlee', async (importOriginal) => ({
  ...(await importOriginal<typeof import('crawlee')>()),
  playwrightBrowserPool: mockPlaywrightBrowserPool,
}));

import { getBrowserConfig } from './browser-config.js';

describe('Browser Config', () => {
  describe('getBrowserConfig', () => {
    it('returns crawler defaults with the request queue and pinned persistent context', async () => {
      const mockQueue = { name: 'test-queue' } as unknown as Parameters<typeof getBrowserConfig>[0];
      const config = await getBrowserConfig(mockQueue, () => false);

      expect(config.requestManager).toBe(mockQueue);
      expect(config.maxRequestsPerCrawl).toBe(1000);
      expect(config.maxConcurrency).toBe(5);
      expect(config.maxRequestsPerMinute).toBe(120);
      expect(config.maxRequestRetries).toBe(2);
      expect(config.navigationTimeoutSecs).toBe(30);
      expect(config.requestHandlerTimeoutSecs).toBe(60);
      expect(config.browserPool).toBe('browser pool');
      // Exact match: the crawler rejects launchContext beside a pool, so a proxy set anywhere else is lost
      expect(mockPlaywrightBrowserPool).toHaveBeenCalledWith({
        maxOpenPagesPerBrowser: 3,
        useFingerprints: true,
        operationTimeoutSecs: 30,
        closeInactiveBrowserAfterSecs: 20,
        postLaunchHooks: [expect.any(Function)],
        launchContext: {
          launchOptions: {
            proxy: { server: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/), bypass: '<-loopback>' },
          },
        },
      });
      expect(config).not.toHaveProperty('launchContext');
    });

    it('rejects a browser that launches after the crawl is over', async () => {
      let isCrawlOver = false;
      await getBrowserConfig(undefined, () => isCrawlOver);
      const [hook] = mockPlaywrightBrowserPool.mock.lastCall![0].postLaunchHooks;

      expect(hook).not.toThrow();
      isCrawlOver = true;
      expect(hook).toThrow('The crawl is over');
    });

    it('should configure page in preNavigationHook', async () => {
      const mockQueue = {} as Parameters<typeof getBrowserConfig>[0];
      const config = await getBrowserConfig(mockQueue, () => false);

      const mockPage = {
        route: vi.fn().mockResolvedValue(undefined),
        routeWebSocket: vi.fn().mockResolvedValue(undefined),
        setViewportSize: vi.fn().mockResolvedValue(undefined),
        setExtraHTTPHeaders: vi.fn().mockResolvedValue(undefined),
      } as unknown as Page;

      const mockContext = { page: mockPage } as Parameters<NonNullable<PlaywrightCrawlerOptions['preNavigationHooks']>[number]>[0];

      const hook = config.preNavigationHooks?.[0];
      if (hook) {
        await hook(mockContext);
      }

      expect(mockPage.setViewportSize).toHaveBeenCalledWith({ width: 1920, height: 1080 });
      expect(mockPage.route).not.toHaveBeenCalled();
      expect(mockPage.routeWebSocket).not.toHaveBeenCalled();
      expect(mockPage.setExtraHTTPHeaders).toHaveBeenCalledWith(
        expect.objectContaining({
          'Accept-Language': expect.any(String),
          Accept: expect.any(String),
        })
      );
    });
  });
});
