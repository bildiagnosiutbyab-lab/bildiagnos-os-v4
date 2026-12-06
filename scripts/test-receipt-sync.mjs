import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReceiptVoucher, sameVoucher, assessDuplicates, syncReceipt, stockholmDate } from '../supabase/functions/fortnox-receipt-sync/accounting.mjs';
const config = { swish_debit_account: 1930, zettle_clearing_account: 1580, sales_credit_account: 3001, vat_credit_account: 2611, rounding_account: 3740, voucher_series: 'A', zettle_sales_source: 'bildiagnos', validated_at: '2026-12-06', automatic_posting_enabled: true };
const payment = { id: '00000000-0000-4000-8000-000000000001', status: 'accepted', method: 'Swish', amount: 2401, accepted_at: '2026-12-05T23:30:00Z', receipt_reference: 'KV-700214', accounting_snapshot: { version: 1, basis: 'live_order', vat_rate: 25, subtotal: 1921, vat: 480.25, total: 2401.25, lines: [{ quantity: 1, unit_price: 1921, vat_rate: 25 }] } };
const clone = x => structuredClone(x);
const expected = buildReceiptVoucher(payment, config);
const actual = { ...clone(expected.Voucher), VoucherNumber: 23, Year: 4 };
function harness(overrides = {}) {
  const state = { creates: 0, reserves: 0, saves: [], reserved: false };
  return { state, args: { payment: clone(payment), job: { status: 'pending_review' }, config: clone(config), post: true,
    checkInvoice: async () => {},
    api: { preflight: async () => {}, scan: async () => [], create: async () => { state.creates++; return clone(actual); }, read: async () => clone(actual) },
    reserve: async () => { state.reserves++; if (state.reserved) return false; state.reserved = true; return true; },
    save: async (status, voucher) => { state.saves.push({ status, voucher }); }, ...overrides } };
}
test('VAT and downward rounding balance in öre; Stockholm payment date', () => {
  assert.equal(expected.Voucher.TransactionDate, '2026-12-06');
  assert.equal(stockholmDate('2026-06-05T22:30:00Z'), '2026-06-06');
  assert.deepEqual(expected.Voucher.VoucherRows.map(x => [x.Account, x.Debit, x.Credit]), [[1930,2401,0],[3001,0,1921],[2611,0,480.25],[3740,0.25,0]]);
});
test('upward rounding and card clearing retain full gross sale', () => {
  const p = clone(payment); p.method = 'Zettle / Kort'; p.amount = 2;
  Object.assign(p.accounting_snapshot, { subtotal: 1.4, vat: 0.35, total: 1.75, lines: [{ quantity: 1, unit_price: 1.4, vat_rate: 25 }] });
  const rows = buildReceiptVoucher(p, config).Voucher.VoucherRows;
  assert.deepEqual(rows.map(x => [x.Account,x.Debit,x.Credit]), [[1580,2,0],[3001,0,1.4],[2611,0,.35],[3740,0,.25]]);
});
test('DPF example: 5600 net + 1400 VAT = 7000', () => {
  const p = clone(payment); p.amount = 7000;
  Object.assign(p.accounting_snapshot, { subtotal: 5600, vat: 1400, total: 7000, lines: [{ quantity: 1, unit_price: 5600, vat_rate: 25 }] });
  assert.equal(buildReceiptVoucher(p,config).Voucher.VoucherRows.length, 3);
});
test('reject missing snapshots, wrong VAT, wrong amounts, invoices and invalid accounts', () => {
  for (const mutate of [p => p.accounting_snapshot = null, p => p.accounting_snapshot.vat = 480, p => p.amount = 2402, p => p.accounting_snapshot.lines[0].vat_rate = 12, p => p.invoice_id = 'invoice', p => p.accounting_snapshot.lines = [], p => p.amount = NaN, p => p.accepted_at = null]) {
    const p = clone(payment); mutate(p); assert.throws(() => buildReceiptVoucher(p,config));
  }
  assert.throws(() => buildReceiptVoucher(payment,{...config,vat_credit_account:3001}), /conflicting/);
});
test('only exact reference AND full accounting rows reconcile; removed rows ignored', () => {
  assert.equal(sameVoucher(actual, expected), true);
  const bad = clone(actual); bad.VoucherRows[1].Credit -= 1; bad.VoucherRows[2].Credit += 1;
  assert.equal(sameVoucher(bad, expected), false);
  const removed = clone(actual); removed.VoucherRows.push({ Account: 3001, Credit: 100, Removed: true });
  assert.equal(sameVoucher(removed,expected), true);
  assert.equal(assessDuplicates([{...clone(actual), Description: 'Another customer', VoucherRows: actual.VoucherRows.map(r=>({...r,TransactionInformation:''}))}],expected).status,'needs_review');
  assert.equal(assessDuplicates([actual,{...clone(actual),VoucherNumber:24}],expected).status,'needs_review');
});
test('reconciles an existing voucher without posting', async () => {
  const h = harness(); h.args.api.scan = async () => [actual];
  assert.equal((await syncReceipt(h.args)).status,'matched_existing'); assert.equal(h.state.creates,0); assert.equal(h.state.reserves,0);
});
test('uncertain attempts are read and never re-posted', async () => {
  const h = harness({ job: { status: 'posting', attempted_at: 'prior' } });
  assert.equal((await syncReceipt(h.args)).status,'uncertain'); assert.equal(h.state.creates,0);
  h.args.api.scan = async () => [actual]; assert.equal((await syncReceipt(h.args)).status,'matched_existing');
});
test('config gate and preview prevent writes', async () => {
  for (const override of [{ post:false }, { config:{...config,automatic_posting_enabled:false} }, { config:{...config,validated_at:null} }]) {
    const h = harness(override); assert.equal((await syncReceipt(h.args)).status,'preview'); assert.equal(h.state.creates,0); assert.equal(h.state.reserves,0);
  }
});
test('concurrent workers reserve once', async () => {
  const h=harness(); const results=await Promise.all([syncReceipt(h.args),syncReceipt(h.args)]);
  assert.equal(h.state.creates,1); assert.ok(results.some(x=>x.status==='reserved_elsewhere')); assert.equal(results.find(x=>x.status==='posted').bankReconciled,false);
});
test('timeout after POST and failed save keep a durable reservation', async () => {
  const h=harness(); h.args.api.create=async()=>{h.state.creates++;throw new Error('timeout');};
  assert.equal((await syncReceipt(h.args)).status,'uncertain'); assert.equal(h.state.reserved,true); assert.equal(h.state.creates,1);
  const j=harness(); j.args.save=async()=>{throw new Error('database lost');};
  await assert.rejects(syncReceipt(j.args)); assert.equal(j.state.creates,1); assert.equal(j.state.reserved,true);
});
test('partial scans, preflight errors and existing invoice flow abort before reservation', async () => {
  for (const where of ['preflight','scan','invoice']) {
    const h=harness(); const fail=async()=>{throw new Error('blocked');};
    if(where==='invoice') h.args.checkInvoice=fail; else h.args.api[where]=fail;
    await assert.rejects(syncReceipt(h.args)); assert.equal(h.state.reserves,0); assert.equal(h.state.creates,0);
  }
});

test('Zettle sales stay blocked until source ownership is verified, including aggregated external sales', () => {
 const p={...clone(payment),method:'Zettle / Kort'};
 for(const source of [undefined,'unverified','external']) assert.throws(()=>buildReceiptVoucher(p,{...config,zettle_sales_source:source}),/zettle_sales_source/);
});
