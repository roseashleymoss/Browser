import 'dotenv/config';
import { Page } from 'playwright-core';
import { Receipt } from './types';
import { saveAuthState } from './browser';
import fs from 'fs';
import path from 'path';

// ─── Selectors ────────────────────────────────────────────────────────────────
// TODO: Verify all selectors against the live Walnut EMR DOM before production use.
//       Run with `await page.pause()` in createSession() to open Playwright Inspector
//       and inspect the actual HTML. Prefer data-testid / aria-label over class names.

/** Top-level nav item that leads to the Billing / Receipts section */
const BILLING_NAV_SELECTOR = 'a[href*="billing"], a[href*="receipts"], nav a:has-text("Billing"), nav a:has-text("Receipts"), nav a:has-text("Payments")';

/** The receipts data table */
const RECEIPTS_TABLE_SELECTOR = 'table';

/** Individual receipt rows inside the table body */
const ROW_SELECTOR = 'tbody tr';

/** "Next page" button for pagination */
const NEXT_PAGE_SELECTOR = 'button[aria-label="Next page"], button:has-text("Next"), a:has-text("Next")';

/** Dashboard element present when already logged in */
const LOGGED_IN_INDICATOR = 'nav, [data-testid="dashboard"], .sidebar, main[role="main"]';

/** Login form fields */
const USERNAME_SELECTOR = 'input[type="email"], input[name="username"], input[name="email"], input[id="username"]';
const PASSWORD_SELECTOR = 'input[type="password"], input[name="password"], input[id="password"]';
const SUBMIT_SELECTOR   = 'button[type="submit"], input[type="submit"], button:has-text("Sign in"), button:has-text("Log in")';

// ─────────────────────────────────────────────────────────────────────────────

function parseCurrency(raw: string | null | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[^0-9.-]/g, '');
  const val = parseFloat(cleaned);
  return isNaN(val) ? 0 : val;
}

async function ensureOutputDir(): Promise<void> {
  fs.mkdirSync('output', { recursive: true });
}

/**
 * Checks whether the browser is currently showing a logged-in state.
 */
