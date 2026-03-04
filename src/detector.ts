import { Receipt, ZeroReceiptTrigger } from './types';
import { alreadyProcessed } from './deduplication';

/**
 * Inspects a list of scraped receipts and returns one ZeroReceiptTrigger per
 * anomaly found. A single receipt may produce multiple triggers if it matches
 * more than one condition.
 *
 * Already-processed receipt IDs (from deduplication.ts) are skipped entirely
 * so we never re-send emails for the same receipt on subsequent daily runs.
 *
 * To add a new $0 condition:
 *   1. Add a new `if` block below that pushes to `triggers`
 *   2. Add a matching key + template string in emailDrafter.ts → EMAIL_TEMPLATES
 */
export function detectZeroReceipts(receipts: Receipt[]): ZeroReceiptTrigger[] {
  return receipts
    .filter(r => {
      if (alreadyProcessed(r.receiptId)) {
        console.log(`[detector] Skipping already-processed receipt: ${r.receiptId}`);
        return false;
      }
      return true;
    })
    .flatMap(r => {
      const triggers: ZeroReceiptTrigger[] = [];

      // ── Condition 1: $0 billed on a non-void receipt ─────────────────────
      // Likely a missing charge entry — the service was rendered but never billed.
      if (r.billedAmount === 0 && r.receiptStatus !== 'Void') {
        triggers.push({
          receipt: r,
          triggerReason: 'ZERO_BILLED',
          description:
            `Receipt ${r.receiptId} for ${r.patientName} on ${r.serviceDate} ` +
            `has a $0.00 billed amount for "${r.serviceDescription}". ` +
            `Status: ${r.receiptStatus}. This may indicate a missing charge entry.`,
        });
      }

      // ── Condition 2: Marked "Paid" but $0 collected ───────────────────────
      // Payment was recorded but no money was actually collected — billing discrepancy.
      if (
        r.billedAmount > 0 &&
        r.paidAmount === 0 &&
        r.receiptStatus.toLowerCase() === 'paid'
      ) {
        triggers.push({
          receipt: r,
          triggerReason: 'ZERO_PAID',
          description:
            `Receipt ${r.receiptId} is marked Paid but shows $0.00 collected ` +
            `for a $${r.billedAmount.toFixed(2)} service for ${r.patientName}. ` +
            `Service: "${r.serviceDescription}" on ${r.serviceDate}. ` +
            `Possible billing discrepancy or payment not yet posted.`,
        });
      }

      // ── Condition 3: Full adjustment — billed amount zeroed out ───────────
      // A receipt that started with a real charge was fully written off.
      if (r.receiptTotal === 0 && r.billedAmount > 0) {
        triggers.push({
          receipt: r,
          triggerReason: 'FULL_ADJUSTMENT',
          description:
            `Receipt ${r.receiptId} for ${r.patientName} has been fully adjusted ` +
            `to $0.00 from $${r.billedAmount.toFixed(2)}. ` +
            `Service: "${r.serviceDescription}" on ${r.serviceDate}. ` +
            `Provider: ${r.providerName}.`,
        });
      }

      // ── Condition 4: Zero total with no billed amount and not void ─────────
      // Edge case: receipt exists with everything at $0 but is not explicitly voided.
      if (
        r.receiptTotal === 0 &&
        r.billedAmount === 0 &&
        r.paidAmount === 0 &&
        r.receiptStatus !== 'Void' &&
        r.receiptStatus !== 'Adjustment'
      ) {
        triggers.push({
          receipt: r,
          triggerReason: 'ZERO_TOTAL',
          description:
            `Receipt ${r.receiptId} for ${r.patientName} has all-zero amounts ` +
            `(billed: $0, paid: $0, total: $0) and is not marked Void. ` +
            `Status: "${r.receiptStatus}". Service: "${r.serviceDescription}" on ${r.serviceDate}. ` +
            `This may be a phantom receipt requiring cleanup.`,
        });
      }

      if (triggers.length > 0) {
        console.log(
          `[detector] Receipt ${r.receiptId} (${r.patientName}): ` +
          `${triggers.length} trigger(s) — ${triggers.map(t => t.triggerReason).join(', ')}`
        );
      }

      return triggers;
    });
}
