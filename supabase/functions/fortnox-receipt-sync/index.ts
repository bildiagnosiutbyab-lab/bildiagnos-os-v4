import { createClient } from 'npm:@supabase/supabase-js@2.49.1';
import { syncReceipt } from './accounting.mjs';
const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': 'https://bildiagnosiutbyab-lab.github.io', 'access-control-allow-methods': 'POST,OPTIONS', 'access-control-allow-headers': 'authorization,apikey,content-type,x-client-info' };
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
function checked(result: any) { if (result.error) throw new Error('database_operation_failed'); return result.data; }
export function fortnoxAPI(token: string) {
  const request = async (path: string, method = 'GET', body?: unknown) => {
    // Deliberately never retry writes. Read failures abort the duplicate scan.
    const response = await fetch('https://api.fortnox.se/3' + path, { method, headers: { authorization: 'Bearer ' + token, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error('fortnox_http_' + response.status);
    const data = await response.json();
    if (!data || typeof data !== 'object') throw new Error('fortnox_invalid_response');
    return data;
  };
  const read = async (v: any) => {
    if (!/^[A-Z0-9]{1,8}$/i.test(v.VoucherSeries) || !Number.isInteger(Number(v.VoucherNumber)) || Number(v.VoucherNumber) <= 0 || !Number.isInteger(Number(v.Year)) || Number(v.Year) <= 0) throw new Error('invalid_voucher_identity');
    const result = await request(`/vouchers/${encodeURIComponent(v.VoucherSeries)}/${v.VoucherNumber}?financialyear=${v.Year}`);
    if (!result.Voucher) throw new Error('voucher_detail_missing');
    return result.Voucher;
  };
  return {
    read,
    async preflight({ Voucher: v }: any) {
      const year = await request('/financialyears?date=' + v.TransactionDate);
      if (!Array.isArray(year.FinancialYears) || year.FinancialYears.length !== 1) throw new Error('financial_year_unavailable');
      for (const account of [...new Set(v.VoucherRows.map((r: any) => r.Account))]) {
        const a = (await request(`/accounts/${account}?financialyeardate=${v.TransactionDate}`)).Account;
        if (!a || ![true, 'true'].includes(a.Active) || Number(a.Number) !== account) throw new Error('account_inactive_or_missing');
      }
      const s = await request(`/voucherseries/${encodeURIComponent(v.VoucherSeries)}?financialyeardate=${v.TransactionDate}`);
      if (s.VoucherSeries?.Code !== v.VoucherSeries) throw new Error('voucher_series_unavailable');
    },
    async scan(date: string) {
      const found = new Map();
      // Each date uses its own financial year, including New Year boundaries.
      for (let offset = -3; offset <= 3; offset++) {
        const day = new Date(Date.parse(date + 'T12:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
        for (let page = 1; ; page++) {
          if (page > 10) throw new Error('duplicate_scan_incomplete');
          const q = new URLSearchParams({ financialyeardate: day, fromdate: day, todate: day, limit: '100', page: String(page) });
          const data = await request('/vouchers?' + q);
          if (!Array.isArray(data.Vouchers)) throw new Error('voucher_list_missing');
          for (const v of data.Vouchers) {
            if (!v.Year) throw new Error('voucher_year_missing');
            found.set(`${v.Year}/${v.VoucherSeries}/${v.VoucherNumber}`, v);
          }
          // Fail closed on a scan that cannot finish within the Edge Function budget.
          if (found.size > 150) throw new Error('duplicate_scan_incomplete');
          const meta = data.MetaInformation || {};
          if (meta['@TotalPages'] != null) {
            const pages = Number(meta['@TotalPages']);
            if (!Number.isInteger(pages) || pages < 0 || pages > 10) throw new Error('duplicate_scan_incomplete');
            if (page >= pages) break;
          } else if (data.Vouchers.length < 100) break;
        }
      }
      const details = [];
      for (const v of found.values()) {
        details.push(await read(v));
        await new Promise(resolve => setTimeout(resolve, 220));
      }
      return details;
    },
    async create(payload: unknown) { return (await request('/vouchers', 'POST', payload)).Voucher; },
  };
}
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return reply({ error: 'POST_required' }, 405);
  try {
    const body = await req.json().catch(() => null);
    if (!uuid(body?.paymentId) || !['preview', 'sync'].includes(body?.action)) return reply({ error: 'paymentId_and_action_required' }, 400);
    const url = Deno.env.get('SUPABASE_URL')!, anon = Deno.env.get('SUPABASE_ANON_KEY')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const bearer = req.headers.get('authorization') || '';
    const user = createClient(url, anon, { global: { headers: { Authorization: bearer } } });
    const { data: identity, error: authError } = await user.auth.getUser();
    if (authError || !identity.user) return reply({ error: 'authentication_required' }, 401);
    const db = createClient(url, key);
    // Use user RLS first; do not reveal another workshop's payment through the service client.
    const visible = await user.from('payments').select('id,workshop_id').eq('id', body.paymentId).maybeSingle();
    if (visible.error || !visible.data) return reply({ error: 'payment_not_accessible' }, 404);
    const membership = checked(await db.from('workshop_members').select('role').eq('workshop_id', visible.data.workshop_id).eq('user_id', identity.user.id).maybeSingle());
    if (!membership || !['owner', 'admin'].includes(membership.role)) return reply({ error: 'workshop_admin_required' }, 403);
    const workshop = visible.data.workshop_id;
    const payment = checked(await db.from('payments').select('*').eq('id', body.paymentId).eq('workshop_id', workshop).single());
    const job = checked(await db.from('fortnox_receipt_sync_jobs').select('*').eq('payment_id', payment.id).eq('workshop_id', workshop).single());
    if (['matched_existing', 'posted'].includes(job.status)) return reply({ ok: true, status: job.status, bankReconciled: Boolean(job.bank_reconciled_at) });
    const config = checked(await db.from('fortnox_receipt_accounting_config').select('*').eq('workshop_id', workshop).maybeSingle());
    if (!config || (body.action === 'sync' && !config.validated_at)) return reply({ ok: true, status: 'blocked', reason: 'accounting_configuration_not_validated', bankReconciled: false });
    const authz = checked(await db.from('fortnox_production_authorizations').select('tenant_id,company_name').eq('workshop_id', workshop).eq('status', 'verified').order('verified_at', { ascending: false }).limit(1).maybeSingle());
    if (!authz?.tenant_id || authz.company_name !== 'Bildiagnos i Utby AB') return reply({ error: 'verified_company_authorization_required' }, 409);
    const cid = Deno.env.get('FORTNOX_CLIENT_ID'), secret = Deno.env.get('FORTNOX_CLIENT_SECRET');
    if (!cid || !secret) return reply({ error: 'fortnox_configuration_unavailable' }, 503);
    const tr = await fetch('https://apps.fortnox.se/oauth-v1/token', { method: 'POST', headers: { authorization: 'Basic ' + btoa(cid + ':' + secret), 'content-type': 'application/x-www-form-urlencoded', TenantId: authz.tenant_id }, body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'bookkeeping' }), signal: AbortSignal.timeout(20000) });
    if (!tr.ok) return reply({ error: 'fortnox_bookkeeping_authorization_failed' }, 424);
    const token = (await tr.json()).access_token;
    if (!token) return reply({ error: 'fortnox_token_missing' }, 424);
    const result = await syncReceipt({ payment, job, config, api: fortnoxAPI(token), post: body.action === 'sync',
      checkInvoice: async () => {
        const invoices = checked(await db.from('invoices').select('id').eq('workshop_id', workshop).eq('work_order_id', payment.work_order_id).not('status', 'in', '(cancelled,credited)').limit(1));
        const jobs = checked(await db.from('fortnox_invoice_jobs').select('id').eq('workshop_id', workshop).eq('work_order_id', payment.work_order_id).limit(1));
        if (invoices.length || jobs.length) throw new Error('invoice_payment_requires_invoice_flow');
      },
      reserve: async () => {
        const row = checked(await db.from('fortnox_receipt_sync_jobs').update({ attempted_at: new Date().toISOString(), status: 'posting' }).eq('id', job.id).eq('workshop_id', workshop).eq('status', 'pending_review').is('attempted_at', null).is('posted_at', null).select('id').maybeSingle());
        return Boolean(row);
      },
      save: async (status: string, voucher: any) => {
        const update: any = { status };
        if (voucher) Object.assign(update, { fortnox_voucher_series: voucher.VoucherSeries, fortnox_voucher_number: Number(voucher.VoucherNumber), fortnox_financial_year: Number(voucher.Year), posted_at: job.posted_at || new Date().toISOString(), review_reason: null, error_message: null, reconciliation_basis: { source: 'verified_api_reference_and_rows', reference: job.source_reference, transaction_date: voucher.TransactionDate } });
        else update.error_message = 'post_result_requires_reconciliation';
        checked(await db.from('fortnox_receipt_sync_jobs').update(update).eq('id', job.id).eq('workshop_id', workshop));
      },
    });
    return reply({ ok: true, ...result, bankReconciled: false });
  } catch (e) {
    // Only controlled diagnostic codes reach the client, never tokens or API response bodies.
    const message = e instanceof Error ? e.message : '';
    return reply({ ok: false, error: /^[a-z][a-z0-9_]+$/.test(message) ? message : 'receipt_sync_failed', bankReconciled: false }, 409);
  }
});
