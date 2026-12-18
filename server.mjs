import { createServer } from 'node:http';
import './server/env.mjs';
import { handler } from './server/api.mjs';

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';
const server = createServer((req, res) => handler(req, res));
server.requestTimeout = 300_000;
server.headersTimeout = 65_000;
server.keepAliveTimeout = 5_000;
server.listen(port, host, () => {
  process.stdout.write(`Plumbline listening on http://${host}:${port}\n`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
