import { RequestQueue, EnqueueLinksOptions, EnqueueStrategy } from 'crawlee';
import { generateCrawlStorageId, isPathAllowed } from '../util/docs.js';
import { CrawlResult } from '../types.js';
import { SiteDetectionRule } from './site-rules.js';
import { logger } from '../util/logger.js';
import { redactUrlSecrets } from '../util/security.js';
import { discoverUrlsFromLlmsTxt } from './llms-txt.js';

export class QueueManager {
  private requestQueue: RequestQueue | null = null;
  private results: CrawlResult[] = [];
  /** Optional path prefix to restrict crawling to URLs under this path */
  private pathPrefix: string = '';
  /** The allowed hostname - only URLs with this exact hostname (or its subdomains) are allowed */
  private allowedHostname: string = '';
  /** The port of the start URL - links to other ports of the same host are a different site */
  private allowedPort: string = '';
  /** Count of URLs filtered due to path prefix mismatch */
  private filteredByPathCount: number = 0;
  /** Count of URLs filtered due to hostname mismatch */
  private filteredByHostnameCount: number = 0;

  async initialize(url: string, pathPrefix?: string): Promise<void> {
    const parsedUrl = new URL(url);
    const storageId = generateCrawlStorageId(url);
    this.pathPrefix = pathPrefix || '';
    this.allowedHostname = parsedUrl.hostname.toLowerCase();
    this.allowedPort = parsedUrl.port;
    this.filteredByPathCount = 0;
    this.filteredByHostnameCount = 0;

    logger.info(`[QueueManager] Hostname restriction: only crawling URLs on ${this.allowedHostname} (and its subdomains)`);
    if (this.pathPrefix) {
      logger.info(`[QueueManager] Path restriction enabled: only crawling URLs under ${this.pathPrefix}`);
    }
    logger.debug(`[QueueManager] Using storage ID: ${storageId}`);

    // Initialize queue
    this.requestQueue = await RequestQueue.open(storageId);
    await this.requestQueue.drop();
    this.requestQueue = await RequestQueue.open(storageId);

    // Add initial request (strip any hash from URL)
    const cleanUrl = parsedUrl.origin + parsedUrl.pathname + parsedUrl.search;
    await this.requestQueue.addRequest({
      url: cleanUrl,
      uniqueKey: parsedUrl.pathname + parsedUrl.search,
    });
  }

  /**
   * Attempt to discover URLs from the site's llms.txt and add them to the queue.
   * This provides upfront URL discovery that bypasses bot-protection on link following.
   */
  async seedFromLlmsTxt(baseUrl: string): Promise<number> {
    const urls = await discoverUrlsFromLlmsTxt(baseUrl);
    if (urls.length === 0) {
      return 0;
    }

    return this.addSeedUrls(urls);
  }

  /**
   * Add a batch of URLs to the request queue as seeds.
   * Applies the same hostname and path prefix filters as enqueueLinks.
   */
  async addSeedUrls(urls: string[]): Promise<number> {
    if (!this.requestQueue) {
      logger.warn(`[QueueManager] Cannot add seed URLs: queue not initialized`);
      return 0;
    }

    let added = 0;
    for (const rawUrl of urls) {
      try {
        const parsed = new URL(rawUrl);

        if (!this.isHostnameAllowed(parsed.hostname)) {
          continue;
        }

        if (this.pathPrefix && !isPathAllowed(parsed.pathname, this.pathPrefix)) {
          continue;
        }

        const normalizedUrl = parsed.origin + parsed.pathname + parsed.search;
        const uniqueKey = parsed.pathname + parsed.search;

        await this.requestQueue.addRequest({ url: normalizedUrl, uniqueKey }, { forefront: false });
        added++;
      }
      catch {
        logger.debug(`[QueueManager] Skipping invalid seed URL: ${rawUrl}`);
      }
    }

    logger.info(`[QueueManager] Seeded ${added} URLs from llms.txt (${urls.length - added} filtered)`);
    return added;
  }

  getFilteredByPathCount(): number {
    return this.filteredByPathCount;
  }

  getFilteredByHostnameCount(): number {
    return this.filteredByHostnameCount;
  }