async function isLoggedIn(page: Page): Promise<boolean> {
  try {
    await page.waitForSelector(LOGGED_IN_INDICATOR, { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Performs the Walnut EMR login flow.
 * Saves auth state to auth.json on success so future runs skip this step.
 */
async function login(page: Page): Promise<void> {
  const emrUrl = process.env.WALNUT_EMR_URL;
  const username = process.env.WALNUT_USERNAME;
  const password = process.env.WALNUT_PASSWORD;

  if (!emrUrl || !username || !password) {
    throw new Error('Missing WALNUT_EMR_URL, WALNUT_USERNAME, or WALNUT_PASSWORD in environment');
  }

  console.log(`[scraper] Navigating to ${emrUrl}`);
  await page.goto(emrUrl, { waitUntil: 'networkidle' });

  if (await isLoggedIn(page)) {
    console.log('[scraper] Already logged in (auth state reused)');
    return;
  }

  console.log('[scraper] Performing login...');

  try {
    await page.waitForSelector(USERNAME_SELECTOR, { timeout: 10000 });
    await page.fill(USERNAME_SELECTOR, username);
    await page.fill(PASSWORD_SELECTOR, password);
    await page.click(SUBMIT_SELECTOR);

    // Wait for the dashboard to confirm successful login
    await page.waitForSelector(LOGGED_IN_INDICATOR, { timeout: 15000 });
    console.log('[scraper] Login successful');

    // Cache auth state so tomorrow's run skips the form
    await saveAuthState(page);
  } catch (err) {
    await ensureOutputDir();
    const screenshotPath = path.join('output', 'login-error.png');
    await page.screenshot({ path: screenshotPath });
    console.error(`[scraper] Login failed — screenshot saved to ${screenshotPath}`);
    throw new Error(`Login failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Navigates to the receipts / billing list page.
 */
async function navigateToReceipts(page: Page): Promise<void> {
  console.log('[scraper] Navigating to receipts/billing section...');

  try {
    await page.click(BILLING_NAV_SELECTOR);
    await page.waitForSelector(RECEIPTS_TABLE_SELECTOR, { timeout: 15000 });
    console.log('[scraper] Receipts table loaded');
  } catch (err) {
    await ensureOutputDir();
    await page.screenshot({ path: path.join('output', 'nav-error.png') });
    throw new Error(
      `Could not navigate to receipts table. ` +
      `Update BILLING_NAV_SELECTOR in scraper.ts after inspecting the live DOM. ` +
      `Original error: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * Extracts all receipt rows from the currently visible table page.
 *
 * Column mapping relies on positional indices as a fallback when data-col
 * attributes are absent. Update the mapping below after inspecting the live DOM.
 */
async function extractRowsFromCurrentPage(page: Page): Promise<Receipt[]> {
  return page.$$eval(ROW_SELECTOR, (rows) => {
    return rows
      .map((row) => {
        // Helper: get trimmed text from a cell by data-col attribute or by index
        const byAttr = (attr: string): string =>
          (row.querySelector(`[data-col="${attr}"]`) as HTMLElement | null)
            ?.innerText?.trim() ?? '';

        const byIndex = (idx: number): string =>
          (row.querySelectorAll('td')[idx] as HTMLElement | null)
            ?.innerText?.trim() ?? '';

        // Try data-col attributes first, then fall back to positional columns.
        // TODO: Update these column indices/attribute names after DOM inspection.
        const receiptId          = byAttr('id')          || byAttr('receipt_id')   || byIndex(0);
        const patientName        = byAttr('patient')     || byAttr('patient_name') || byIndex(1);
        const patientEmail       = byAttr('email')       || byAttr('patient_email')|| byIndex(2);
        const providerName       = byAttr('provider')    || byAttr('provider_name')|| byIndex(3);
        const serviceDate        = byAttr('date')        || byAttr('service_date') || byIndex(4);
        const serviceDescription = byAttr('service')     || byAttr('description')  || byIndex(5);
        const billedRaw          = byAttr('billed')      || byAttr('billed_amount')|| byIndex(6);
        const paidRaw            = byAttr('paid')        || byAttr('paid_amount')  || byIndex(7);
        const totalRaw           = byAttr('total')       || byAttr('receipt_total')|| byIndex(8);
        const receiptStatus      = byAttr('status')      || byIndex(9);
        const notes              = byAttr('notes')       || byIndex(10) || undefined;

        const parseCurrency = (raw: string): number => {
          const cleaned = raw.replace(/[^0-9.-]/g, '');
          const val = parseFloat(cleaned);
          return isNaN(val) ? 0 : val;
        };

        return {
          receiptId,
          patientName,
          patientEmail,
          providerName,
          serviceDate,
          serviceDescription,
          billedAmount:  parseCurrency(billedRaw),
          paidAmount:    parseCurrency(paidRaw),
          receiptTotal:  parseCurrency(totalRaw),
          receiptStatus,
          notes,
        };
      })
      // Drop rows with no ID — likely header/footer rows or empty placeholders
      .filter((r) => r.receiptId.length > 0);
  });
}

/**
 * Main scraper entry point.
 *
 * Logs into Walnut EMR, navigates to the receipts list, and returns all
 * receipt rows across all pages.
 */
export async function scrapeReceipts(page: Page): Promise<Receipt[]> {
  await login(page);
  await navigateToReceipts(page);

  const allReceipts: Receipt[] = [];
  let pageNumber = 1;

  while (true) {
    console.log(`[scraper] Extracting receipts from page ${pageNumber}...`);
    const rows = await extractRowsFromCurrentPage(page);
    allReceipts.push(...rows);
    console.log(`[scraper] Page ${pageNumber}: found ${rows.length} receipt(s)`);

    // Try to navigate to the next page
    const nextButton = await page.$(NEXT_PAGE_SELECTOR);
    if (!nextButton) {
      console.log('[scraper] No more pages — pagination complete');
      break;
    }

    const isDisabled = await nextButton.getAttribute('disabled');
    const ariaDisabled = await nextButton.getAttribute('aria-disabled');
    if (isDisabled !== null || ariaDisabled === 'true') {
      console.log('[scraper] Next page button is disabled — reached last page');
      break;
    }

    await nextButton.click();
    await page.waitForSelector(RECEIPTS_TABLE_SELECTOR, { timeout: 10000 });
    // Brief pause to let the new page content settle
    await page.waitForTimeout(800);
    pageNumber++;
  }

  console.log(`[scraper] Total receipts scraped: ${allReceipts.length}`);
  return allReceipts;
}
