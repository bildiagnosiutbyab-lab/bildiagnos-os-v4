-- No historical totals are rewritten; no Fortnox calls or accounting movements occur here.
-- The queue/config already exist in production but were never committed to this repository.
create table if not exists public.fortnox_receipt_accounting_config (
 workshop_id uuid primary key references public.workshops(id) on delete cascade,
 swish_debit_account integer, zettle_clearing_account integer, sales_credit_account integer,
 vat_credit_account integer, rounding_account integer, voucher_series text,
 validated_at timestamptz, automatic_posting_enabled boolean not null default false,
 updated_at timestamptz not null default now()
);
create table if not exists public.fortnox_receipt_sync_jobs (
 id uuid primary key default gen_random_uuid(), workshop_id uuid not null,
 payment_id uuid not null unique references public.payments(id), work_order_id uuid,
 payment_method text not null, amount numeric(12,2) not null, status text not null default 'pending_review',
 source_reference text not null unique, fortnox_voucher_series text, fortnox_voucher_number integer,
 fortnox_financial_year integer, attempted_at timestamptz, posted_at timestamptz, error_message text,
 created_at timestamptz not null default now(), quote_total numeric(12,2), quote_vat numeric(12,2),
 rounding_delta numeric(12,2), review_reason text, reconciliation_basis jsonb
);
alter table public.fortnox_receipt_accounting_config add column if not exists zettle_sales_source text not null default 'unverified' check (zettle_sales_source in ('unverified','bildiagnos','external'));
alter table public.fortnox_receipt_accounting_config enable row level security;
alter table public.fortnox_receipt_sync_jobs enable row level security;
revoke all on public.fortnox_receipt_accounting_config, public.fortnox_receipt_sync_jobs from anon, authenticated;
grant all on public.fortnox_receipt_accounting_config, public.fortnox_receipt_sync_jobs to service_role;
-- Receipt and bank reconciliation are separate facts: a card sale is not a bank payout.
alter table public.fortnox_receipt_sync_jobs add column if not exists bank_reconciled_at timestamptz;
alter table public.payments add column if not exists accounting_snapshot jsonb;

create or replace function public.capture_receipt_accounting_snapshot()
returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
declare o public.work_orders; i public.invoices; rows_json jsonb; net numeric; tax numeric; total numeric;
begin
 if TG_OP='UPDATE' then
   if new.status='accepted' and old.status is distinct from 'accepted' then raise exception 'Confirm payments through the atomic payment workflow'; end if;
   if old.status='accepted' and (new.workshop_id,new.work_order_id,new.invoice_id,new.method,new.amount,new.accepted_at,new.receipt_reference,new.accounting_snapshot,new.customer_id,new.vehicle_id,new.status)
      is distinct from (old.workshop_id,old.work_order_id,old.invoice_id,old.method,old.amount,old.accepted_at,old.receipt_reference,old.accounting_snapshot,old.customer_id,old.vehicle_id,old.status) then
     raise exception 'Accepted payment is immutable; use an explicit reversal workflow';
   end if;
   return new;
 end if;
 if new.status<>'accepted' then
   new.accounting_snapshot:=null;
   return new;
 end if;
 -- Serializes both RPC and legacy clients, even if they submit simultaneously.
 select * into o from public.work_orders where id=new.work_order_id and workshop_id=new.workshop_id for update;
 if not found then raise exception 'Work order not accessible'; end if;
 if exists(select 1 from public.payments where work_order_id=o.id and status='accepted') then
   raise exception 'Ya existe un pago confirmado para esta orden. No se ha duplicado.';
 end if;
 if new.customer_id is distinct from o.customer_id or new.vehicle_id is distinct from o.vehicle_id then raise exception 'Payment customer/vehicle mismatch'; end if;
 if new.method not in ('Swish','Zettle / Kort','Faktura') or new.amount is null or new.amount<=0 or new.amount::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid payment'; end if;
 if new.invoice_id is not null then
   select * into i from public.invoices where id=new.invoice_id and work_order_id=o.id and workshop_id=o.workshop_id for update;
   if not found or i.status in ('paid','cancelled','credited') then raise exception 'Invoice not payable'; end if;
   select jsonb_agg(jsonb_build_object('item_type',item_type,'description',description,'quantity',quantity,'unit_price',unit_price,'vat_rate',case when vat_rate<=1 then vat_rate*100 else vat_rate end)) into rows_json
    from public.invoice_items where invoice_id=i.id and workshop_id=o.workshop_id;
 else
   select jsonb_agg(jsonb_build_object('item_type',item_type,'description',description,'quantity',qty,'unit_price',price,'vat_rate',case when rate<=1 then rate*100 else rate end)) into rows_json from (
    select 'service'::text item_type,description,case when lower(btrim(description)) ~ '^(miljöavgift|förbrukningsmaterial)' then coalesce(quantity,1) else coalesce(estimated_minutes,0)::numeric/60 end qty,unit_price price,vat_rate rate
    from public.work_order_services where work_order_id=o.id and workshop_id=o.workshop_id and status not in ('rejected','removed')
    union all
    select 'part'::text,description_snapshot,quantity,sale_price,vat_rate from public.work_order_parts where work_order_id=o.id and workshop_id=o.workshop_id and status not in ('rejected','removed')
   ) lines where qty<>0;
 end if;
 if rows_json is null or jsonb_array_length(rows_json)=0 then raise exception 'Payment requires itemized receipt'; end if;
 if exists(select 1 from jsonb_array_elements(rows_json) l where (l->>'quantity')::numeric<=0 or (l->>'unit_price') is null or (l->>'unit_price')::numeric<0 or (l->>'vat_rate') is null or (l->>'vat_rate')::numeric<>25) then
   raise exception 'Receipt requires verified 25 percent VAT and valid line amounts';
 end if;
 select round(sum((l->>'quantity')::numeric*(l->>'unit_price')::numeric),2) into net from jsonb_array_elements(rows_json) l;
 tax:=round(net*0.25,2); total:=net+tax;
 if net<=0 or new.amount<>round(total,0) then raise exception 'Payment amount differs from current receipt including rounding'; end if;
 if new.invoice_id is not null and (i.subtotal<>net or i.vat_total<>tax or i.total<>total) then raise exception 'Invoice VAT/total differs from itemized receipt'; end if;
 new.accepted_at:=now();
 -- Ignore any client supplied snapshot. Never derive the breakdown from the last quote.
 new.accounting_snapshot:=jsonb_build_object('version',1,'basis',case when new.invoice_id is null then 'live_order' else 'invoice' end,
   'invoice_id',new.invoice_id,'subtotal',net,'vat',tax,'vat_rate',25,'total',total,'rounding',new.amount-total,'lines',rows_json);
 return new;