  /**
   * Check if a hostname matches the allowed hostname.
   * Allows exact match or subdomains of the allowed hostname.
   * Does NOT allow sibling subdomains or parent domains.
   *
   * @example
   * If allowedHostname is 'docs.example.com':
   * - 'docs.example.com' → true (exact match)
   * - 'api.docs.example.com' → true (subdomain)
   * - 'example.com' → false (parent domain)
   * - 'python.example.com' → false (sibling subdomain)
   */
  private isHostnameAllowed(hostname: string): boolean {
    const h = hostname.toLowerCase();
    const allowed = this.allowedHostname;

    // Exact match
    if (h === allowed) {
      return true;
    }

    // Subdomain of allowed hostname (e.g., api.docs.example.com when allowed is docs.example.com)
    if (h.endsWith('.' + allowed)) {
      return true;
    }

    return false;
  }

  async handleQueueAndLinks(
    enqueueLinks: (options: EnqueueLinksOptions) => Promise<{ addedRequests: { uniqueKey: string }[] }>,
    rule: SiteDetectionRule
  ): Promise<void> {
    const queueInfo = await this.requestQueue!.getInfo();
    if (queueInfo) {
      logger.debug('[QueueManager] Queue status:', {
        pendingCount: queueInfo.pendingRequestCount || 0,
        handledCount: queueInfo.handledRequestCount || 0,
        totalCount: queueInfo.totalRequestCount || 0,
      });
    }

    // Capture values for use in transform function closures
    const pathPrefix = this.pathPrefix;
    const allowedHostname = this.allowedHostname;
    const allowedPort = this.allowedPort;
    const isHostnameAllowed = this.isHostnameAllowed.bind(this);
    const incrementFilteredByPath = () => {
      this.filteredByPathCount++;
    };
    const incrementFilteredByHostname = () => {
      this.filteredByHostnameCount++;
    };

    const enqueueOptions: EnqueueLinksOptions = {
      strategy: 'same-domain' as EnqueueStrategy,
      transformRequestFunction(req) {
        const url = new URL(req.url);

        // Skip URLs with hash fragments (same-page anchors)
        // These point to sections within a page, not separate pages
        if (url.hash) {
          logger.debug(`[QueueManager] Skipping anchor link: ${req.url}`);
          return false;
        }

        // Skip URLs with different hostname (stricter than same-domain strategy)
        // This prevents crawling sibling subdomains (e.g., python.langchain.com when starting from docs.langchain.com)
        if (!isHostnameAllowed(url.hostname)) {
          logger.debug(`[QueueManager] Skipping URL with different hostname: ${url.hostname} (allowed: ${allowedHostname})`);
          incrementFilteredByHostname();
          return false;
        }

        // The same-domain strategy ignores ports
        if (url.port !== allowedPort) {
          logger.debug(`[QueueManager] Skipping URL on a different port: ${url.host}`);
          return false;
        }

        // Skip URLs outside the path prefix (if configured)
        // Use precise matching: /docs matches /docs and /docs/foo but NOT /documentation
        if (pathPrefix && !isPathAllowed(url.pathname, pathPrefix)) {
          logger.debug(`[QueueManager] Skipping URL outside path prefix: ${url.pathname} (prefix: ${pathPrefix})`);
          incrementFilteredByPath();
          return false;
        }

        // Return the request with a normalized URL (without hash) and unique key
        return {
          ...req,
          url: url.origin + url.pathname + url.search, // Strip hash from URL
          uniqueKey: url.pathname + url.search,
        };
      },
    };

    // Add site-specific link selectors if provided
    if (rule.linkSelectors?.length) {
      enqueueOptions.selector = rule.linkSelectors.join(', ');
    }

    const enqueueResult = await enqueueLinks(enqueueOptions);

    logger.debug('[QueueManager] Enqueued links:', {
      processedCount: enqueueResult.addedRequests.length,
      urls: enqueueResult.addedRequests.map((r) => redactUrlSecrets(r.uniqueKey)),
      ...(this.filteredByHostnameCount > 0 ? { filteredByHostname: this.filteredByHostnameCount } : {}),
      ...(this.pathPrefix ? { pathPrefix: this.pathPrefix, filteredByPath: this.filteredByPathCount } : {}),
    });
  }

  /** Hand over everything crawled since the last call, leaving the buffer empty. */
  drainResults(): CrawlResult[] {
    return this.results.splice(0);
  }

  addResult(result: CrawlResult): void {
    this.results.push(result);
  }

  getRequestQueue(): RequestQueue | null {
    return this.requestQueue;
  }

  async cleanup(): Promise<void> {
    this.results = [];
    if (this.requestQueue) {
      await this.requestQueue.drop().catch((err) => logger.error('Failed to drop request queue:', err));
      this.requestQueue = null;
    }
  }
}
