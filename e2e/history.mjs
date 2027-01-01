import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const worker = await readFile(new URL('../public/sw.js', import.meta.url));
const offline = await readFile(new URL('../public/offline.html', import.meta.url));
const base = '/OpenRailTransitmap/';
let release = 'old';
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const send = (type, body, cache = 'no-store', status = 200) =>
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': cache }).end(body);

  if (path === base) {
    // Pages can keep the document fresh after its bundle has left the cache.
    send(
      'text/html',
      `<!doctype html><body><script type="module" src="./${release}.js"></script>
        <script>
          navigator.serviceWorker.register('./sw.js');
          navigator.serviceWorker.ready.then(() => document.body.dataset.workerReady = 'true');
        </script></body>`,
      'max-age=600',
    );
  } else if (path === base + release + '.js') {
    send('text/javascript', `document.body.append('Map from the ${release} release');`);
  } else if (path === base + 'sw.js') {
    send('text/javascript', worker);
  } else if (path === base + 'offline.html') {
    send('text/html', offline);
  } else if (path === '/away') {
    send('text/html', '<a href="#">Away</a>');
  } else {
    send('text/plain', 'Missing', 'no-store', 404);
  }
});

const browser = await chromium.launch({
  args: ['--disable-back-forward-cache'],
  ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}),
});
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = `${origin}${base}?tab=explore&to=at-Hamburg%7E53.55270%7E10.00756%7EHamburg+Hauptbahnhof#12.00/53.5527/9.9801`;
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(url);
  await page.getByText('Map from the old release').waitFor();
  await page.locator('body[data-worker-ready]').waitFor({ timeout: 5000 });
  await page.goto(origin + '/away');

  release = 'new';
  await page.goBack();
  await page.getByText('Map from the new release').waitFor({ timeout: 5000 });
  assert.equal(page.url(), url);
  assert.ok(await page.evaluate(() => navigator.serviceWorker.controller !== null));

  await context.setOffline(true);
  await page.reload();
  await page.getByRole('heading', { name: 'You’re offline' }).waitFor({ timeout: 5000 });
  console.log('Back restores the current release and the offline fallback still works.');
} finally {
  await browser.close();
  server.close();
}
