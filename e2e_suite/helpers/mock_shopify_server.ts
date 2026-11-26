import * as http from 'http';
import { ShopifyProductsResponse } from '../fixtures/shopify_feeds';

export type MockRouteBehavior =
  | { type: 'json'; status?: number; body: ShopifyProductsResponse | unknown; delayMs?: number }
  | { type: 'paginated'; pages: Record<number, ShopifyProductsResponse>; delayMs?: number }
  | { type: 'raw'; status: number; contentType: string; body: string; headers?: Record<string, string>; delayMs?: number }
  | { type: 'sequence'; steps: Array<MockRouteBehavior> };

export interface MockShopifyServerHandle {
  baseUrl: string;
  port: number;
  requestLog: Array<{ method: string; url: string; page: number | null; limit: number | null }>;
  setBehavior: (behavior: MockRouteBehavior) => void;
  close: () => Promise<void>;
}

export async function startMockShopifyServer(
  initialBehavior: MockRouteBehavior
): Promise<MockShopifyServerHandle> {
  let behavior = initialBehavior;
  let seqIndex = 0;
  const requestLog: MockShopifyServerHandle['requestLog'] = [];

  const handleBehavior = async (
    current: MockRouteBehavior,
    urlObj: URL,
    res: http.ServerResponse
  ): Promise<void> => {
    if (current.type === 'sequence') {
      const idx = Math.min(seqIndex, current.steps.length - 1);
      seqIndex++;
      await handleBehavior(current.steps[idx], urlObj, res);
      return;
    }

    const delayMs = current.delayMs ?? 0;
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    if (res.writableEnded || res.destroyed) return;

    if (current.type === 'paginated') {
      const pageParam = Number(urlObj.searchParams.get('page') || '1');
      const payload = current.pages[pageParam] ?? { products: [] };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
      return;
    }

    if (current.type === 'json') {
      res.writeHead(current.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(current.body));
      return;
    }

    if (current.type === 'raw') {
      res.writeHead(current.status, {
        'Content-Type': current.contentType,
        ...(current.headers ?? {}),
      });
      res.end(current.body);
      return;
    }
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = req.url || '/';
    const urlObj = new URL(reqUrl, 'http://127.0.0.1');
    const pageRaw = urlObj.searchParams.get('page');
    const limitRaw = urlObj.searchParams.get('limit');
    requestLog.push({
      method: req.method || 'GET',
      url: reqUrl,
      page: pageRaw ? Number(pageRaw) : null,
      limit: limitRaw ? Number(limitRaw) : null,
    });

    if (urlObj.pathname !== '/products.json') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    try {
      await handleBehavior(behavior, urlObj, res);
    } catch {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Mock server error');
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock Shopify server');
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    requestLog,
    setBehavior: (next: MockRouteBehavior) => {
      seqIndex = 0;
      behavior = next;
    },
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}
