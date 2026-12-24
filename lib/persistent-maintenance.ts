import { createServer } from 'node:http';

/** An explicit first-placement mode: no DB, account, upload or application endpoints. */
export function createPersistentMaintenanceServer() {
  return createServer((request, response) => {
    const ready = (request.method === 'GET' || request.method === 'HEAD') && request.url === '/healthz';
    response.writeHead(ready ? 200 : 503, { 'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
    response.end(request.method === 'HEAD' ? undefined : ready ? 'ready-for-initial-placement\n' : 'ただいま準備中です。しばらくしてから開いてください。\n');
  });
}
