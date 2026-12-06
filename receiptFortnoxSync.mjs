import { supabase } from './supabaseClient.js';

// Reuse the existing queue and read-only integration. No accounting write endpoint.
const inFlight = new Map();
const cents = value => Math.round(Number(value) * 100);
export async function syncReceiptWithFortnox(payment) {
  if (!payment?.id || payment.status !== 'accepted' || !['Swish', 'Zettle / Kort'].includes(payment.method)) {
    return { status: 'not_applicable', postingEnabled: false };
  }
  if (inFlight.has(payment.id)) return inFlight.get(payment.id);
  const request = (async () => {
    try {
      const { data, error } = await supabase.functions.invoke('fortnox-receipt-reconciliation', {
        body: { action: 'preview', paymentId: payment.id, dryRun: true },
      });
      if (error || !data?.ok || data.mode !== 'read_only_preview' || data.postingEnabled !== false) {
        return { status: 'pending', postingEnabled: false, reason: 'integration_unavailable' };
      }
      const jobs = (data.items || []).filter(job => job.payment_id === payment.id);
      if (jobs.length !== 1) return { status: 'pending', postingEnabled: false, reason: 'queue_entry_missing_or_ambiguous' };
      const job = jobs[0];
      if (job.work_order_id !== payment.work_order_id || job.payment_method !== payment.method || !Number.isFinite(Number(job.amount)) || cents(job.amount) !== cents(payment.amount)) {
        return { status: 'pending', postingEnabled: false, reason: 'receipt_identity_mismatch' };
      }
      if (['matched_existing', 'posted'].includes(job.status)) {
        return { status: 'already_linked', postingEnabled: false, paymentId: payment.id };
      }
      if (!data.fortnox?.connected || !data.fortnox?.bookkeepingGranted) {
        return { status: 'pending', postingEnabled: false, reason: 'fortnox_connection_unavailable' };
      }
      return { status: 'dry_run', postingEnabled: false, paymentId: payment.id, reviewReason: job.review_reason || null };
    } catch {
      // A Fortnox outage must not turn a successfully saved receipt into a failed payment.
      return { status: 'pending', postingEnabled: false, reason: 'integration_unavailable' };
    }
  })();
  inFlight.set(payment.id, request);
  try { return await request; } finally { inFlight.delete(payment.id); }
}
