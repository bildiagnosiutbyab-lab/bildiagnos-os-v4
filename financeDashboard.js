const STOCKHOLM = 'Europe/Stockholm';
const PAGE_SIZE = 1000;

export function stockholmDate(value = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: STOCKHOLM,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(value);
}

export function stockholmStartOfDay(dateValue) {
  const [year, month, day] = dateValue.split('-').map(Number);
  const utcMidnight = Date.UTC(year, month - 1, day);
  const atUtcMidnight = new Date(utcMidnight);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: STOCKHOLM,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(atUtcMidnight);
  const value = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  const localClockAsUtc = Date.UTC(
    year,
    month - 1,
    day,
    Number(value.hour),
    Number(value.minute),
    Number(value.second),
  );
  return new Date(utcMidnight - (localClockAsUtc - utcMidnight)).toISOString();
}

export function financePeriod(now = new Date()) {
  const today = stockholmDate(now);
  const [year, month] = today.split('-').map(Number);
  const nextMonth = month === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const monthStart = `${year}-${String(month).padStart(2, '0')}-01`;
  return {
    today,
    monthKey: monthStart.slice(0, 7),
    monthStart: stockholmStartOfDay(monthStart),
    nextMonthStart: stockholmStartOfDay(nextMonth),
    dayStart: stockholmStartOfDay(today),
    nextDayStart: stockholmStartOfDay(new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)),
  };
}

export function financeYearPeriod(year) {
  const firstDay = `${year}-01-01`;
  const nextYear = `${Number(year) + 1}-01-01`;
  return {
    year: Number(year),
    start: stockholmStartOfDay(firstDay),
    end: stockholmStartOfDay(nextYear),
  };
}

export function monthKeyAt(value) {
  return stockholmDate(value instanceof Date ? value : new Date(value)).slice(0, 7);
}

export function fixedChargeService(description) {
  return /^(miljöavgift|förbrukningsmaterial)\b/i.test(String(description || '').trim());
}

export async function fetchAllRows(queryFactory, pageSize = PAGE_SIZE) {
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await queryFactory().range(offset, offset + pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) return rows;
  }
}

export async function fetchRelatedRows(queryFactory, ids, chunkSize = 100) {
  const results = [];
  for (let start = 0; start < ids.length; start += chunkSize) {
    const chunk = ids.slice(start, start + chunkSize);
    const rows = await fetchAllRows(() => queryFactory(chunk));
    results.push(...rows);
  }
  return results;
}

export async function loadEconomicYear(supabase, year, goals = {}) {
  const { start, end } = financeYearPeriod(year);
  const [invoices, payments, timeEntries, auditLog] = await Promise.all([
    fetchAllRows(() => supabase.from('invoices')
      .select('id,work_order_id,status,issued_at,subtotal,vat_total,total')
      .gte('issued_at', start).lt('issued_at', end).order('issued_at')),
    fetchAllRows(() => supabase.from('payments')
      .select('id,invoice_id,work_order_id,amount,status,receipt_reference,accepted_at,created_at')
      .eq('status', 'accepted').order('accepted_at')),
    fetchAllRows(() => supabase.from('time_entries')
      .select('id,work_order_id,ended_at,duration_seconds,status,version,updated_at')
      .gte('ended_at', start).lt('ended_at', end).order('ended_at')),
    fetchAllRows(() => supabase.from('audit_log')
      .select('table_name,operation,changed_at')
      .gte('changed_at', start).lt('changed_at', end)
      .in('table_name', ['invoices', 'invoice_items', 'payments', 'work_order_services', 'work_order_parts', 'time_entries'])
      .order('changed_at')),
  ]);
  const invoiceIds = invoices.map((invoice) => invoice.id);
  const receiptOrderIds = [...new Set(payments.filter((payment) => !payment.invoice_id && payment.work_order_id
    && new Date(payment.accepted_at || payment.created_at) >= new Date(start)
    && new Date(payment.accepted_at || payment.created_at) < new Date(end)).map((payment) => payment.work_order_id))];
  const [invoiceItems, receiptInvoices, services, parts, invoicePayments] = await Promise.all([
    invoiceIds.length
      ? fetchRelatedRows((ids) => supabase.from('invoice_items').select('invoice_id,item_type,description,quantity,unit_price,part_line_id').in('invoice_id', ids), invoiceIds)
      : [],
    receiptOrderIds.length
      ? fetchRelatedRows((ids) => supabase.from('invoices').select('work_order_id,status').in('work_order_id', ids), receiptOrderIds)
      : [],
    receiptOrderIds.length
      ? fetchRelatedRows((ids) => supabase.from('work_order_services').select('work_order_id,description,quantity,unit_price,estimated_minutes,status').in('work_order_id', ids), receiptOrderIds)
      : [],
    receiptOrderIds.length
      ? fetchRelatedRows((ids) => supabase.from('work_order_parts').select('id,work_order_id,quantity,sale_price,actual_cost,status').in('work_order_id', ids), receiptOrderIds)
      : [],
    invoiceIds.length
      ? fetchRelatedRows((ids) => supabase.from('payments').select('id,invoice_id,amount,status,accepted_at,created_at').eq('status', 'accepted').in('invoice_id', ids), invoiceIds)
      : [],
  ]);
  return aggregateEconomicYear({
    year,
    goals,
    invoices: [...invoices, ...receiptInvoices],
    payments,
    invoicePayments,
    services,
    parts,
    invoiceItems,
    timeEntries,
    auditLog,
  });
}

