import { syncReceiptWithFortnox } from './receiptFortnoxSync.mjs';
export { syncReceiptWithFortnox } from './receiptFortnoxSync.mjs';
import { supabase } from './supabaseClient.js';

const VAT_RATE = 0.25;

// Fixed environmental/consumable charges are amounts per item, not labor hours.
export function isFixedChargeService(description) {
  return /^(miljöavgift|förbrukningsmaterial)\b/i.test(String(description || '').trim());
}

function laborFields(description, hours, rate) {
  const minutes = Math.round(hours * 60);
  if (isFixedChargeService(description) || minutes % 3 === 0 || !Number.isFinite(minutes)) {
    return { description, quantity: hours, unit_price: rate };
  }
  // Three decimal places cannot represent this duration. Bill one operation at its exact cent amount.
  const amount = Math.round(minutes * Math.round(rate * 100) / 60) / 100;
  const duration = [minutes >= 60 && Math.floor(minutes / 60) + ' h', minutes % 60 + ' min'].filter(Boolean).join(' ');
  return { description: description + ' · ' + duration + ' à ' + rate.toLocaleString('sv-SE') + ' kr/h', quantity: 1, unit_price: amount };
}

export function serviceBillableQuantity(service) {
  return isFixedChargeService(service.description)
    ? Number(service.quantity ?? 1)
    : Number(service.estimated_minutes || 0) / 60;
}

export function normalizeVatRate(value) {
  const rate = Number(value ?? VAT_RATE);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('Invalid VAT rate');
  return rate > 1 ? rate / 100 : rate;
}

function throwIfError(error) {
  if (error) throw error;
}

async function invoiceFunctionError(result, fallback) {
  if (result.data?.error) return result.data.error;
  try { const body = await result.error?.context?.json(); if (body?.error) return body.error; } catch {}
  return result.error?.message || fallback;
}

function quoteTotals(items) {
  const subtotal = items.reduce(
    (sum, item) => sum + Number(item.quantity ?? 1) * Number(item.unit_price || 0),
    0
  );
  const vatTotal = items.reduce(
    (sum, item) => sum + Number(item.quantity ?? 1) * Number(item.unit_price || 0) * normalizeVatRate(item.vat_rate),
    0
  );
  return { subtotal, vatTotal, total: subtotal + vatTotal };
}

async function refreshQuoteTotals(quoteIds) {
  const uniqueIds = [...new Set((quoteIds || []).filter(Boolean))];
  await Promise.all(uniqueIds.map(async (quoteId) => {
    const { data: items, error: itemsError } = await supabase
      .from('quote_items')
      .select('quantity,unit_price,vat_rate')
      .eq('quote_id', quoteId);
    throwIfError(itemsError);
    const totals = (items || []).reduce((result, item) => {
      const net = Number(item.quantity || 0) * Number(item.unit_price || 0);
      const vatRate = normalizeVatRate(item.vat_rate);
      const vat = net * vatRate;
      result.subtotal += net;
      result.vatTotal += vat;
      result.total += net + vat;
      return result;
    }, { total: 0, subtotal: 0, vatTotal: 0 });
    const { error: quoteError } = await supabase.from('quotes').update({
      total: totals.total,
      subtotal: totals.subtotal,
      vat_total: totals.vatTotal,
    }).eq('id', quoteId);
    throwIfError(quoteError);
  }));
}

async function linkedQuotes(column, id) {
  const { data, error } = await supabase.from('quote_items').select('quote_id').eq(column, id);
  throwIfError(error);
  const quoteIds = [...new Set((data || []).map((item) => item.quote_id))];
  if (!quoteIds.length) return { editableIds: [], lockedIds: [] };
  const { data: quotes, error: quotesError } = await supabase.from('quotes').select('id,status').in('id', quoteIds);
  throwIfError(quotesError);
  const editableStatuses = new Set(['draft', 'prepared', 'pending_approval']);
  return {
    editableIds: (quotes || []).filter((quote) => editableStatuses.has(quote.status)).map((quote) => quote.id),
    lockedIds: (quotes || []).filter((quote) => !editableStatuses.has(quote.status)).map((quote) => quote.id),
  };
}

