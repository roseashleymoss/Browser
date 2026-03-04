export type Receipt = {
  receiptId: string;          // unique ID from EMR (used for deduplication)
  patientName: string;
  patientEmail: string;
  providerName: string;
  serviceDate: string;
  serviceDescription: string;
  billedAmount: number;       // original charge
  paidAmount: number;         // amount collected
  receiptTotal: number;       // final receipt total
  receiptStatus: string;      // e.g. "Paid", "Pending", "Void", "Adjustment"
  notes?: string;
};

export type ZeroReceiptTriggerReason =
  | 'ZERO_BILLED'
  | 'ZERO_PAID'
  | 'ZERO_TOTAL'
  | 'FULL_ADJUSTMENT';

export type ZeroReceiptTrigger = {
  receipt: Receipt;
  triggerReason: ZeroReceiptTriggerReason;
  description: string;        // human-readable context for AI drafter
};

export type DraftedEmail = {
  to: string;
  subject: string;
  body: string;
  triggerReason: string;
  receiptId: string;
  patientName: string;
  timestamp: string;
};
