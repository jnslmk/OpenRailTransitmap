import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';

const packageName = 'maps.everyline.offline';
const origin = 'https://appassets.androidplatform.net';
const artifacts = process.env.EVERYLINE_ARTIFACTS ?? '.codex-tmp/android-e2e';
const apk = process.argv[2] ?? 'android/app/build/outputs/apk/debug/app-debug.apk';
const useInstalled = process.env.EVERYLINE_USE_INSTALLED === '1';
assert(
  process.env.ANDROID_SERIAL?.startsWith('emulator-'),
  'Set ANDROID_SERIAL to a dedicated emulator',
);
const adb = (...args) =>
  execFileSync(process.env.ADB ?? 'adb', args, {
    encoding: 'utf8',
    timeout: 240_000,
  }).trim();
const shell = (...args) => adb('shell', ...args);
const screenshot = (name) => {
  writeFileSync(
    `${artifacts}/${name}.png`,
    execFileSync(process.env.ADB ?? 'adb', ['exec-out', 'screencap', '-p'], {
      maxBuffer: 16 * 1024 * 1024,
      timeout: 30_000,
    }),
  );
};

async function until(description, probe) {
  const end = performance.now() + 240_000;
  do {
    const result = await probe();
    if (result) return result;
    await delay(350);
  } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${description}`);
}

async function connect() {
  const forwards = new Map();
  let sawApp = false;
  function removeForwards() {
    for (const local of forwards.values()) adb('forward', '--remove', `tcp:${local}`);
  }
  try {
    const page = await until('WebView DevTools', async () => {
      const pids = shell(`pidof ${packageName} || true`).match(/\d+/g) ?? [];
      if (sawApp && !pids.length) throw new Error('Android app exited before WebView connected');
      sawApp ||= pids.length > 0;
      for (const pid of pids) {
        let local = forwards.get(pid);
        if (!local) {
          local = adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`);
          forwards.set(pid, local);
        }
        try {
          const response = await fetch(`http://127.0.0.1:${local}/json/list`, {
            signal: AbortSignal.timeout(2000),
          });
          const target = (await response.json()).find((target) => target.url.startsWith(origin));
          if (target) return target;
        } catch {
          // A sandboxed process can share the package name and expose no debugger.
        }
      }
      return null;
    });
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    const pending = new Map();
    const external = new Set();
    const exceptions = [];
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        console.error(
          'WebView:',
          ...message.params.args.map((arg) => arg.description ?? arg.value),
        );
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params.exceptionDetails;
        exceptions.push(details.exception?.description ?? details.text);
      }
      if (message.method === 'Network.requestWillBeSent') {
        const url = message.params.request.url;
        if (/^https?:/.test(url) && new URL(url).origin !== origin) external.add(url);
      }
      const resolve = pending.get(message.id);
      if (resolve) {
        pending.delete(message.id);
        resolve(message);
      }
    });
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
      setTimeout(() => reject(new Error('WebView socket did not open')), 10_000).unref();
    });
    let nextId = 0;
    async function send(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`DevTools timed out: ${method}`));
        }, 90_000);
        pending.set(id, (message) => {
          clearTimeout(timer);
          if (message.error) reject(new Error(message.error.message));
          else resolve(message.result);
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    await send('Runtime.enable');
    await send('Network.enable');
    return {
      external,
      async evaluate(expression) {
        assert.equal(exceptions.length, 0, exceptions[0]);
        const result = await send('Runtime.evaluate', {
          expression,
          returnByValue: true,
          awaitPromise: true,
        });
        assert(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
        return result.result.value;
      },
      async tap(selector) {
        const point = await this.evaluate(`(() => {
          const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        })()`);
        for (const [type, touchPoints] of [
          ['touchStart', [point]],
          ['touchEnd', []],
        ]) {
          await send('Input.dispatchTouchEvent', { type, touchPoints });
        }
      },
      close() {
        socket.close();
        removeForwards();
      },
    };
  } catch (error) {
    removeForwards();
    throw error;
  }
}

async function waitForMap(page) {
  await until('rendered routes and station index', () =>
    page.evaluate(`(() => {
    const status = document.querySelector('#status');
    if (status?.dataset.error) throw new Error(status.textContent);
    return status?.dataset.mapReady === 'true' && !document.querySelector('#station-search').disabled;
  })()`),
  );
}

mkdirSync(artifacts, { recursive: true });
console.log(
  'Device',
  shell('getprop', 'ro.product.model'),
  'Android',
  shell('getprop', 'ro.build.version.release'),
);
console.log(
  shell('dumpsys', 'webviewupdate')
    .split('\n')
    .find((line) => line.includes('Current WebView package')),
);
if (useInstalled) {
  assert.match(shell('pm', 'path', packageName), /^package:/);
} else {
  assert.match(adb('install', '--no-streaming', '-r', apk), /Success/);
}
assert(!shell('dumpsys', 'package', packageName).includes('android.permission.INTERNET'));
assert.match(shell('pm', 'clear', packageName), /Success/);
shell('cmd', 'connectivity', 'airplane-mode', 'enable');
shell('svc', 'wifi', 'disable');
const hasTelephony = shell('service', 'check', 'phone') === 'Service phone: found';
if (hasTelephony) shell('svc', 'data', 'disable');
await until(
  'airplane mode with no default network',
  () =>
    shell('settings', 'get', 'global', 'airplane_mode_on') === '1' &&
    shell('settings', 'get', 'global', 'wifi_on') === '0' &&
    /Active default network: (none|invalid)/i.test(shell('dumpsys', 'connectivity')),
);
console.log('PASS installed APK, cleared app data, and radios off before launch');
shell('svc', 'power', 'stayon', 'true');
shell('input', 'keyevent', 'KEYCODE_WAKEUP');
shell('wm', 'dismiss-keyguard');
shell('input', 'keyevent', 'KEYCODE_HOME');
await delay(600);
screenshot('before-launch');
const started = performance.now();
shell('am', 'start', '-W', '-n', `${packageName}/.MainActivity`);
let page;
try {
  page = await connect();
  await waitForMap(page);
  assert.equal(
    await page.evaluate("getComputedStyle(document.querySelector('#bike-panel')).display"),
    'none',
  );
  console.log(
    `PASS fresh offline launch and rendered rail (${Math.round(performance.now() - started)} ms wall clock)`,
  );
  await until('rendered rail junctions', () =>
    page.evaluate("document.querySelector('#status').dataset.junctionsReady === 'true'"),
  );
  console.log('PASS rendered rail junction connectors');
  screenshot('offline-map');
  assert.deepEqual(
    await page.evaluate(`Promise.all([[0, 7], [7, 1], [0, 0], [999999999, 1]].map(
    async ([offset, length]) => {
      const reply = await fetch('./tiles/rail.pmtiles?offset=' + offset + '&length=' + length);
      return reply.ok ? new TextDecoder().decode(await reply.arrayBuffer()) : reply.status;
    }
  ))`),
    ['PMTiles', '\x03', 400, 416],
  );
  assert.equal(
    await page.evaluate(`(async () => {
    const controller = new AbortController();
    const response = fetch('./tiles/rail.pmtiles?offset=0&length=8388608', {
      signal: controller.signal,
    });
    controller.abort();
    return response.then(() => 'completed', (error) => error.name);
  })()`),
    'AbortError',
  );
  console.log('PASS concurrent archive reads, invalid ranges, and fetch cancellation');

  await page.tap('#station-search');
  await until('Android keyboard', () => /mInputShown=true/.test(shell('dumpsys', 'input_method')));
  const searchStarted = performance.now();
  shell('input', 'text', 'Hamburg%sHauptbahnhof');
  await until('Hamburg station search result', () =>
    page.evaluate(
      "document.querySelector('#results button')?.textContent === 'Hamburg Hauptbahnhof'",
    ),
  );
  console.log(
    `PASS local station search (${Math.round(performance.now() - searchStarted)} ms wall clock)`,
  );
  await page.tap('#results button');
  await until('selected station, service list, and map pin', () =>
    page.evaluate(`(
    !document.querySelector('#selection').hidden &&
    document.querySelector('#station-name').textContent === 'Hamburg Hauptbahnhof' &&
    document.querySelector('#services').textContent.includes('ICE') &&
    !!document.querySelector('.maplibregl-marker')
  )`),
  );
  console.log('PASS station selection');
  await waitForMap(page);
  await until('rendered Hamburg junctions', () =>
    page.evaluate("document.querySelector('#status').dataset.junctionsReady === 'true'"),
  );
  if (process.env.EVERYLINE_EXPECT_BASEMAP === '1') {
    await until('rendered Hamburg offline basemap', () =>
      page.evaluate("document.querySelector('#status').dataset.basemapReady === 'true'"),
    );
    console.log('PASS rendered Hamburg basemap from bundled archive');
  }
  screenshot('station-selected');
  assert.deepEqual([...page.external], []);
  assert.deepEqual(
    await page.evaluate(`performance.getEntriesByType('resource')
    .map((entry) => entry.name).filter((url) => /^https?:/.test(url) && new URL(url).origin !== location.origin)`),
    [],
  );
} catch (error) {
  try {
    screenshot('failure');
  } catch (captureError) {
    console.error('Could not capture failure screenshot:', captureError.message);
  }
  throw error;
} finally {
  page?.close();
}

shell('am', 'force-stop', packageName);
assert.equal(shell('settings', 'get', 'global', 'airplane_mode_on'), '1');
shell('am', 'start', '-W', '-n', `${packageName}/.MainActivity`);
page = await connect();
try {
  await waitForMap(page);
  assert.equal(
    await page.evaluate("document.querySelector('#station-name').textContent"),
    'Hamburg Hauptbahnhof',
  );
  assert.equal(await page.evaluate("document.querySelector('#selection').hidden"), false);
  assert.deepEqual([...page.external], []);
  assert.deepEqual(
    await page.evaluate(`performance.getEntriesByType('resource')
    .map((entry) => entry.name).filter((url) => /^https?:/.test(url) && new URL(url).origin !== location.origin)`),
    [],
  );
  screenshot('after-restart');
  console.log('PASS offline process restart and restored selection');
  if (process.env.EVERYLINE_EXPECT_BASEMAP === '1') {
    await page.tap('#station-search');
    await until('Android keyboard', () =>
      /mInputShown=true/.test(shell('dumpsys', 'input_method')),
    );
    // adb's text input handles ASCII; this substring still matches Gänsemarkt.
    shell('input', 'text', 'nsemarkt');
    await until('Gänsemarkt station search result', () =>
      page.evaluate(
        "document.querySelector('#results button')?.textContent === 'Gänsemarkt (Oper)'",
      ),
    );
    await page.tap('#results button');
    await until('Gänsemarkt map with junctions and basemap', () =>
      page.evaluate(`(() => {
        const { junctionsReady, basemapReady } = document.querySelector('#status').dataset;
        return junctionsReady === 'true' && basemapReady === 'true' &&
          document.querySelector('#station-name').textContent === 'Gänsemarkt (Oper)';
      })()`),
    );
    screenshot('gaensemarkt');
    assert.deepEqual([...page.external], []);
    console.log('PASS rendered rail and basemap at Gänsemarkt (Oper)');
  }
  console.log('PASS no external requests observed');
} finally {
  page.close();
}
