import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import { ZeroReceiptTrigger, DraftedEmail, ZeroReceiptTriggerReason } from './types';

const client = new Anthropic();

// ─── Email Templates ──────────────────────────────────────────────────────────
// Each template provides guidance to Claude on tone, audience, and action required.
// To add a new trigger type:
//   1. Add a new entry here keyed by the ZeroReceiptTriggerReason value
//   2. Add the matching detection condition in detector.ts

const EMAIL_TEMPLATES: Record<ZeroReceiptTriggerReason, string> = {
  ZERO_BILLED: `
    Draft a professional internal notification email to the billing team.
    The subject should clearly flag a missing charge entry on a patient receipt.
    Tone: factual, urgent but not alarming.
    Ask the billing team to review the receipt and add the correct charge before end of day.
    Include the receipt ID, patient name, and service date prominently.
  `,

  ZERO_PAID: `
    Draft an internal alert email to the billing coordinator.
    A receipt has been marked as "Paid" in the system but shows $0.00 actually collected.
    Tone: professional, investigative — ask them to verify payment was received and reconcile the record.
    Mention that this may be a posting delay or an entry error.
    Include the receipt ID, billed amount, and service date.
  `,

  ZERO_TOTAL: `
    Draft an internal notification email to the billing supervisor.
    A receipt exists in the system with all-zero amounts (billed, paid, total) but is not marked as Void.
    Tone: informational, requesting action — ask them to either void the receipt or investigate why it exists.
    This may be a data-entry artifact or a system glitch.
    Include the receipt ID and patient name.
  `,

  FULL_ADJUSTMENT: `
    Draft a summary notification email to the clinic manager.
    A receipt has had a full adjustment applied, bringing its total to $0.00.
    Tone: informational, requires acknowledgement — ask for written confirmation that the adjustment was intentional and approved.
    Include the original billed amount, service description, and provider name.
    If approval has already been documented elsewhere, they may disregard.
  `,
};

const SYSTEM_PROMPT = `You are a healthcare billing communications assistant.
Write concise, professional internal emails about billing anomalies.
Important compliance rules:
- Never include diagnosis codes, health conditions, or clinical notes in subject lines
- Keep patient names in the body only, not the subject line
- Emails are internal staff communications, not patient-facing
Always respond with valid JSON only — no markdown, no extra text:
{ "subject": "...", "body": "..." }
The body should be plain text, under 200 words, signed "Billing Automation System".`;

interface ClaudeEmailResponse {
  subject: string;
  body: string;
}

/**
 * Uses Claude AI to draft a customised internal alert email for a given
 * $0 receipt trigger. Returns a typed DraftedEmail ready to send or log.
 */
export async function draftEmail(trigger: ZeroReceiptTrigger): Promise<DraftedEmail> {
  const templateGuidance =
    EMAIL_TEMPLATES[trigger.triggerReason] ??
    'Draft a professional internal billing alert email about a $0 receipt that requires immediate review.';

  const userPrompt = `
Context about the billing anomaly:
${trigger.description}

Provider: ${trigger.receipt.providerName}
Service Date: ${trigger.receipt.serviceDate}
Receipt ID: ${trigger.receipt.receiptId}
Patient: ${trigger.receipt.patientName}
Billed: $${trigger.receipt.billedAmount.toFixed(2)}
Paid: $${trigger.receipt.paidAmount.toFixed(2)}
Total: $${trigger.receipt.receiptTotal.toFixed(2)}
Status: ${trigger.receipt.receiptStatus}

Email guidance:
${templateGuidance.trim()}

Respond ONLY with valid JSON: { "subject": "...", "body": "..." }
  `.trim();

  console.log(`[emailDrafter] Drafting email for receipt ${trigger.receipt.receiptId} (${trigger.triggerReason})...`);

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 600,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: userPrompt }],
  });

  const rawText =
    response.content[0].type === 'text' ? response.content[0].text : '';

  let parsed: ClaudeEmailResponse;
  try {
    // Strip potential markdown code fences before parsing
    const cleaned = rawText.replace(/```(?:json)?|```/g, '').trim();
    parsed = JSON.parse(cleaned) as ClaudeEmailResponse;
  } catch {
    throw new Error(
      `Claude returned non-JSON response for receipt ${trigger.receipt.receiptId}: ${rawText}`
    );
  }

  if (!parsed.subject || !parsed.body) {
    throw new Error(
      `Claude response missing required fields for receipt ${trigger.receipt.receiptId}: ${rawText}`
    );
  }

  const billingRecipient =
    process.env.BILLING_TEAM_EMAIL ?? process.env.SMTP_USER ?? '';

  if (!billingRecipient) {
    throw new Error(
      'Neither BILLING_TEAM_EMAIL nor SMTP_USER is set — cannot determine email recipient'
    );
  }

  return {
    to: billingRecipient,
    subject: parsed.subject,
    body: parsed.body,
    triggerReason: trigger.triggerReason,
    receiptId: trigger.receipt.receiptId,
    patientName: trigger.receipt.patientName,
    timestamp: new Date().toISOString(),
  };
}
