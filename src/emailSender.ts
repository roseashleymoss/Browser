import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import nodemailer from 'nodemailer';
import { DraftedEmail } from './types';

const LOG_PATH = path.join('output', 'email-log.json');

function ensureOutputDir(): void {
  fs.mkdirSync('output', { recursive: true });
}

/**
 * Appends a drafted email to the dry-run log file (output/email-log.json).
 */
function logToDryRun(draft: DraftedEmail): void {
  ensureOutputDir();

  let existing: DraftedEmail[] = [];
  if (fs.existsSync(LOG_PATH)) {
    try {
      existing = JSON.parse(fs.readFileSync(LOG_PATH, 'utf8')) as DraftedEmail[];
    } catch {
      console.warn('[emailSender] Could not parse existing email-log.json — starting fresh log');
    }
  }

  existing.push(draft);
  fs.writeFileSync(LOG_PATH, JSON.stringify(existing, null, 2));

  console.log(
    `[emailSender] [DRY RUN] Logged email → ${draft.to} | Subject: "${draft.subject}"`
  );
}

/**
 * Sends the drafted email via SMTP using nodemailer.
 */
async function sendViaSMTP(draft: DraftedEmail): Promise<void> {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT ?? 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.EMAIL_FROM ?? user;

  if (!host || !user || !pass) {
    throw new Error('Missing SMTP_HOST, SMTP_USER, or SMTP_PASS in environment');
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465, // true for 465, false for 587 with STARTTLS
    auth: { user, pass },
  });

  await transporter.sendMail({
    from,
    to: draft.to,
    subject: draft.subject,
    text: draft.body,
  });

  console.log(
    `[emailSender] [SENT] Email delivered → ${draft.to} | Subject: "${draft.subject}"`
  );
}

/**
 * Sends or logs a drafted email depending on the DRY_RUN environment variable.
 *
 * DRY_RUN=true  → append to output/email-log.json (safe, no real emails sent)
 * DRY_RUN=false → send via SMTP
 */
export async function sendEmail(draft: DraftedEmail): Promise<void> {
  if (process.env.DRY_RUN !== 'false') {
    logToDryRun(draft);
    return;
  }

  await sendViaSMTP(draft);
}
