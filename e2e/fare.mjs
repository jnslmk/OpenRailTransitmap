import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const planner = fileURLToPath(new URL('./planner.mjs', import.meta.url));

// Playwright supplies every fare response. Vite still needs an endpoint
// configured so the app takes the automatic quote path.
process.env.VITE_RAIL_FARE_QUOTES_URL = '/fare-quotes';
const server = await createServer({
  root,
  server: { host: '127.0.0.1', port: 0 },
});
try {
  await server.listen();
  const [url] = server.resolvedUrls.local;
  const test = spawn(
    process.execPath,
    [planner, '--url', url, '--journey-only', '--grep', '^automatic fare comparison'],
    { stdio: 'inherit' },
  );
  const [code] = await once(test, 'exit');
  process.exitCode = code ?? 1;
} finally {
  await server.close();
}