function monthNames() {
  return Array.from({ length: 12 }, (_, index) => {
    const month = String(index + 1).padStart(2, '0');
    return { keySuffix: month, label: new Intl.DateTimeFormat('sv-SE', { month: 'long', timeZone: STOCKHOLM }).format(new Date(Date.UTC(2026, index, 15))) };
  });
}

export function aggregateEconomicYear({
  year,
  invoices = [],
  payments = [],
  invoicePayments = [],
  services = [],
  parts = [],
  invoiceItems = [],
  timeEntries = [],
  auditLog = [],
  goals = {},
  annualDefault = 1000000,
  now = new Date(),
}) {
  const uniquePayments = new Map();
  const acceptedPayments = payments.filter((payment) => payment.status === 'accepted')
    .sort((left, right) => new Date(left.accepted_at || left.created_at) - new Date(right.accepted_at || right.created_at));
  for (const payment of acceptedPayments) {
    const key = payment.receipt_reference ? `receipt:${payment.receipt_reference}` : `payment:${payment.id}`;
    if (!uniquePayments.has(key)) uniquePayments.set(key, payment);
  }
  const deduplicatedPayments = [...uniquePayments.values()];
  const months = monthNames().map(({ keySuffix, label }) => {
    const key = `${year}-${keySuffix}`;
    const monthInvoices = invoices.filter((invoice) => invoice.issued_at && monthKeyAt(invoice.issued_at) === key);
    const monthPayments = deduplicatedPayments.filter((payment) => monthKeyAt(payment.accepted_at || payment.created_at) === key);
    const orderIds = new Set(monthPayments.filter((payment) => !payment.invoice_id && payment.work_order_id).map((payment) => payment.work_order_id));
    const relatedInvoices = invoices.filter((invoice) => orderIds.has(invoice.work_order_id));
    const invoicedWorkOrderIds = new Set(relatedInvoices.filter((invoice) => ['issued', 'paid'].includes(invoice.status)).map((invoice) => invoice.work_order_id));
    const monthItems = invoiceItems.filter((item) => monthInvoices.some((invoice) => invoice.id === item.invoice_id));
    const monthTimeEntries = timeEntries.filter((entry) => entry.ended_at && monthKeyAt(entry.ended_at) === key);
    const monthInvoicePayments = invoicePayments.filter((payment) => payment.invoice_id);
    const receiptSummary = summarizeFinance({
      invoices: monthInvoices.map((invoice) => ({ ...invoice, isToday: stockholmDate(new Date(invoice.issued_at)) === stockholmDate(now) })),
      payments: monthPayments.map((payment) => ({ ...payment, isToday: stockholmDate(new Date(payment.accepted_at || payment.created_at)) === stockholmDate(now) })),
      services,
      parts,
      invoicedWorkOrderIds,
    });
    const activeInvoices = monthInvoices.filter((invoice) => ['issued', 'paid'].includes(invoice.status));
    const grossRevenue = activeInvoices.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0)
      + [...new Map(monthPayments.filter((payment) => !payment.invoice_id && payment.work_order_id)
        .map((payment) => [payment.receipt_reference || payment.id, payment])).values()]
        .filter((payment) => !invoicedWorkOrderIds.has(payment.work_order_id)
          && !receiptSummary.unverifiedReceipts.some((item) => item.id === payment.id))
        .reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    const paidByInvoice = new Map();
    const uniqueInvoicePayments = new Map();
    for (const payment of monthInvoicePayments) {
      const key = payment.receipt_reference ? `receipt:${payment.receipt_reference}` : `payment:${payment.id}`;
      if (!uniqueInvoicePayments.has(key)) uniqueInvoicePayments.set(key, payment);
    }
    for (const payment of uniqueInvoicePayments.values()) {
      paidByInvoice.set(payment.invoice_id, (paidByInvoice.get(payment.invoice_id) || 0) + Number(payment.amount || 0));
    }
    const invoicePending = activeInvoices.reduce((sum, invoice) => {
      if (invoice.status === 'paid') return sum;
      return sum + Math.max(0, Number(invoice.total || 0) - Number(paidByInvoice.get(invoice.id) || 0));
    }, 0);
    const monthInvoiceItems = monthItems;
    const invoiceLabor = monthInvoiceItems.filter((item) => item.item_type === 'service')
      .reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unit_price || 0), 0);
    const invoiceParts = monthInvoiceItems.filter((item) => item.item_type === 'part');
    const invoicePartSales = invoiceParts.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unit_price || 0), 0);
    const billedHours = monthInvoiceItems.filter((item) => item.item_type === 'service' && !fixedChargeService(item.description))
      .reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    const invalidReceiptIds = new Set(receiptSummary.unverifiedReceipts.map((item) => item.id));
    const validReceiptOrderIds = new Set(monthPayments.filter((payment) => !payment.invoice_id
      && payment.work_order_id
      && !invoicedWorkOrderIds.has(payment.work_order_id)
      && !invalidReceiptIds.has(payment.id)).map((payment) => payment.work_order_id));
    const receiptBilledHours = services.filter((service) => validReceiptOrderIds.has(service.work_order_id)
      && !['rejected', 'removed'].includes(service.status)
      && !fixedChargeService(service.description))
      .reduce((sum, service) => sum + Number(service.estimated_minutes || 0) / 60, 0);
    const goal = goals[key] || {};
    const monthlyGoal = Number(goal.monthly || 60000);
    return {
      key,
      label,
      monthlyGoal,
      revenue: receiptSummary.revenue,
      vat: receiptSummary.vat,
      grossRevenue,
      collected: receiptSummary.collected,
      invoicePending,
      percent: monthlyGoal > 0 ? receiptSummary.revenue / monthlyGoal * 100 : 0,
      remaining: Math.max(0, monthlyGoal - receiptSummary.revenue),
      hoursWorked: monthTimeEntries.reduce((sum, entry) => sum + Number(entry.duration_seconds || 0), 0) / 3600,
      hoursBilled: billedHours + receiptBilledHours,
      labor: invoiceLabor + receiptSummary.labor,
      partsSales: invoicePartSales + receiptSummary.partsSales,
      correctionCount: auditLog.filter((entry) => monthKeyAt(entry.changed_at) === key
        && ['invoices', 'invoice_items', 'payments', 'work_order_services', 'work_order_parts', 'time_entries'].includes(entry.table_name)
        && entry.operation === 'UPDATE').length,
      unverifiedReceipts: receiptSummary.unverifiedReceipts,
    };
  });
  const monthlyGoalTotal = months.reduce((sum, month) => sum + month.monthlyGoal, 0);
  const annualGoal = Number(goals.annual?.[String(year)] || annualDefault || monthlyGoalTotal);
  const totals = months.reduce((sum, month) => ({
    revenue: sum.revenue + month.revenue,
    vat: sum.vat + month.vat,
    grossRevenue: sum.grossRevenue + month.grossRevenue,
    collected: sum.collected + month.collected,
    invoicePending: sum.invoicePending + month.invoicePending,
    hoursWorked: sum.hoursWorked + month.hoursWorked,
    hoursBilled: sum.hoursBilled + month.hoursBilled,
  }), { revenue: 0, vat: 0, grossRevenue: 0, collected: 0, invoicePending: 0, hoursWorked: 0, hoursBilled: 0 });
  return {
    year: Number(year),
    months,
    totals,
    annualGoal,
    annualPercent: annualGoal > 0 ? totals.revenue / annualGoal * 100 : 0,
    annualRemaining: Math.max(0, annualGoal - totals.revenue),
  };
}