export async function loadCommercialOrder(orderId) {
  const { data: workOrder, error: orderError } = await supabase
    .from('work_orders')
    .select('*')
    .eq('id', orderId)
    .single();
  throwIfError(orderError);

  const [servicesResult, partsResult, quotesResult, invoicesResult, paymentsResult, vehicleResult] =
    await Promise.all([
      supabase.from('work_order_services').select('*').eq('work_order_id', orderId).order('sort_order'),
      supabase.from('work_order_parts').select('*').eq('work_order_id', orderId).order('created_at'),
      supabase.from('quotes').select('*').eq('work_order_id', orderId).order('created_at', { ascending: false }),
      supabase.from('invoices').select('*').eq('work_order_id', orderId).order('created_at', { ascending: false }),
      supabase.from('payments').select('*').eq('work_order_id', orderId).order('created_at', { ascending: false }),
      workOrder.vehicle_id
        ? supabase.from('vehicles').select('*').eq('id', workOrder.vehicle_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);

  [servicesResult, partsResult, quotesResult, invoicesResult, paymentsResult, vehicleResult].forEach((result) =>
    throwIfError(result.error)
  );

  const quoteIds = (quotesResult.data || []).map((quote) => quote.id);
  const invoiceIds = (invoicesResult.data || []).map((invoice) => invoice.id);
  const [quoteItemsResult, invoiceItemsResult] = await Promise.all([
    quoteIds.length
      ? supabase.from('quote_items').select('*').in('quote_id', quoteIds)
      : Promise.resolve({ data: [], error: null }),
    invoiceIds.length
      ? supabase.from('invoice_items').select('*').in('invoice_id', invoiceIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  throwIfError(quoteItemsResult.error);
  throwIfError(invoiceItemsResult.error);

  let productionJob = null, productionDocument = null, documentError = '';
  try {
    const status = await supabase.functions.invoke('fortnox-production-invoice', { body: { action: 'status', workOrderId: orderId } });
    if (status.error || !status.data?.ok) throw new Error(await invoiceFunctionError(status, 'No se pudo comprobar la factura oficial.'));
    productionJob = status.data.job;
    if (productionJob?.documentNumber) {
      const result = await supabase.functions.invoke('fortnox-production-invoice', { body: { action: 'document', workOrderId: orderId } });
      if (result.error || !result.data?.ok || !result.data?.document) throw new Error(await invoiceFunctionError(result, 'No se pudo obtener la factura oficial.'));
      productionDocument = result.data.document;
    } else if (productionJob && productionJob.status !== 'reconciled') {
      throw new Error('Operación Fortnox pendiente de conciliación; impresión bloqueada.');
    }
  } catch (error) { documentError = error.message; }

  return {
    workOrder,
    services: servicesResult.data || [],
    parts: partsResult.data || [],
    quotes: quotesResult.data || [],
    quoteItems: quoteItemsResult.data || [],
    invoices: invoicesResult.data || [],
    invoiceItems: invoiceItemsResult.data || [],
    payments: paymentsResult.data || [],
    vehicle: vehicleResult.data || null,
    productionJob, productionDocument, documentError,
  };
}

export async function addCommercialService(context, input) {
  const { workOrder } = context;
  const { error } = await supabase.from('work_order_services').insert({
    workshop_id: workOrder.workshop_id,
    work_order_id: workOrder.id,
    description: input.description.trim(),
    quantity: Number(input.quantity || 1),
    estimated_minutes: Math.round(Number(input.hours || 0) * 60) || null,
    unit_price: Number(input.unitPrice || 0),
    vat_rate: VAT_RATE,
    status: 'quote',
    sort_order: context.services.length,
  });
  throwIfError(error);
}

export async function addCommercialPart(context, input) {
  const { workOrder } = context;
  const { error } = await supabase.from('work_order_parts').insert({
    workshop_id: workOrder.workshop_id,
    work_order_id: workOrder.id,
    part_number_snapshot: input.partNumber.trim() || null,
    description_snapshot: input.description.trim(),
    quantity: Number(input.quantity || 1),
    actual_cost: input.cost === '' ? null : Number(input.cost || 0),
    sale_price: Number(input.salePrice || 0),
    discount_percent: input.discount === '' ? null : Number(input.discount || 0),
    vat_rate: VAT_RATE,
    status: 'quote',
  });
  throwIfError(error);
}

export async function updateCommercialService(id, input) {
  const description = String(input.description || '').trim();
  const hours = Number(input.hours);
  const unitPrice = Number(input.unitPrice);
  if (!description) throw new Error('El trabajo necesita una descripción.');
  if (!Number.isFinite(hours) || hours < 0) throw new Error('Las horas deben ser cero o mayores.');
  if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new Error('El precio debe ser cero o mayor.');

  const { data: existing, error: existingError } = await supabase.from('work_order_services').select('description,quantity').eq('id', id).single();
  throwIfError(existingError);
  const fixedCharge = isFixedChargeService(existing.description) || isFixedChargeService(description);
  const quoteLinks = await linkedQuotes('service_id', id);
  const { error } = await supabase.from('work_order_services').update({
    description,
    ...(fixedCharge ? { quantity: hours, estimated_minutes: null } : { estimated_minutes: Math.round(hours * 60) }),
    unit_price: unitPrice,
  }).eq('id', id);
  throwIfError(error);
  if (quoteLinks.editableIds.length) {
    const { error: lineError } = await supabase.from('quote_items').update({
      ...laborFields(description, fixedCharge ? hours : Math.round(hours * 60) / 60, unitPrice),
    }).eq('service_id', id).in('quote_id', quoteLinks.editableIds);
    throwIfError(lineError);
  }
  await refreshQuoteTotals(quoteLinks.editableIds);
}

export async function updateCommercialPart(id, input) {
  const description = String(input.description || '').trim();
  const quantity = Number(input.quantity);
  const salePrice = Number(input.salePrice);
  const cost = input.cost === '' || input.cost === null ? null : Number(input.cost);
  const discount = input.discount === '' || input.discount === null ? null : Number(input.discount);
  if (!description) throw new Error('La pieza necesita una descripción.');
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('La cantidad debe ser mayor que cero.');
  if (!Number.isFinite(salePrice) || salePrice < 0) throw new Error('El precio debe ser cero o mayor.');
  if (cost !== null && (!Number.isFinite(cost) || cost < 0)) throw new Error('El coste debe ser cero o mayor.');
  if (discount !== null && (!Number.isFinite(discount) || discount < 0 || discount > 100)) throw new Error('El descuento debe estar entre 0 y 100%.');

  const partNumber = String(input.partNumber || '').trim() || null;
  const quoteDescription = [partNumber, description].filter(Boolean).join(' · ');
  const quoteLinks = await linkedQuotes('part_line_id', id);
  const { error } = await supabase.from('work_order_parts').update({
    part_number_snapshot: partNumber,
    description_snapshot: description,
    quantity,
    actual_cost: cost,
    sale_price: salePrice,
    discount_percent: discount,
  }).eq('id', id);
  throwIfError(error);
  if (quoteLinks.editableIds.length) {
    const { error: lineError } = await supabase.from('quote_items').update({
      description: quoteDescription,
      quantity,
      unit_price: salePrice,
    }).eq('part_line_id', id).in('quote_id', quoteLinks.editableIds);
    throwIfError(lineError);
  }
  await refreshQuoteTotals(quoteLinks.editableIds);
}

export async function updateCommercialOrderVehicle({ workOrderId, vehicle }) {
  if (!workOrderId) throw new Error('La orden aún no está guardada en Supabase');
  if (!vehicle || !Object.values(vehicle).some((value) => value !== null && value !== undefined && String(value).trim() !== '')) {
    throw new Error('No hay datos del vehículo para guardar.');
  }
  const current = await loadCommercialOrder(workOrderId);
  const vehicleId = current.workOrder.vehicle_id;
  if (!vehicleId) throw new Error('La orden no tiene un vehículo relacionado.');

  const description = vehicle.description || [vehicle.make, vehicle.model, vehicle.modelYear].filter(Boolean).join(' ');
  const patch = {
    ...(vehicle.make ? { make: vehicle.make } : {}),
    ...(vehicle.model ? { model: vehicle.model } : {}),
    ...(vehicle.modelYear ? { model_year: Number(vehicle.modelYear) } : {}),
    ...(vehicle.vin ? { vin: vehicle.vin } : {}),
    ...(vehicle.engine ? { engine: vehicle.engine } : {}),
    ...(vehicle.fuelType ? { fuel_type: vehicle.fuelType } : {}),
    ...(description ? { raw_description: description } : {}),
    updated_at: new Date().toISOString(),
  };
  const { error: vehicleError } = await supabase.from('vehicles').update(patch).eq('id', vehicleId);
  throwIfError(vehicleError);
  if (description) {
    const { error: orderVehicleError } = await supabase.from('work_orders').update({
      vehicle_snapshot: description,
      updated_at: new Date().toISOString(),
    }).eq('id', workOrderId);
    throwIfError(orderVehicleError);
  }
}

export async function importCatalogOrderItems({ workOrderId, source, plate, vehicle, parts, laborItems }) {
  const { data, error } = await supabase.rpc('import_catalog_order_items', {
    p_work_order_id: workOrderId, p_source: source, p_plate: plate || null,
    p_parts: parts, p_labor_items: laborItems,
  });
  throwIfError(error);

  if (vehicle && Object.values(vehicle).some((value) => value !== null && value !== undefined && String(value).trim() !== '')) {
    await updateCommercialOrderVehicle({ workOrderId, vehicle });
  }

  // Keep an existing editable quote synchronized with the persisted import.
  // Labor quantity must use estimated_minutes / 60, not service quantity (1).
  const context = await loadCommercialOrder(workOrderId);
  const quote = context.quotes[0];
  if (quote && ['draft', 'prepared', 'pending_approval'].includes(quote.status)) {
    await prepareCommercialQuote(context, {
      notes: quote.notes || '',
      variablePrice: Boolean(quote.variable_price),
      warrantyEnabled: Boolean(quote.warranty_enabled),
      warrantyMonths: String(quote.warranty_months ?? 3),
      warrantyKm: String(quote.warranty_km ?? 1000),
      documentLanguage: quote.document_language || 'sv',
    });
  }

  return data;
}

function commercialLines(context) {
  const services = context.services
    .filter((item) => !['rejected', 'removed'].includes(item.status))
    .map((item) => ({
      item_type: 'service',
      ...laborFields(item.description, serviceBillableQuantity(item), Number(item.unit_price || 0)),
      vat_rate: normalizeVatRate(item.vat_rate),
      service_id: item.id,
      part_line_id: null,
    }));
  const parts = context.parts
    .filter((item) => !['rejected', 'removed'].includes(item.status))
    .map((item) => ({
      item_type: 'part',
      description: [item.part_number_snapshot, item.description_snapshot].filter(Boolean).join(' · '),
      quantity: Number(item.quantity || 1),
      unit_price: Number(item.sale_price || 0),
      vat_rate: normalizeVatRate(item.vat_rate),
      service_id: null,
      part_line_id: item.id,
    }));
  return [...services, ...parts];
}

export function currentOrderAmounts(context) {
  const lines = context ? commercialLines(context) : [];
  const totals = quoteTotals(lines);
  return { count: lines.length, subtotal: Math.round(totals.subtotal * 100) / 100,
    vat: Math.round(totals.vatTotal * 100) / 100, total: Math.round(totals.total * 100) / 100 };
}

export async function prepareCommercialQuote(context, settings) {
  const { workOrder } = context;
  const lines = commercialLines(context);
  const activeServiceIds = context.services.filter((item) => !['rejected', 'removed'].includes(item.status)).map((item) => item.id);
  const activePartIds = context.parts.filter((item) => !['rejected', 'removed'].includes(item.status)).map((item) => item.id);
  if (!lines.length) throw new Error('Añade al menos una operación o una pieza antes de preparar la cotización.');
  const totals = quoteTotals(lines);
  // Only reuse an editable quote. Once a quote is approved/rejected it is historical;
  // new or changed order lines must produce a fresh revision so labor/parts cannot disappear.
  const lastQuote = context.quotes.find((item) =>
    ['draft', 'prepared', 'pending_approval'].includes(item.status)
  ) || context.quotes[0];
  const quotePayload = {
    workshop_id: workOrder.workshop_id,
    work_order_id: workOrder.id,
    customer_id: workOrder.customer_id,
    vehicle_id: workOrder.vehicle_id,
    status: 'prepared',
    prepared_at: new Date().toISOString(),
    rejected_at: null,
    approved_at: null,
    subtotal: totals.subtotal,
    vat_total: totals.vatTotal,
    total: totals.total,
    notes: settings.notes || null,
    variable_price: Boolean(settings.variablePrice),
    warranty_enabled: Boolean(settings.warrantyEnabled),
    warranty_months: settings.warrantyEnabled ? Number(settings.warrantyMonths || 0) : null,
    warranty_km: settings.warrantyEnabled ? Number(settings.warrantyKm || 0) : null,
    document_language: settings.documentLanguage || 'sv',
  };

  let quote;
  if (lastQuote && ['draft', 'prepared', 'pending_approval'].includes(lastQuote.status)) {
    const { data, error } = await supabase
      .from('quotes')
      .update(quotePayload)
      .eq('id', lastQuote.id)
      .select()
      .single();
    throwIfError(error);
    quote = data;
    const { error: deleteError } = await supabase.from('quote_items').delete().eq('quote_id', quote.id);
    throwIfError(deleteError);
  } else {
    const { data, error } = await supabase
      .from('quotes')
      .insert({ ...quotePayload, revision: (lastQuote?.revision || 0) + 1 })
      .select()
      .single();
    throwIfError(error);
    quote = data;
  }

  const { error: itemsError } = await supabase
    .from('quote_items')
    .insert(lines.map((line) => ({ ...line, workshop_id: workOrder.workshop_id, quote_id: quote.id })));
  throwIfError(itemsError);

  await Promise.all([
    activeServiceIds.length
      ? supabase.from('work_order_services').update({ status: 'pending_approval' }).in('id', activeServiceIds)
      : Promise.resolve({ error: null }),
    activePartIds.length
      ? supabase.from('work_order_parts').update({ status: 'pending_approval' }).in('id', activePartIds)
      : Promise.resolve({ error: null }),
  ].map(async (result) => throwIfError((await result).error)));

  return quote;
}

export async function decideCommercialQuote(context, decision) {
  const quote = context.quotes[0];
  if (!quote) throw new Error('Primero prepara una cotización.');
  const now = new Date().toISOString();
  const approved = decision === 'approved';
  const { error: quoteError } = await supabase
    .from('quotes')
    .update({ status: decision, approved_at: approved ? now : null, rejected_at: approved ? null : now })
    .eq('id', quote.id);
  throwIfError(quoteError);

  const quoteLines = context.quoteItems.filter((item) => item.quote_id === quote.id);
  const serviceIds = quoteLines.map((item) => item.service_id).filter(Boolean);
  const partIds = quoteLines.map((item) => item.part_line_id).filter(Boolean);
  const status = approved ? 'approved' : 'rejected';
  const results = await Promise.all([
    serviceIds.length ? supabase.from('work_order_services').update({ status }).in('id', serviceIds) : Promise.resolve({ error: null }),
    partIds.length ? supabase.from('work_order_parts').update({ status }).in('id', partIds) : Promise.resolve({ error: null }),
  ]);
  results.forEach((result) => throwIfError(result.error));

  if (approved) {
    const { error: orderError } = await supabase
      .from('work_orders')
      .update({ status_code: partIds.length ? 'waiting_parts' : 'repair', updated_at: now })
      .eq('id', context.workOrder.id);
    throwIfError(orderError);
  }
}

export async function markApprovedPartsOrdered(context) {
  const partIds = context.parts.filter((part) => part.status === 'approved').map((part) => part.id);
  if (!partIds.length) throw new Error('No hay piezas aprobadas para pedir.');
  const { error } = await supabase.from('work_order_parts').update({ status: 'ordered' }).in('id', partIds);
  throwIfError(error);
}

export async function createCommercialInvoice(context, form) {
  const existingInvoice = context.invoices.find((item) => !['cancelled', 'credited'].includes(item.status));
  if (existingInvoice) throw new Error('Det finns redan en faktura för denna arbetsorder. Öppna den befintliga fakturan i stället.');
  const quote = context.quotes.find((item) => item.status === 'approved');
  if (!quote) throw new Error('Offerten måste vara godkänd innan fakturan skapas.');
  const lines = context.quoteItems.filter((item) => item.quote_id === quote.id);
  if (!lines.length) throw new Error('Offerten saknar fakturerbara rader.');
  const { workOrder } = context;
  const { data: invoice, error: invoiceError } = await supabase
    .from('invoices')
    .insert({
      workshop_id: workOrder.workshop_id,
      work_order_id: workOrder.id,
      customer_id: workOrder.customer_id,
      vehicle_id: workOrder.vehicle_id,
      status: 'issued',
      issued_at: new Date().toISOString(),
      due_at: form.dueDate ? new Date(`${form.dueDate}T12:00:00`).toISOString() : null,
      subtotal: quote.subtotal,
      vat_total: quote.vat_total,
      total: quote.total,
      billing_snapshot: {
        email: form.email || null,
        reference: form.reference || null,
        ocr: form.ocr || null,
        notes: form.notes || null,
        customer: workOrder.customer_name_snapshot,
        plate: workOrder.plate_snapshot,
        vehicle: workOrder.vehicle_snapshot,
      },
    })
    .select()
    .single();
  throwIfError(invoiceError);
  const { error: linesError } = await supabase.from('invoice_items').insert(
    lines.map((line) => ({
      workshop_id: workOrder.workshop_id,
      invoice_id: invoice.id,
      item_type: line.item_type,
      description: line.description,
      quantity: line.quantity,
      unit_price: line.unit_price,
      vat_rate: line.vat_rate,
      service_id: line.service_id,
      part_line_id: line.part_line_id,
    }))
  );
  throwIfError(linesError);
  return invoice;
}

export async function confirmCommercialPayment(context, form) {
  const { workOrder } = context;
  const invoice = form.invoiceId ? context.invoices.find((item) => item.id === form.invoiceId) : null;
  if (invoice?.status === 'paid') throw new Error('Fakturan är redan betald.');
  // Always check the database, not only the potentially stale UI context.
  const { data: recorded, error: recordedError } = await supabase
    .from('payments').select('id,amount,status')
    .eq('work_order_id', workOrder.id).eq('status', 'accepted');
  throwIfError(recordedError);
  if (recorded?.length) throw new Error('Ya existe un pago confirmado para esta orden. No se ha duplicado.');
  const { data: services, error: serviceError } = await supabase.from('work_order_services')
    .select('description,quantity,estimated_minutes,unit_price,status').eq('work_order_id', workOrder.id);
  throwIfError(serviceError);
  const { data: parts, error: partsError } = await supabase.from('work_order_parts')
    .select('quantity,sale_price,status').eq('work_order_id', workOrder.id);
  throwIfError(partsError);
  const net = (services || []).filter(x => !['rejected','removed'].includes(x.status))
    .reduce((sum,x)=>sum+serviceBillableQuantity(x)*Number(x.unit_price||0),0)
    +(parts || []).filter(x => !['rejected','removed'].includes(x.status))
    .reduce((sum,x)=>sum+Number(x.quantity||0)*Number(x.sale_price||0),0);
  const expectedAmount = Math.round(Number(invoice?.total ?? net * 1.25));
  const enteredAmount = Number(form.amount);
  if (!Number.isFinite(enteredAmount) || Math.abs(enteredAmount - expectedAmount) > 0.005) {
    throw new Error(`Beloppet ska vara ${expectedAmount.toFixed(2)} kr inklusive moms.`);
  }
  const receiptReference = `KV-${invoice?.invoice_number || workOrder.order_number}`;
  const acceptedAt = new Date().toISOString();
  const { data: payment, error } = await supabase
    .from('payments')
    .insert({
      workshop_id: workOrder.workshop_id,
      invoice_id: invoice?.id || null,
      work_order_id: workOrder.id,
      customer_id: workOrder.customer_id,
      vehicle_id: workOrder.vehicle_id,
      method: form.method,
      amount: enteredAmount,
      status: 'accepted',
      external_reference: form.reference || null,
      receipt_reference: receiptReference,
      accepted_at: acceptedAt,
    })
    .select()
    .single();
  throwIfError(error);

  if (invoice) {
    const { error: invoiceError } = await supabase.from('invoices').update({ status: 'paid' }).eq('id', invoice.id);
    throwIfError(invoiceError);
  }

  const nextVersion = Number(workOrder.version || 0) + 1;
  const { error: orderError } = await supabase
    .from('work_orders')
    .update({ status_code: 'paid', completed_at: workOrder.completed_at || acceptedAt, updated_at: acceptedAt, version: nextVersion })
    .eq('id', workOrder.id);
  throwIfError(orderError);

  if (workOrder.status_code !== 'paid') {
    const { error: historyError } = await supabase.from('order_status_history').insert({
      workshop_id: workOrder.workshop_id,
      work_order_id: workOrder.id,
      from_status: workOrder.status_code || null,
      to_status: 'paid',
      reason: 'Betalning registrerad',
      source: 'commercial_payment',
    });
    throwIfError(historyError);
  }

  const fortnox_sync = await syncReceiptWithFortnox(payment);
  return { ...payment, fortnox_sync };
}

export async function removeCommercialService(id) {
  const quoteLinks = await linkedQuotes('service_id', id);
  if (quoteLinks.editableIds.length) {
    const { error: quoteError } = await supabase.from('quote_items').delete().eq('service_id', id).in('quote_id', quoteLinks.editableIds);
    throwIfError(quoteError);
  }
  const { count, error: invoiceError } = await supabase.from('invoice_items').select('id', { count: 'exact', head: true }).eq('service_id', id);
  throwIfError(invoiceError);
  const referencedHistorically = quoteLinks.lockedIds.length > 0 || Number(count || 0) > 0;
  const result = referencedHistorically
    ? await supabase.from('work_order_services').update({ status: 'removed' }).eq('id', id)
    : await supabase.from('work_order_services').delete().eq('id', id);
  throwIfError(result.error);
  await refreshQuoteTotals(quoteLinks.editableIds);
}
export async function removeCommercialPart(id) {
  const quoteLinks = await linkedQuotes('part_line_id', id);
  if (quoteLinks.editableIds.length) {
    const { error: quoteError } = await supabase.from('quote_items').delete().eq('part_line_id', id).in('quote_id', quoteLinks.editableIds);
    throwIfError(quoteError);
  }
  const { count, error: invoiceError } = await supabase.from('invoice_items').select('id', { count: 'exact', head: true }).eq('part_line_id', id);
  throwIfError(invoiceError);
  const referencedHistorically = quoteLinks.lockedIds.length > 0 || Number(count || 0) > 0;
  const result = referencedHistorically
    ? await supabase.from('work_order_parts').update({ status: 'removed' }).eq('id', id)
    : await supabase.from('work_order_parts').delete().eq('id', id);
  throwIfError(result.error);
  await refreshQuoteTotals(quoteLinks.editableIds);
}


export async function loadSupplierDeliveryNotes(workOrderId) {
  const { data: notes, error } = await supabase
    .from('supplier_delivery_notes')
    .select('*, supplier_delivery_note_lines(*)')
    .eq('work_order_id', workOrderId)
    .order('created_at', { ascending: false });
  throwIfError(error);
  return notes || [];
}

export async function confirmSupplierDeliveryNote(workOrderId, note, lines, sourceFile = null) {
  if (!workOrderId) throw new Error('La orden no está disponible.');
  if (!note?.supplierName?.trim()) throw new Error('Revisa el proveedor antes de confirmar.');
  if (!Array.isArray(lines) || !lines.length) throw new Error('No hay líneas para confirmar.');

  const payloadLines = lines.map((line) => ({
    supplierPartNumber: line.supplierPartNumber || '',
    description: line.description || '',
    quantity: Number(line.quantity || 1),
    listUnitPriceExVat: line.listUnitPriceExVat === '' || line.listUnitPriceExVat == null ? null : Number(line.listUnitPriceExVat),
    discountPercent: line.discountPercent === '' || line.discountPercent == null ? null : Number(line.discountPercent),
    netUnitCostExVat: line.netUnitCostExVat === '' || line.netUnitCostExVat == null ? null : Number(line.netUnitCostExVat),
    lineNetExVat: line.lineNetExVat === '' || line.lineNetExVat == null ? null : Number(line.lineNetExVat),
    vatRate: line.vatRate === '' || line.vatRate == null ? null : Number(line.vatRate),
    workOrderPartId: line.workOrderPartId || null,
    manualMatch: Boolean(line.manualMatch),
  }));

  const { data, error } = await supabase.rpc('confirm_supplier_delivery_note', {
    p_work_order_id: workOrderId,
    p_supplier_name: note.supplierName.trim(),
    p_document_number: note.documentNumber || null,
    p_document_date: note.documentDate || null,
    p_currency: note.currency || 'SEK',
    p_subtotal_ex_vat: note.subtotalExVat == null || note.subtotalExVat === '' ? null : Number(note.subtotalExVat),
    p_vat_total: note.vatTotal == null || note.vatTotal === '' ? null : Number(note.vatTotal),
    p_total_inc_vat: note.totalIncVat == null || note.totalIncVat === '' ? null : Number(note.totalIncVat),
    p_storage_bucket: null,
    p_storage_path: null,
    p_file_name: sourceFile?.name || null,
    p_mime_type: sourceFile?.type || null,
    p_raw_extraction: note,
    p_lines: payloadLines,
  });
  throwIfError(error);
  return data;
}


export async function loadDailyProfitability(day = new Date()) {
  const localDay = typeof day === 'string'
    ? day
    : [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
  const { data, error } = await supabase.rpc('daily_profitability', { p_day: localDay });
  throwIfError(error);
  const row = Array.isArray(data) ? data[0] : null;
  const target = 4500;
  const contribution = Number(row?.contribution || 0);
  return {
    day: localDay,
    target,
    laborSales: Number(row?.labor_sales || 0),
    partsSales: Number(row?.parts_sales || 0),
    verifiedPartsCost: Number(row?.verified_parts_cost || 0),
    verifiedPartsSales: Number(row?.verified_parts_sales || 0),
    unverifiedPartsSales: Number(row?.unverified_parts_sales || 0),
    verifiedPartLines: Number(row?.verified_part_lines || 0),
    unverifiedPartLines: Number(row?.unverified_part_lines || 0),
    contribution,
    remaining: Math.max(0, target - contribution),
    progress: target > 0 ? contribution / target : 0,
  };
}
