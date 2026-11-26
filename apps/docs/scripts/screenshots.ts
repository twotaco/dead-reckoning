import { chromium } from 'playwright';
import type { Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// The owner's saved sign-in, outside the repository. Never print or commit it.
const SAVED_SESSION = '/home/ec2-user/animates-session.json';
const SCREENSHOTS_DIR = path.join(__dirname, '../src/assets/screenshots');
const VIEWPORT = { width: 1440, height: 900 };
const BASE_URL = 'https://animates.world';
// The only World this script opens. The saved sign-in can open the owner's other Worlds too.
const WORLD = `${BASE_URL}/worlds/cottage`;
const KIROWEEN_KEY = 'animates.kiroween';
// Time for the page to draw after the network settles.
const SETTLE_MS = 1500;

// Public pages, captured signed out: they look as a new visitor sees them and show no account details.
const PUBLIC_PAGES = [
  { url: `${BASE_URL}/`, name: 'homepage' },
  { url: `${BASE_URL}/sign-in`, name: 'sign-in' },
  { url: `${BASE_URL}/registry`, name: 'registry' },
];

// Owner pages, captured with the saved sign-in.
const FIXED_PAGES = [
  { url: `${BASE_URL}/my-worlds`, name: 'my-worlds' },
  { url: `${WORLD}#channel`, name: 'world-channel' },
  { url: `${WORLD}#crew`, name: 'world-crew' },
  { url: `${WORLD}#episodes`, name: 'world-episodes' },
  { url: `${WORLD}#access`, name: 'world-access' },
  { url: `${WORLD}#settings`, name: 'world-settings' },
];

const DEVICE_TABS = ['test', 'can-do', 'activity', 'setup'];

/** Opens a page fresh in the given look. The look is read only when a page loads, so it is set first, then the page is loaded again. */
async function open(page: Page, url: string, look: 'off' | 'on'): Promise<void> {
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [KIROWEEN_KEY, look]);
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(SETTLE_MS);
}

/** Captures one page in the light look and in the dark Kiroween look. Only looks: it never presses, types or changes anything. */
async function capture(page: Page, url: string, name: string): Promise<void> {
  console.log(`Capturing ${name}...`);
  await open(page, url, 'off');
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `${name}-light.png`) });
  await open(page, url, 'on');
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `${name}-dark.png`) });
}

async function main(): Promise<void> {
  if (!fs.existsSync(SAVED_SESSION)) {
    console.error(`No saved sign-in found. Place a fresh animates-session.json at ${SAVED_SESSION} and try again.`);
    process.exit(1);
  }
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });

  // A separate context with no sign-in at all, so it never touches the saved one.
  const visitor = await browser.newContext({ viewport: VIEWPORT });
  const visitorPage = await visitor.newPage();
  await visitorPage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
  for (const { url, name } of PUBLIC_PAGES) {
    await capture(visitorPage, url, name);
  }
  await visitor.close();

  // One context for the whole run: the sign-in refreshes itself, and a second copy of the old one would stop working.
  const context = await browser.newContext({ storageState: SAVED_SESSION, viewport: VIEWPORT });
  let failed = false;
  try {
    const page = await context.newPage();

    // My worlds needs a sign-in, so it shows whether the saved one still works. The public homepage cannot.
    await page.goto(`${BASE_URL}/my-worlds`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(SETTLE_MS);
    const signedIn = await page.getByText('Sign out', { exact: false }).count();
    if (page.url().includes('/sign-in') || signedIn === 0) {
      console.error(`The saved sign-in has expired. Place a fresh animates-session.json at ${SAVED_SESSION} and try again.`);
      failed = true;
      return;
    }

    for (const { url, name } of FIXED_PAGES) {
      await capture(page, url, name);
    }

    // Each device of the World, from the links on its Mates & devices tab.
    await open(page, `${WORLD}#crew`, 'off');
    const hrefs: string[] = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a[href*="/worlds/cottage/devices/"]')).map((a) => (a as HTMLAnchorElement).href),
    );
    const devices = [...new Set(hrefs.map((href) => href.split('#')[0]!))];
    if (devices.length === 0) console.log('The World has no devices yet; no device pages captured.');
    for (const device of devices) {
      const id = device.split('/').filter(Boolean).pop() ?? 'device';
      for (const tab of DEVICE_TABS) {
        await capture(page, `${device}#${tab}`, `device-${id}-${tab}`);
      }
    }
    console.log('Done. Screenshots saved to', SCREENSHOTS_DIR);
  } finally {
    // Always keep the refreshed sign-in, even when a capture failed part way.
    await context.storageState({ path: SAVED_SESSION });
    await browser.close();
    if (failed) process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