end $$;
revoke all on function public.capture_receipt_accounting_snapshot() from public, anon, authenticated;
drop trigger if exists capture_receipt_snapshot on public.payments;
create trigger capture_receipt_snapshot before insert or update on public.payments for each row execute function public.capture_receipt_accounting_snapshot();

-- Trigger-only privileged writer. The caller cannot supply queue totals or status.
create or replace function public.enqueue_fortnox_receipt_from_payment()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
 if new.status='accepted' and new.amount>0 and new.method in ('Swish','Zettle / Kort') then
   if auth.uid() is not null and not public.is_workshop_member(new.workshop_id) then raise exception 'Workshop membership required'; end if;
   insert into public.fortnox_receipt_sync_jobs
    (workshop_id,payment_id,work_order_id,payment_method,amount,status,source_reference,quote_total,quote_vat,rounding_delta,review_reason)
   values(new.workshop_id,new.id,new.work_order_id,new.method,new.amount,'pending_review','BOS-PAY-'||new.id::text,
     (new.accounting_snapshot->>'total')::numeric,(new.accounting_snapshot->>'vat')::numeric,(new.accounting_snapshot->>'rounding')::numeric,
     case when new.invoice_id is not null then 'invoice_payment_requires_invoice_flow' when new.accounting_snapshot is null then 'missing_verified_snapshot' end)
   on conflict(payment_id) do nothing;
 end if;
 return new;
end $$;
revoke all on function public.enqueue_fortnox_receipt_from_payment() from public, anon, authenticated;
drop trigger if exists fortnox_receipt_queue_after_payment on public.payments;
create trigger fortnox_receipt_queue_after_payment after insert on public.payments for each row execute function public.enqueue_fortnox_receipt_from_payment();

-- Payment, snapshot, queue, order status and history commit or roll back together.
create or replace function public.confirm_commercial_payment(p_order_id uuid,p_method text,p_amount numeric,p_reference text default null,p_invoice_id uuid default null)
returns public.payments language plpgsql security invoker set search_path = public, pg_temp as $$
declare o public.work_orders; p public.payments;
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 select * into o from public.work_orders where id=p_order_id for update;
 if not found or not public.is_workshop_member(o.workshop_id) then raise exception 'Work order not accessible'; end if;
 if p_amount is null or p_amount<>round(p_amount,2) then raise exception 'Invalid payment precision'; end if;
 insert into public.payments(workshop_id,work_order_id,invoice_id,customer_id,vehicle_id,method,amount,status,external_reference,receipt_reference,created_by)
 values(o.workshop_id,o.id,p_invoice_id,o.customer_id,o.vehicle_id,p_method,p_amount,'accepted',nullif(btrim(p_reference),''),'KV-'||o.order_number,auth.uid()) returning * into p;
 if p_invoice_id is not null then update public.invoices set status='paid' where id=p_invoice_id and workshop_id=o.workshop_id; end if;
 update public.work_orders set status_code='paid',completed_at=coalesce(completed_at,p.accepted_at),updated_at=p.accepted_at,version=coalesce(version,0)+1 where id=o.id;
 if o.status_code is distinct from 'paid' then
   insert into public.order_status_history(workshop_id,work_order_id,from_status,to_status,reason,source)
   values(o.workshop_id,o.id,o.status_code,'paid','Betalning registrerad','commercial_payment');
 end if;
 return p;
end $$;
revoke all on function public.confirm_commercial_payment(uuid,text,numeric,text,uuid) from public, anon;
grant execute on function public.confirm_commercial_payment(uuid,text,numeric,text,uuid) to authenticated;
