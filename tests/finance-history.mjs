import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateEconomicYear, economicHistorySheetRows, financePeriod, financeYearPeriod } from '../financeDashboard.js';

const stockholm = (value) => new Date(value).toISOString();

test('December 2026 closes at Swedish midnight and January 2027 starts cleanly', () => {
  const december = financePeriod(new Date('2026-12-31T22:30:00.000Z'));
  const january = financePeriod(new Date('2026-12-31T23:30:00.000Z'));
  assert.equal(december.monthKey, '2026-12');
  assert.equal(december.monthStart, '2026-11-30T23:00:00.000Z');
  assert.equal(december.nextMonthStart, '2026-12-31T23:00:00.000Z');
  assert.equal(january.monthKey, '2027-01');
  assert.equal(january.monthStart, '2026-12-31T23:00:00.000Z');
  assert.equal(financeYearPeriod(2027).start, '2026-12-31T23:00:00.000Z');
});

test('monthly report reconciles synthetic receipt sales, VAT, cash and audit changes', () => {
  const report = aggregateEconomicYear({
    year: 2026,
    now: new Date('2026-12-20T12:00:00.000Z'),
    invoices: [],
    payments: [
      { id: 'fixture-payment-a', work_order_id: 'fixture-order-a', amount: 31, status: 'accepted', receipt_reference: 'sample-receipt-a', accepted_at: stockholm('2026-12-02T10:00:00Z') },
      { id: 'fixture-payment-b', work_order_id: 'fixture-order-b', amount: 5000, status: 'accepted', receipt_reference: 'sample-receipt-b', accepted_at: stockholm('2026-12-05T10:00:00Z') },
      { id: 'fixture-payment-c', work_order_id: 'fixture-order-c', amount: 2750, status: 'accepted', receipt_reference: 'sample-receipt-c', accepted_at: stockholm('2026-12-06T10:00:00Z') },
    ],
    services: [
      { work_order_id: 'fixture-order-a', description: 'Service', estimated_minutes: 15, unit_price: 100, status: 'approved' },
      { work_order_id: 'fixture-order-c', description: 'Service', estimated_minutes: 60, unit_price: 1000, status: 'approved' },
    ],
    parts: [
      { id: 'fixture-part-b', work_order_id: 'fixture-order-b', quantity: 1, sale_price: 4000, actual_cost: 1500, status: 'approved' },
      { id: 'fixture-part-c', work_order_id: 'fixture-order-c', quantity: 1, sale_price: 1200, actual_cost: 500, status: 'approved' },
    ],
    timeEntries: [{ id: 't1', ended_at: '2026-12-06T12:00:00Z', duration_seconds: 3600, status: 'stopped' }],
    auditLog: [{ table_name: 'payments', operation: 'UPDATE', changed_at: '2026-12-18T12:00:00Z' }],
  });
  const december = report.months[11];
  assert.equal(december.revenue, 6225);
  assert.equal(december.vat, 1556);
  assert.equal(december.grossRevenue, 7781);
  assert.equal(december.collected, 7781);
  assert.equal(december.monthlyGoal, 60000);
  assert.equal(Math.round(december.percent), 10);
  assert.equal(december.remaining, 53775);
  assert.equal(december.hoursWorked, 1);
  assert.equal(december.hoursBilled, 1.25);
  assert.equal(december.correctionCount, 1);
  assert.deepEqual(december.unverifiedReceipts, []);
  assert.equal(report.totals.revenue, 6225);
});

test('a linked receipt does not duplicate an invoice and later payments reduce receivables', () => {
  const report = aggregateEconomicYear({
    year: 2026,
    invoices: [{ id: 'fixture-invoice-a', work_order_id: 'fixture-order-a', status: 'issued', issued_at: '2026-12-05T10:00:00Z', subtotal: 1000, vat_total: 250, total: 1250 }],
    payments: [{ id: 'fixture-payment-invoice-a', work_order_id: 'fixture-order-a', amount: 1250, status: 'accepted', receipt_reference: 'sample-linked-receipt', accepted_at: '2026-12-06T10:00:00Z' }],
    invoicePayments: [{ id: 'fixture-partial-payment-a', invoice_id: 'fixture-invoice-a', amount: 500, status: 'accepted', accepted_at: '2027-01-05T10:00:00Z' }],
    invoiceItems: [{ invoice_id: 'fixture-invoice-a', item_type: 'service', description: 'Labor', quantity: 1, unit_price: 1000 }],
  });
  const december = report.months[11];
  assert.equal(december.revenue, 1000);
  assert.equal(december.grossRevenue, 1250);
  assert.equal(december.collected, 1250);
  assert.equal(december.invoicePending, 750);
});

test('changed goals are applied to the chosen month and year without changing other months', () => {
  const report = aggregateEconomicYear({ year: 2027, goals: { '2027-01': { monthly: 50000, daily: 4000 }, annual: { '2027': 950000 } } });
  assert.equal(report.months[0].monthlyGoal, 50000);
  assert.equal(report.months[1].monthlyGoal, 60000);
  assert.equal(report.annualGoal, 950000);
});

test('a repeated receipt reference is counted only in its earliest month across a year boundary', () => {
  const payments = [
    { id: 'fixture-early', work_order_id: 'fixture-order-early', amount: 125, status: 'accepted', receipt_reference: 'sample-same-ref', accepted_at: '2026-12-31T22:30:00Z' },
    { id: 'fixture-duplicate', work_order_id: 'fixture-order-duplicate', amount: 125, status: 'accepted', receipt_reference: 'sample-same-ref', accepted_at: '2026-12-31T23:30:00Z' },
  ];
  const december = aggregateEconomicYear({
    year: 2026,
    payments,
    services: [
      { work_order_id: 'fixture-order-early', description: 'service', estimated_minutes: 15, unit_price: 400, status: 'approved' },
      { work_order_id: 'fixture-order-duplicate', description: 'service', estimated_minutes: 15, unit_price: 400, status: 'approved' },
    ],
  });
  const january = aggregateEconomicYear({ year: 2027, payments });
  assert.equal(december.months[11].collected, 125);
  assert.equal(december.months[11].revenue, 100);
  assert.equal(january.months[0].collected, 0);
});

test('Google Sheets export includes fixed monthly keys and year-to-date billing totals', () => {
  const report = aggregateEconomicYear({
    year: 2026,
    annualDefault: 720000,
    invoices: [
      { id: 'i1', work_order_id: 'o1', status: 'issued', issued_at: '2026-01-05T10:00:00Z', subtotal: 1000, vat_total: 250, total: 1250 },
      { id: 'i2', work_order_id: 'o2', status: 'issued', issued_at: '2026-02-05T10:00:00Z', subtotal: 2000, vat_total: 500, total: 2500 },
    ],
  });
  const rows = economicHistorySheetRows(report);
  assert.equal(rows.length, 13);
  assert.equal(rows[0].length, 13);
  assert.equal(rows[1][0], '2026-01');
  assert.equal(rows[1][1], 720000);
  assert.equal(rows[1][3], 1000);
  assert.equal(rows[2][0], '2026-02');
  assert.equal(rows[2][12], 3000);
  assert.equal(rows[12][0], '2026-12');
});
