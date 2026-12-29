import type { EnqueueLinksOptions } from 'crawlee';
import { logger } from '../util/logger.js';
import { QueueManager } from './queue-manager.js';
import type { CrawlResult } from '../types.js';
import type { SiteDetectionRule } from './site-rules.js';
import { generateCrawlStorageId } from '../util/docs.js';

const { mockRequestQueue, mockDiscoverUrls, mockRequestQueueOpen } = vi.hoisted(() => {
  const mockRequestQueue = {
    drop: vi.fn().mockResolvedValue(undefined),
    addRequest: vi.fn().mockResolvedValue(undefined),
    getInfo: vi.fn().mockResolvedValue({
      pendingRequestCount: 5,
      handledRequestCount: 10,
      totalRequestCount: 15,
    }),
  };
  return {
    mockRequestQueue,
    mockDiscoverUrls: vi.fn().mockResolvedValue([]),
    mockRequestQueueOpen: vi.fn().mockResolvedValue(mockRequestQueue),
  };
});

vi.mock('./llms-txt.js', () => ({
  discoverUrlsFromLlmsTxt: mockDiscoverUrls,
}));

vi.mock('crawlee', () => ({
  RequestQueue: {
    open: mockRequestQueueOpen,
  },
  EnqueueStrategy: {
    SameDomain: 'same-domain',
  },
}));

