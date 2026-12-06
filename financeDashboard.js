const STOCKHOLM = 'Europe/Stockholm';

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

export function fixedChargeService(description) {
  return /^(miljöavgift|förbrukningsmaterial)\b/i.test(String(description || '').trim());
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
