// Shared by the Edge Function and offline tests. All accounting uses integer öre.
export function cents(value) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) throw new Error('missing_or_invalid_amount');
  const result = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(result)) throw new Error('amount_out_of_range');
  return result;
}
export function stockholmDate(value) {
  const d = new Date(value);
  if (!value || !Number.isFinite(d.getTime())) throw new Error('missing_payment_date');
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
export function voucherRows(voucher) {
  const rows = voucher?.VoucherRows;
  const list = Array.isArray(rows) ? rows : rows?.VoucherRow;
  if (!Array.isArray(list)) throw new Error('voucher_rows_unavailable');
  return list.filter(r => r.Removed !== true && r.Removed !== 'true');
}
function account(value) {
  if (!Number.isInteger(Number(value)) || Number(value) < 1000 || Number(value) > 9999) throw new Error('invalid_account');
  return Number(value);
}
export function buildReceiptVoucher(payment, config) {
  if (payment.status !== 'accepted' || !['Swish', 'Zettle / Kort'].includes(payment.method)) throw new Error('unsupported_payment');
  if (payment.method === 'Zettle / Kort' && config.zettle_sales_source !== 'bildiagnos') throw new Error('zettle_sales_source_unverified_or_external');
  // Historical receipts have no trustworthy immutable breakdown. Never infer VAT from a later quote.
  const s = payment.accounting_snapshot;
  if (!s || s.version !== 1 || s.basis !== 'live_order' || s.vat_rate !== 25 || !Array.isArray(s.lines) || !s.lines.length) throw new Error('missing_verified_snapshot');
  if (payment.invoice_id || s.invoice_id) throw new Error('invoice_payment_requires_invoice_flow');
  const paid = cents(payment.amount), net = cents(s.subtotal), vat = cents(s.vat), total = cents(s.total);
  if (paid <= 0 || net <= 0 || vat !== Math.round(net * 0.25) || total !== net + vat) throw new Error('invalid_vat_breakdown');
  let rawNet = 0;
  for (const line of s.lines) {
    const q = Number(line.quantity), price = Number(line.unit_price);
    if (!Number.isFinite(q) || q <= 0 || !Number.isFinite(price) || price < 0 || Number(line.vat_rate) !== 25) throw new Error('invalid_snapshot_line');
    rawNet += q * price;
  }
  if (cents(rawNet) !== net || paid !== Math.round(total / 100) * 100) throw new Error('payment_total_mismatch');
  const debit = account(payment.method === 'Swish' ? config.swish_debit_account : config.zettle_clearing_account);
  const sales = account(config.sales_credit_account), tax = account(config.vat_credit_account), rounding = account(config.rounding_account);
  if (new Set([debit, sales, tax, rounding]).size !== 4) throw new Error('conflicting_accounts');
  if (!/^[A-Z0-9]{1,8}$/i.test(config.voucher_series || '')) throw new Error('invalid_voucher_series');
  const reference = `BOS-PAY-${payment.id}`;
  if (!/^BOS-PAY-[0-9a-f-]{36}$/i.test(reference)) throw new Error('invalid_payment_id');
  const row = (Account, Debit, Credit) => ({ Account, Debit: Debit / 100, Credit: Credit / 100, TransactionInformation: reference });
  const rows = [row(debit, paid, 0), row(sales, 0, net), row(tax, 0, vat)];
  const delta = paid - total;
  if (delta) rows.push(row(rounding, Math.max(-delta, 0), Math.max(delta, 0)));
  if (rows.reduce((n, r) => n + cents(r.Debit) - cents(r.Credit), 0) !== 0) throw new Error('unbalanced_voucher');
  return { Voucher: { Description: reference, Comments: `${payment.receipt_reference || ''} ${payment.method}`.trim(), TransactionDate: stockholmDate(payment.accepted_at), VoucherSeries: config.voucher_series, VoucherRows: rows } };
}
export function sameVoucher(actual, expected) {
  const wanted = expected.Voucher;
  if (String(actual.TransactionDate).slice(0, 10) !== wanted.TransactionDate || String(actual.VoucherSeries) !== wanted.VoucherSeries) return false;
  const ref = wanted.Description;
  const rows = voucherRows(actual);
  const text = [actual.Description, actual.Comments, ...rows.map(r => r.TransactionInformation)].join(' ');
  if (!text.split(/\s+/).includes(ref)) return false;
  const totals = list => {
    const map = new Map();
    for (const r of list) {
      const a = account(r.Account), debit = cents(r.Debit ?? 0), credit = cents(r.Credit ?? 0);
      if (debit < 0 || credit < 0 || (debit && credit)) throw new Error('invalid_voucher_row');
      map.set(a, (map.get(a) || 0) + debit - credit);
    }
    return [...map].filter(([, n]) => n !== 0).sort((a, b) => a[0] - b[0]);
  };
  return JSON.stringify(totals(rows)) === JSON.stringify(totals(wanted.VoucherRows));
}
export function assessDuplicates(vouchers, expected) {
  const exact = vouchers.filter(v => sameVoucher(v, expected));
  const debit = expected.Voucher.VoucherRows[0];
  const ref = expected.Voucher.Description;
  const possible = vouchers.filter(v => {
    if (exact.includes(v)) return false;
    const rows = voucherRows(v);
    const text = [v.Description, v.Comments, ...rows.map(r => r.TransactionInformation)].join(' ');
    // Same amount is only a blocker, never proof of a match.
    return text.includes(ref) || rows.some(r => cents(r.Debit ?? 0) === cents(debit.Debit));
  });
  if (exact.length > 1 || possible.length) return { status: 'needs_review', reason: 'possible_existing_fortnox_voucher' };
  if (exact.length === 1) return { status: 'matched_existing', voucher: exact[0] };
  return { status: 'not_found' };
}
// Reserve persistently BEFORE the external POST. A timeout/crash must never cause a blind retry.
export async function syncReceipt({ payment, job, config, api, reserve, save, post = false, checkInvoice }) {
  if (['matched_existing', 'posted'].includes(job.status)) return { status: job.status };
  const expected = buildReceiptVoucher(payment, config);
  await checkInvoice();
  await api.preflight(expected);
  const assessment = assessDuplicates(await api.scan(expected.Voucher.TransactionDate), expected);
  if (assessment.status === 'matched_existing') {
    await save('matched_existing', assessment.voucher);
    return assessment;
  }
  if (assessment.status === 'needs_review') return assessment;
  if (job.attempted_at) return { status: 'uncertain', reason: 'previous_post_attempt_requires_review' };
  if (!post || !config.automatic_posting_enabled || !config.validated_at) return { status: 'preview', voucher: expected, bankReconciled: false };
  if (!(await reserve())) return { status: 'reserved_elsewhere' };
  try {
    const created = await api.create(expected);
    if (!Number.isInteger(Number(created.VoucherNumber)) || Number(created.VoucherNumber) <= 0 || !Number.isInteger(Number(created.Year)) || Number(created.Year) <= 0) throw new Error('voucher_identity_missing');
    const verified = await api.read(created);
    if (!sameVoucher(verified, expected)) throw new Error('created_voucher_verification_failed');
    await save('posted', verified);
    return { status: 'posted', bankReconciled: false };
  } catch {
    // Reservation remains, even if persisting this diagnostic fails.
    await save('uncertain', null);
    return { status: 'uncertain', reason: 'post_result_requires_reconciliation' };
  }
}