describe('QueueManager', () => {
  let queueManager: QueueManager;

  beforeEach(() => {
    vi.clearAllMocks();
    queueManager = new QueueManager();
  });

  describe('initialize', () => {
    it('should initialize with a URL', async () => {
      const url = 'https://example.com/docs';
      const storageId = generateCrawlStorageId(url);
      await queueManager.initialize(url);

      expect(mockRequestQueueOpen).toHaveBeenNthCalledWith(1, storageId);
      expect(mockRequestQueueOpen).toHaveBeenNthCalledWith(2, storageId);
      expect(mockRequestQueue.drop).toHaveBeenCalled();
      expect(mockRequestQueue.addRequest).toHaveBeenCalledWith({
        url,
        uniqueKey: '/docs',
      });
    });

    it('should generate correct unique key from URL', async () => {
      await queueManager.initialize('https://example.com/path/to/page?query=1');

      expect(mockRequestQueue.addRequest).toHaveBeenCalledWith({
        url: 'https://example.com/path/to/page?query=1',
        uniqueKey: '/path/to/page?query=1',
      });
    });
  });

  describe('handleQueueAndLinks', () => {
    const mockRule: SiteDetectionRule = {
      type: 'default',
      extractor: { extractContent: vi.fn() },
      detect: vi.fn().mockResolvedValue(true),
    };

    beforeEach(async () => {
      await queueManager.initialize('https://example.com');
    });

    it('should log queue status', async () => {
      const mockEnqueueLinks = vi.fn().mockResolvedValue({
        addedRequests: [],
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      expect(logger.debug).toHaveBeenCalledWith('[QueueManager] Queue status:', {
        pendingCount: 5,
        handledCount: 10,
        totalCount: 15,
      });
    });

    it('should enqueue links with same-domain strategy', async () => {
      const mockEnqueueLinks = vi.fn().mockResolvedValue({
        addedRequests: [{ uniqueKey: '/page1' }, { uniqueKey: '/page2' }],
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      expect(mockEnqueueLinks).toHaveBeenCalledWith(
        expect.objectContaining({
          strategy: 'same-domain',
        })
      );
    });

    it('should use link selectors from rule when provided', async () => {
      const ruleWithSelectors: SiteDetectionRule = {
        ...mockRule,
        linkSelectors: ['.nav a', '.content a'],
      };

      const mockEnqueueLinks = vi.fn().mockResolvedValue({
        addedRequests: [],
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, ruleWithSelectors);

      expect(mockEnqueueLinks).toHaveBeenCalledWith(
        expect.objectContaining({
          selector: '.nav a, .content a',
        })
      );
    });

    // Every enqueued URL is named here, so a link carrying a credential in its query would be the one
    // place a whole crawl's worth of them reaches a log. Crawlee identifies a page by its path and
    // query, so these are the shape the redaction has to cover.
    it('should log enqueued links count, with their secrets redacted', async () => {
      const mockEnqueueLinks = vi.fn().mockResolvedValue({
        addedRequests: [{ uniqueKey: '/page1' }, { uniqueKey: '/page2?session=abc123' }],
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      expect(logger.debug).toHaveBeenCalledWith('[QueueManager] Enqueued links:', {
        processedCount: 2,
        urls: ['/page1', '/page2?session=[REDACTED]'],
      });
    });

    it('should transform request URLs to use pathname as unique key', async () => {
      let capturedOptions: EnqueueLinksOptions | null = null;

      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      expect(capturedOptions).not.toBeNull();
      const transformFn = capturedOptions!.transformRequestFunction;
      expect(transformFn).toBeDefined();

      if (transformFn) {
        const transformed = transformFn({
          url: 'https://example.com/new/page?param=1',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);

        expect(transformed).toEqual(
          expect.objectContaining({
            url: 'https://example.com/new/page?param=1',
            uniqueKey: '/new/page?param=1',
          })
        );
      }
    });

    it('should skip anchor links with hash fragments', async () => {
      let capturedOptions: EnqueueLinksOptions | null = null;

      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      expect(capturedOptions).not.toBeNull();
      const transformFn = capturedOptions!.transformRequestFunction;
      expect(transformFn).toBeDefined();

      if (transformFn) {
        // Test that anchor links are filtered out (return false)
        const anchorResult = transformFn({
          url: 'https://example.com/page#section',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);

        expect(anchorResult).toBe(false);
      }
    });

    it('should strip hash from URL when returning transformed request', async () => {
      let capturedOptions: EnqueueLinksOptions | null = null;

      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        // URL without hash should be returned with clean URL
        const transformed = transformFn({
          url: 'https://example.com/page',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);

        expect(transformed).toEqual(
          expect.objectContaining({
            url: 'https://example.com/page',
            uniqueKey: '/page',
          })
        );
      }
    });
  });

  describe('path prefix filtering', () => {
    const mockRule: SiteDetectionRule = {
      type: 'default',
      extractor: { extractContent: vi.fn() },
      detect: vi.fn().mockResolvedValue(true),
    };

    it('should initialize with path prefix', async () => {
      await queueManager.initialize('https://example.com/docs/api', '/docs/api');

      // The path prefix should be stored (we can verify through transform function behavior)
      expect(queueManager.getFilteredByPathCount()).toBe(0);
    });

    it('should allow URLs within path prefix', async () => {
      await queueManager.initialize('https://example.com/docs', '/docs');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        // Exact match
        const exactMatch = transformFn({
          url: 'https://example.com/docs',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(exactMatch).not.toBe(false);

        // Subpath
        const subpath = transformFn({
          url: 'https://example.com/docs/api/v2',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(subpath).not.toBe(false);
      }
    });

    it('should filter URLs outside path prefix', async () => {
      await queueManager.initialize('https://example.com/docs', '/docs');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        // Different path entirely
        const differentPath = transformFn({
          url: 'https://example.com/blog/post',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(differentPath).toBe(false);
      }
    });

    it('should not match paths that only start with prefix string', async () => {
      await queueManager.initialize('https://example.com/docs', '/docs');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        // /documentation starts with /docs but is NOT a subpath of /docs
        const similarButDifferent = transformFn({
          url: 'https://example.com/documentation',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(similarButDifferent).toBe(false);
      }
    });

    it('should track filtered URL count', async () => {
      await queueManager.initialize('https://example.com/docs', '/docs');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        // Filter some URLs
        transformFn({ url: 'https://example.com/blog', uniqueKey: 'a' } as Parameters<typeof transformFn>[0]);
        transformFn({ url: 'https://example.com/about', uniqueKey: 'b' } as Parameters<typeof transformFn>[0]);
      }

      expect(queueManager.getFilteredByPathCount()).toBe(2);
    });

    it('should strip hash from initial URL', async () => {
      await queueManager.initialize('https://example.com/docs#intro');

      expect(mockRequestQueue.addRequest).toHaveBeenCalledWith({
        url: 'https://example.com/docs',
        uniqueKey: '/docs',
      });
    });

    it('should allow subpaths when pathPrefix has a trailing slash', async () => {
      await queueManager.initialize('https://example.com/docs/', '/docs/');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        // Subpaths must not be filtered out due to double-slash bug
        const subpath = transformFn({
          url: 'https://example.com/docs/intro',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(subpath).not.toBe(false);

        // Deeper subpaths should also be allowed
        const deepSubpath = transformFn({
          url: 'https://example.com/docs/guides/getting-started',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(deepSubpath).not.toBe(false);

        // The root path itself should match
        const rootPath = transformFn({
          url: 'https://example.com/docs/',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(rootPath).not.toBe(false);

        // Unrelated paths must still be filtered
        const outside = transformFn({
          url: 'https://example.com/blog/post',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(outside).toBe(false);
      }
    });
  });

  describe('hostname filtering', () => {
    it.each([
      ['https://example.com/docs', 'https://example.com:8443/admin', false],
      ['http://example.com:3000/docs', 'http://example.com:3000/guide', true],
      ['http://example.com:3000/docs', 'http://example.com/guide', false],
    ])('crawling %s, a link to %s is followed: %s', async (startUrl, link, followed) => {
      await queueManager.initialize(startUrl);
      const enqueueLinks = vi.fn().mockResolvedValue({ addedRequests: [] });

      await queueManager.handleQueueAndLinks(enqueueLinks, mockRule);

      expect(Boolean(enqueueLinks.mock.calls[0][0].transformRequestFunction({ url: link }))).toBe(followed);
    });

    const mockRule: SiteDetectionRule = {
      type: 'default',
      extractor: { extractContent: vi.fn() },
      detect: vi.fn().mockResolvedValue(true),
    };

    it('should allow URLs with exact hostname match', async () => {
      await queueManager.initialize('https://docs.example.com/api');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        const result = transformFn({
          url: 'https://docs.example.com/other',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(result).not.toBe(false);
      }
    });

    it('should allow URLs with subdomain of starting hostname', async () => {
      await queueManager.initialize('https://docs.example.com/api');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        // api.docs.example.com is a subdomain of docs.example.com - should be allowed
        const result = transformFn({
          url: 'https://api.docs.example.com/endpoint',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(result).not.toBe(false);
      }
    });

    it('should filter URLs with sibling subdomain', async () => {
      await queueManager.initialize('https://docs.example.com/api');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        // python.example.com is a sibling subdomain, not a subdomain of docs.example.com
        const result = transformFn({
          url: 'https://python.example.com/guide',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(result).toBe(false);
      }
    });

    it('should filter URLs with parent domain', async () => {
      await queueManager.initialize('https://docs.example.com/api');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        // example.com is the parent domain of docs.example.com
        const result = transformFn({
          url: 'https://example.com/home',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(result).toBe(false);
      }
    });

    it('should track filtered hostname count', async () => {
      await queueManager.initialize('https://docs.example.com/api');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        // Filter some URLs with wrong hostnames
        transformFn({ url: 'https://python.example.com/a', uniqueKey: 'a' } as Parameters<typeof transformFn>[0]);
        transformFn({ url: 'https://other.example.com/b', uniqueKey: 'b' } as Parameters<typeof transformFn>[0]);
      }

      expect(queueManager.getFilteredByHostnameCount()).toBe(2);
    });

    it('should handle case-insensitive hostname matching', async () => {
      await queueManager.initialize('https://Docs.Example.Com/api');

      let capturedOptions: EnqueueLinksOptions | null = null;
      const mockEnqueueLinks = vi.fn().mockImplementation((options: EnqueueLinksOptions) => {
        capturedOptions = options;
        return Promise.resolve({ addedRequests: [] });
      });

      await queueManager.handleQueueAndLinks(mockEnqueueLinks, mockRule);

      const transformFn = capturedOptions!.transformRequestFunction;
      if (transformFn) {
        const result = transformFn({
          url: 'https://docs.example.com/other',
          uniqueKey: 'original',
        } as Parameters<typeof transformFn>[0]);
        expect(result).not.toBe(false);
      }
    });
  });

  describe('addResult and drainResults', () => {
    beforeEach(async () => {
      await queueManager.initialize('https://example.com');
    });

    it('should return the results added since the last drain, in crawl order', () => {
      const first: CrawlResult = {
        url: 'https://example.com/first',
        path: '/first',
        content: 'First',
        contentFormat: 'text',
        title: 'First Page',
      };
      const second: CrawlResult = { ...first, url: 'https://example.com/second', path: '/second', title: 'Second Page' };

      queueManager.addResult(first);
      queueManager.addResult(second);

      expect(queueManager.drainResults()).toEqual([first, second]);
    });

    it('should return empty array when no results', () => {
      expect(queueManager.drainResults()).toHaveLength(0);
    });

    it('should clear results after draining', () => {
      queueManager.addResult({
        url: 'https://example.com/page',
        path: '/page',
        content: 'Test',
        contentFormat: 'text',
        title: 'Test',
      });

      queueManager.drainResults();

      expect(queueManager.drainResults()).toHaveLength(0);
    });
  });

  describe('getRequestQueue', () => {
    it('should return null before initialization', () => {
      expect(queueManager.getRequestQueue()).toBeNull();
    });

    it('should return request queue after initialization', async () => {
      await queueManager.initialize('https://example.com');

      expect(queueManager.getRequestQueue()).toBe(mockRequestQueue);
    });
  });

  describe('addSeedUrls', () => {
    beforeEach(async () => {
      await queueManager.initialize('https://example.com/docs');
      mockRequestQueue.addRequest.mockClear();
    });

    it('should add valid URLs to the queue', async () => {
      const added = await queueManager.addSeedUrls(['https://example.com/docs/page1/', 'https://example.com/docs/page2/']);

      expect(added).toBe(2);
      expect(mockRequestQueue.addRequest).toHaveBeenCalledTimes(2);
      expect(mockRequestQueue.addRequest).toHaveBeenCalledWith(
        { url: 'https://example.com/docs/page1/', uniqueKey: '/docs/page1/' },
        { forefront: false }
      );
    });

    it('should filter URLs with different hostname', async () => {
      const added = await queueManager.addSeedUrls(['https://example.com/docs/page1/', 'https://other.com/docs/page2/']);

      expect(added).toBe(1);
      expect(mockRequestQueue.addRequest).toHaveBeenCalledTimes(1);
    });

    it('should filter URLs outside path prefix', async () => {
      await queueManager.initialize('https://example.com/docs', '/docs');
      mockRequestQueue.addRequest.mockClear();

      const added = await queueManager.addSeedUrls(['https://example.com/docs/page1/', 'https://example.com/blog/post1/']);

      expect(added).toBe(1);
    });

    it('should allow subpaths when pathPrefix has a trailing slash', async () => {
      await queueManager.initialize('https://example.com/docs/', '/docs/');
      mockRequestQueue.addRequest.mockClear();

      const added = await queueManager.addSeedUrls([
        'https://example.com/docs/intro',
        'https://example.com/docs/guides/getting-started',
        'https://example.com/blog/post1',
      ]);

      expect(added).toBe(2);
    });

    it('should return 0 when queue is not initialized', async () => {
      const freshManager = new QueueManager();
      const added = await freshManager.addSeedUrls(['https://example.com/page']);

      expect(added).toBe(0);
    });

    it('should skip invalid URLs', async () => {
      const added = await queueManager.addSeedUrls(['not-a-url', 'https://example.com/docs/valid/']);

      expect(added).toBe(1);
    });
  });

  describe('seedFromLlmsTxt', () => {
    beforeEach(async () => {
      await queueManager.initialize('https://example.com/docs');
      mockRequestQueue.addRequest.mockClear();
    });

    it('should seed URLs from llms.txt discovery', async () => {
      mockDiscoverUrls.mockResolvedValueOnce([
        'https://example.com/docs/page1/',
        'https://example.com/docs/page2/',
        'https://example.com/docs/page3/',
      ]);

      const added = await queueManager.seedFromLlmsTxt('https://example.com/docs');

      expect(mockDiscoverUrls).toHaveBeenCalledWith('https://example.com/docs');
      expect(added).toBe(3);
    });

    it('should return 0 when no llms.txt exists', async () => {
      mockDiscoverUrls.mockResolvedValueOnce([]);

      const added = await queueManager.seedFromLlmsTxt('https://example.com/docs');

      expect(added).toBe(0);
    });
  });

  describe('cleanup', () => {
    it('should clear results and drop queue', async () => {
      await queueManager.initialize('https://example.com');

      queueManager.addResult({
        url: 'https://example.com/page',
        path: '/page',
        content: 'Test',
        contentFormat: 'text',
        title: 'Test',
      });

      await queueManager.cleanup();

      expect(mockRequestQueue.drop).toHaveBeenCalled();
      expect(queueManager.getRequestQueue()).toBeNull();

      // Results should be cleared
      expect(queueManager.drainResults()).toHaveLength(0);
    });

    it('should handle cleanup errors gracefully', async () => {
      await queueManager.initialize('https://example.com');

      mockRequestQueue.drop.mockRejectedValueOnce(new Error('Drop failed'));

      // Should not throw
      await expect(queueManager.cleanup()).resolves.toBeUndefined();
    });
  });
});
