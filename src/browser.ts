import 'dotenv/config';
import Browserbase from '@browserbasehq/sdk';
import { chromium, Browser, Page } from 'playwright-core';
import fs from 'fs';

const AUTH_STATE_PATH = 'auth.json';

export type BrowserSession = {
  browser: Browser;
  page: Page;
  sessionId: string;
};

/**
 * Creates a managed Browserbase remote browser session.
 *
 * On first run (no auth.json present) the caller is expected to log in and then
 * call `saveAuthState(page)` so that subsequent runs skip the login form.
 */
export async function createSession(): Promise<BrowserSession> {
  const apiKey = process.env.BROWSERBASE_API_KEY;
  const projectId = process.env.BROWSERBASE_PROJECT_ID;

  if (!apiKey || !projectId) {
    throw new Error(
      'Missing BROWSERBASE_API_KEY or BROWSERBASE_PROJECT_ID in environment'
    );
  }

  const bb = new Browserbase({ apiKey });

  const session = await bb.sessions.create({ projectId });
  const sessionId = session.id;

  console.log(`[browser] Browserbase session created: ${sessionId}`);

  // Connect Playwright to the remote CDP endpoint
  const browser = await chromium.connectOverCDP(session.connectUrl);

  // Reuse saved auth state if available (avoids re-entering credentials daily)
  let context;
  if (fs.existsSync(AUTH_STATE_PATH)) {
    console.log('[browser] Loading saved auth state from auth.json');
    context = await browser.newContext({ storageState: AUTH_STATE_PATH });
  } else {
    console.log('[browser] No saved auth state found — will perform fresh login');
    context = await browser.newContext();
  }

  const page = await context.newPage();

  return { browser, page, sessionId };
}

/**
 * Persists the current browser context's cookies and localStorage to auth.json
 * so that the next run can skip the login form.
 */
export async function saveAuthState(page: Page): Promise<void> {
  await page.context().storageState({ path: AUTH_STATE_PATH });
  console.log('[browser] Auth state saved to auth.json');
}

/**
 * Gracefully releases the Browserbase session and closes the browser.
 */
export async function closeSession(
  sessionId: string,
  browser: Browser
): Promise<void> {
  const apiKey = process.env.BROWSERBASE_API_KEY!;
  const bb = new Browserbase({ apiKey });

  try {
    await bb.sessions.update(sessionId, { status: 'REQUEST_RELEASE' });
    console.log(`[browser] Session ${sessionId} released`);
  } catch (err) {
    console.warn('[browser] Failed to release session (may already be closed):', err);
  }

  await browser.close();
  console.log('[browser] Browser closed');
}
