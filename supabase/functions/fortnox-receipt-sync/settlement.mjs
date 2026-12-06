import { cents } from './accounting.mjs';

// Only an authenticated bank/provider adapter may supply evidence. A ledger entry
// or a match on amount/date is never proof that money reached the bank.
export function reconcileSettlement(receipts, bank, payout = null) {
  if (!Array.isArray(receipts) || !receipts.length) throw new Error('receipts_required');
  const ids = receipts.map(r => r.paymentId);
  if (new Set(ids).size !== ids.length) throw new Error('duplicate_receipt');
  const workshop = receipts[0].workshopId;
  if (!workshop || receipts.some(r => r.workshopId !== workshop)) throw new Error('workshop_mismatch');
  const methods = new Set(receipts.map(r => r.method));
  if (methods.size !== 1 || !['Swish','Zettle / Kort'].includes(receipts[0].method)) throw new Error('method_mismatch');
  if (!bank?.verified || bank.workshopId !== workshop || !bank.id || bank.currency !== 'SEK' || bank.direction !== 'credit' || !bank.accountVerified) throw new Error('verified_bank_evidence_required');
  if (bank.reversed) throw new Error('bank_transaction_reversed');
  const gross = receipts.reduce((n,r) => {
    if (!r.paymentId || !r.providerReference || !['posted','matched_existing'].includes(r.status) || cents(r.amount) <= 0) throw new Error('receipt_not_verified');
    return n + cents(r.amount);
  }, 0);
  if (receipts[0].method === 'Swish') {
    if (receipts.length !== 1 || bank.reference !== receipts[0].providerReference || cents(bank.amount) !== gross) throw new Error('swish_reference_or_amount_mismatch');
    return { status:'reconciled', bankId:bank.id, paymentIds:ids, gross:gross/100, fee:0, net:gross/100 };
  }
  if (!payout?.verified || payout.workshopId !== workshop || !payout.id || payout.currency !== 'SEK' || !payout.complete || !Array.isArray(payout.payments)) throw new Error('complete_provider_payout_required');
  if (bank.reference !== payout.bankReference || !payout.bankReference || cents(bank.amount) !== cents(payout.net)) throw new Error('payout_bank_mismatch');
  const references = receipts.map(r => r.providerReference).sort();
  const items = payout.payments;
  if (new Set(references).size !== references.length || new Set(items.map(i => i.reference)).size !== items.length || JSON.stringify(references) !== JSON.stringify(items.map(i => i.reference).sort())) throw new Error('payout_membership_mismatch');
  for (const r of receipts) if (cents(items.find(i => i.reference === r.providerReference).amount) !== cents(r.amount)) throw new Error('payout_receipt_amount_mismatch');
  // Refunds, reserves, FX, VAT-bearing fees or other adjustments require a
  // separately verified accounting policy. Never guess a fee from a difference.
  if (payout.adjustments?.length || payout.feeVat !== 0 || !payout.feeDocumentVerified || cents(payout.fee) < 0 || cents(payout.net) <= 0) throw new Error('payout_adjustment_requires_review');
  if (cents(payout.gross) !== gross || gross - cents(payout.fee) !== cents(payout.net)) throw new Error('payout_does_not_balance');
  return { status:'reconciled', bankId:bank.id, payoutId:payout.id, paymentIds:ids, gross:gross/100, fee:cents(payout.fee)/100, net:cents(payout.net)/100 };
}

// Unique (workshop, bank source/id), (provider, payout id), payment id and
// settlement membership constraints must be enforced by the persistence adapter
// in one transaction. Pure calculations alone do not provide idempotency.
export async function persistSettlement(store, receipts, bank, payout) {
  const result = reconcileSettlement(receipts, bank, payout);
  return store.commitOnce(result); // Must insert membership + consume bank atomically.
}

export function activationReadiness(state) {
  const required = ['snapshotCaptureVerified','historicalPaymentsExcluded','bankFeedConnected','providerReferencesCaptured','zettleFinanceConnected','zettleSalesOwnershipVerified','durableReservationsVerified','schedulerVerified','exceptionDeliveryVerified','endToEndDryRunVerified'];
  return { ready:required.every(k => state[k] === true), blockers:required.filter(k => state[k] !== true), postingEnabled:false };
}