export function economicHistorySheetRows(report) {
  const headers = [
    'Periodo', 'Meta anual sin IVA (kr)', 'Meta mensual sin IVA (kr)',
    'Facturación sin IVA (kr)', 'IVA (kr)', 'Facturación con IVA (kr)',
    'Dinero cobrado (kr)', 'Facturas pendientes (kr)', 'Meta alcanzada (%)',
    'Horas trabajadas', 'Horas facturadas', 'Correcciones',
    'Facturación acumulada anual (kr)',
  ];
  let cumulativeRevenue = 0;
  const rows = report.months.map((month) => {
    cumulativeRevenue += Number(month.revenue || 0);
    return [
      month.key,
      Number(report.annualGoal || 0),
      Number(month.monthlyGoal || 0),
      Number(month.revenue || 0),
      Number(month.vat || 0),
      Number(month.grossRevenue || 0),
      Number(month.collected || 0),
      Number(month.invoicePending || 0),
      Number(month.percent || 0),
      Number(month.hoursWorked || 0),
      Number(month.hoursBilled || 0),
      Number(month.correctionCount || 0),
      cumulativeRevenue,
    ];
  });
  return [headers, ...rows];
}

export function serviceSalesNet(service) {
  const billableQuantity = fixedChargeService(service.description)
    ? Number(service.quantity ?? 1)
    : Number(service.estimated_minutes || 0) / 60;
  return billableQuantity * Number(service.unit_price || 0);
}

