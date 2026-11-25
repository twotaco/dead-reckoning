import { chromium } from 'playwright';
import type { Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SAVED_SESSION = '/home/ec2-user/animates-session.json';
const SCREENSHOTS_DIR = path.join(__dirname, '../src/assets/screenshots');
const VIEWPORT = { width: 1440, height: 900 };
const BASE_URL = 'https://animates.world';

const FIXED_PAGES = [
  { url: `${BASE_URL}/`, name: 'homepage' },
  { url: `${BASE_URL}/sign-in`, name: 'sign-in' },
  { url: `${BASE_URL}/my-worlds`, name: 'my-worlds' },
  { url: `${BASE_URL}/registry`, name: 'registry' },
  { url: `${BASE_URL}/worlds/cottage#channel`, name: 'world-channel' },
  { url: `${BASE_URL}/worlds/cottage#crew`, name: 'world-crew' },
  { url: `${BASE_URL}/worlds/cottage#episodes`, name: 'world-episodes' },
  { url: `${BASE_URL}/worlds/cottage#access`, name: 'world-access' },
  { url: `${BASE_URL}/worlds/cottage#settings`, name: 'world-settings' },
];

const DEVICE_TABS = ['#test', '#can-do', '#activity', '#setup'];

async function capture(page: Page, name: string): Promise<void> {
  const outPath = (suffix: string) => path.join(SCREENSHOTS_DIR, `${name}-${suffix}.png`);

  await page.evaluate(() => localStorage.setItem('animates.kiroween', 'off'));
  try {
    await page.waitForLoadState('networkidle');
  } catch {
    await page.waitForTimeout(1500);
  }
  await page.screenshot({ path: outPath('light') });

  await page.evaluate(() => localStorage.setItem('animates.kiroween', 'on'));
  await page.reload();
  try {
    await page.waitForLoadState('networkidle');
  } catch {
    await page.waitForTimeout(1500);
  }
  await page.screenshot({ path: outPath('dark') });
}

function isSignInPage(url: string, content: string): boolean {
  return url.includes('/sign-in') || content.includes('name="email"') || content.includes('type="password"');
}

async function main(): Promise<void> {
  if (!fs.existsSync(SAVED_SESSION)) {
    console.error(
      `No saved sign-in found. Place a fresh animates-session.json at ${SAVED_SESSION} and try again.`
    );
    process.exit(1);
  }

  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    storageState: SAVED_SESSION,
    viewport: VIEWPORT,
  });
  const page = await context.newPage();

  // Sign-in check
  await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
  const content = await page.content();
  if (isSignInPage(page.url(), content)) {
    console.error(
      'The saved sign-in has expired. Place a fresh animates-session.json at /home/ec2-user/animates-session.json and try again.'
    );
    await browser.close();
    process.exit(1);
  }

  // Fixed pages
  for (const { url, name } of FIXED_PAGES) {
    console.log(`Capturing ${name}...`);
    await page.goto(url, { waitUntil: 'networkidle' });
    await capture(page, name);
  }

  // Device pages from #crew tab
  console.log('Collecting device links from crew tab...');
  await page.goto(`${BASE_URL}/worlds/cottage#crew`, { waitUntil: 'networkidle' });

  const deviceHrefs: string[] = await page.evaluate(() => {
    const links = Array.from(document.querySelectorAll('a[href*="/worlds/cottage/"]'));
    return links.map((a) => (a as HTMLAnchorElement).href);
  });

  const seen = new Set<string>();
  const deviceUrls: string[] = [];
  for (const href of deviceHrefs) {
    const base = href.split('#')[0];
    if (!seen.has(base)) {
      seen.add(base);
      deviceUrls.push(base);
    }
  }

  for (const deviceUrl of deviceUrls) {
    const segment = deviceUrl.split('/').filter(Boolean).pop() ?? 'device';
    console.log(`Capturing device ${segment}...`);

    for (const tab of DEVICE_TABS) {
      const tabName = tab.replace('#', '');
      const name = `device-${segment}-${tabName}`;
      console.log(`  tab ${tabName}`);
      await page.goto(`${deviceUrl}${tab}`, { waitUntil: 'networkidle' });
      const tabContent = await page.content();
      if (tabContent.length < 500) {
        console.log(`  Warning: tab ${tabName} on device ${segment} appears empty; capturing anyway.`);
      }
      await capture(page, name);
    }
  }

  await context.storageState({ path: SAVED_SESSION });
  await browser.close();
  console.log('Done. Screenshots saved to', SCREENSHOTS_DIR);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
