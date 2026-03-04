import 'dotenv/config';
import cron from 'node-cron';
import { createSession, closeSession } from './browser';
import { scrapeReceipts } from './scraper';
import { detectZeroReceipts } from './detector';
import { draftEmail } from './emailDrafter';
import { sendEmail } from './emailSender';
import { markAsProcessed } from './deduplication';

const DEFAULT_CRON = '0 8 * * 1-5'; // weekdays at 8:00 AM

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Core sync function.
 *
 * 1. Creates a Browserbase remote browser session
 * 2. Scrapes all receipts from Walnut EMR
 * 3. Detects $0 anomalies (skipping already-processed receipts)
 * 4. For each trigger: drafts an AI email, sends or logs it
 * 5. Marks all successfully handled receipt IDs as processed
 * 6. Tears down the browser session
 */
export async function runSync(): Promise<void> {
  const startTime = new Date().toISOString();
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`[${startTime}] Walnut EMR $0 receipt sync starting...`);
  console.log(`${'─'.repeat(60)}`);

  const { browser, page, sessionId } = await createSession();

  try {
    // ── Step 1: Scrape ──────────────────────────────────────────────────────
    const receipts = await scrapeReceipts(page);
    console.log(`\n[index] Scraped ${receipts.length} total receipt(s)`);

    // ── Step 2: Detect ──────────────────────────────────────────────────────
    const triggers = detectZeroReceipts(receipts);
    console.log(`[index] Found ${triggers.length} $0 anomaly trigger(s)`);

    if (triggers.length === 0) {
      console.log('[index] Nothing to action — all clear.');
      return;
    }

    // ── Step 3: Draft + Send ────────────────────────────────────────────────
    const processedIds: string[] = [];

    for (const trigger of triggers) {
      try {
        console.log(
          `\n[index] Processing: receipt ${trigger.receipt.receiptId} ` +
          `(${trigger.triggerReason}) for ${trigger.receipt.patientName}`
        );

        const draft = await draftEmail(trigger);
        await sendEmail(draft);
        processedIds.push(trigger.receipt.receiptId);

        // Rate-limit buffer between consecutive Claude API calls
        await sleep(1500);
      } catch (err) {
        console.error(
          `[index] ERROR processing receipt ${trigger.receipt.receiptId}:`,
          err instanceof Error ? err.message : err
        );
        // Continue with remaining triggers — one failure should not abort the run
      }
    }

    // ── Step 4: Persist deduplication state ─────────────────────────────────
    if (processedIds.length > 0) {
      markAsProcessed(processedIds);
    }

    const mode = process.env.DRY_RUN !== 'false' ? 'DRY RUN' : 'LIVE';
    console.log(
      `\n[index] Done. ${processedIds.length}/${triggers.length} email(s) ` +
      `sent/queued [${mode}].`
    );

  } finally {
    await closeSession(sessionId, browser);
    console.log(`[${new Date().toISOString()}] Session closed.\n`);
  }
}

/**
 * Exported one-shot entry point (used by `npm run run:once`).
 * Runs the sync exactly once without starting the cron scheduler.
 */
export async function runOnce(): Promise<void> {
  await runSync().catch(err => {
    console.error('[index] Fatal error during one-shot run:', err);
    process.exit(1);
  });
}

// ─── Main entry point ─────────────────────────────────────────────────────────
// When this file is executed directly (i.e., via `npm start` / `ts-node src/index.ts`)
// it runs the sync immediately, then starts the cron scheduler.

const isMain = require.main === module;

if (isMain) {
  const schedule = process.env.CRON_SCHEDULE ?? DEFAULT_CRON;

  // Run once right now on startup
  runSync().catch(err => {
    console.error('[index] Fatal error on initial run:', err);
  });

  // Then schedule recurring runs
  console.log(`[index] Cron scheduler started — schedule: "${schedule}"`);
  cron.schedule(schedule, () => {
    runSync().catch(err => {
      console.error('[index] Fatal error in scheduled run:', err);
    });
  });
}