export function summarizeFinance({ invoices = [], payments = [], services = [], parts = [], invoicedWorkOrderIds = new Set() }) {
  const activeInvoices = invoices.filter((invoice) => ['issued', 'paid'].includes(invoice.status));
  const invoiceIds = new Set(activeInvoices.map((invoice) => invoice.id));
  const servicesByOrder = new Map();
  const partsByOrder = new Map();
  for (const service of services) {
    if (['rejected', 'removed'].includes(service.status)) continue;
    const bucket = servicesByOrder.get(service.work_order_id) || [];
    bucket.push(service);
    servicesByOrder.set(service.work_order_id, bucket);
  }
  for (const part of parts) {
    if (['rejected', 'removed'].includes(part.status)) continue;
    const bucket = partsByOrder.get(part.work_order_id) || [];
    bucket.push(part);
    partsByOrder.set(part.work_order_id, bucket);
  }

  const uniquePayments = new Map();
  for (const payment of payments) {
    if (payment.status !== 'accepted') continue;
    const key = payment.receipt_reference
      ? `receipt:${payment.receipt_reference}`
      : `payment:${payment.id}`;
    if (!uniquePayments.has(key)) uniquePayments.set(key, payment);
  }
  const collected = [...uniquePayments.values()].reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
  const invoicedRevenue = activeInvoices.reduce((sum, invoice) => sum + Number(invoice.subtotal || 0), 0);
  const vat = activeInvoices.reduce((sum, invoice) => sum + Number(invoice.vat_total || 0), 0);
  const countedReceiptOrders = new Set();
  const unverifiedReceipts = [];
  let receiptRevenue = 0;
  let receiptVat = 0;
  let receiptLabor = 0;
  let receiptParts = 0;
  let receiptPartsCost = 0;
  let dailyReceiptRevenue = 0;
  let receiptSalesCount = 0;

  for (const payment of uniquePayments.values()) {
    if (payment.invoice_id || !payment.work_order_id || invoicedWorkOrderIds.has(payment.work_order_id)) continue;
    if (countedReceiptOrders.has(payment.work_order_id)) {
      unverifiedReceipts.push({ ...payment, reason: 'Más de un recibo aceptado para la misma orden.' });
      continue;
    }
    countedReceiptOrders.add(payment.work_order_id);
    const orderServices = servicesByOrder.get(payment.work_order_id) || [];
    const orderParts = partsByOrder.get(payment.work_order_id) || [];
    const labor = orderServices.reduce((sum, service) => sum + serviceSalesNet(service), 0);
    const partSales = orderParts.reduce((sum, part) => sum + Number(part.quantity || 0) * Number(part.sale_price || 0), 0);
    const orderNet = labor + partSales;
    const expectedGross = Math.round(orderNet * 1.25);
    if (Math.round(Number(payment.amount || 0)) !== expectedGross) {
      unverifiedReceipts.push({ ...payment, expectedGross, reason: 'El recibo no coincide con las líneas actuales de la orden.' });
      continue;
    }
    receiptRevenue += orderNet;
    receiptVat += Number(payment.amount || 0) - orderNet;
    receiptLabor += labor;
    receiptParts += partSales;
    receiptPartsCost += orderParts.reduce((sum, part) => sum + Number(part.quantity || 0) * Number(part.actual_cost || 0), 0);
    receiptSalesCount += 1;
    if (payment.isToday) dailyReceiptRevenue += orderNet;
  }

  const dailyInvoices = activeInvoices.filter((invoice) => invoice.isToday);
  return {
    revenue: invoicedRevenue + receiptRevenue,
    invoicedRevenue,
    receiptRevenue,
    vat: vat + receiptVat,
    labor: receiptLabor,
    partsSales: receiptParts,
    partsCost: receiptPartsCost,
    collected,
    dailyRevenue: dailyInvoices.reduce((sum, invoice) => sum + Number(invoice.subtotal || 0), 0) + dailyReceiptRevenue,
    dailyCollected: [...uniquePayments.values()]
      .filter((payment) => payment.isToday)
      .reduce((sum, payment) => sum + Number(payment.amount || 0), 0),
    unverifiedReceipts,
    invoiceCount: activeInvoices.length,
    receiptSalesCount,
  };
}
