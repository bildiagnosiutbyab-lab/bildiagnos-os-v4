import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { syncReceipt } from '../supabase/functions/fortnox-receipt-sync/accounting.mjs';
const source = readFileSync('supabase/functions/fortnox-receipt-sync/index.ts','utf8').replace(/^import .*;\n/gm,'').replace('export function fortnoxAPI','function fortnoxAPI');
const code = stripTypeScriptTypes(source);
function runtime(fetch, createClient = () => { throw new Error('not mocked'); }) {
  let handler;
  const Deno = { serve: h => handler=h, env:{get:()=> 'configured'} };
  const api = new Function('fetch','createClient','syncReceipt','Deno',code+';return fortnoxAPI;')(fetch,createClient,syncReceipt,Deno);
  return {api:api('private-token'),handle:r=>handler(r)};
}
const ok = body => ({ok:true,json:async()=>body});
test('Fortnox adapter paginates completely and supplies correct year for each date',async()=>{
  const urls=[];
  const {api}=runtime(async(url, options)=>{
    urls.push(url);assert.equal(options.method,'GET');
    const u=new URL(url);
    if(u.pathname==='/3/vouchers'){
      const day=u.searchParams.get('fromdate');assert.equal(u.searchParams.get('financialyeardate'),day);
      if(day==='2027-01-01' && u.searchParams.get('page')==='1') return ok({Vouchers:[{Year:2,VoucherSeries:'A',VoucherNumber:1}],MetaInformation:{'@TotalPages':2}});
      if(day==='2027-01-01')return ok({Vouchers:[{Year:2,VoucherSeries:'A',VoucherNumber:2}],MetaInformation:{'@TotalPages':2}});
      return ok({Vouchers:[]});
    }
    assert.equal(u.searchParams.get('financialyear'),'2');return ok({Voucher:{VoucherNumber:Number(u.pathname.split('/').at(-1))}});
  });
  assert.equal((await api.scan('2027-01-01')).length,2);
  assert.ok(urls.some(x=>x.includes('fromdate=2026-12-29')));assert.ok(urls.some(x=>x.includes('fromdate=2027-01-04')));
});
test('partial detail failures and excessive pages abort; no write retry',async()=>{
  const {api}=runtime(async url=> url.includes('/vouchers?')?ok({Vouchers:[],MetaInformation:{'@TotalPages':11}}):ok({}));
  await assert.rejects(api.scan('2026-12-06'),/incomplete/);
  let calls=0;
  const bad=runtime(async()=>{calls++;return {ok:false,status:429};});
  await assert.rejects(bad.api.create({}),/429/);assert.equal(calls,1);
  const missing=runtime(async url=>url.includes('/vouchers?')?ok({Vouchers:[{Year:1,VoucherSeries:'A',VoucherNumber:1}]}):{ok:false,status:500});
  await assert.rejects(missing.api.scan('2026-12-06'),/500/);
});
test('preflight rejects inactive accounts and missing financial year',async()=>{
  const payload={Voucher:{TransactionDate:'2026-12-06',VoucherSeries:'A',VoucherRows:[{Account:1930}]}};
  const inactive=runtime(async url=>url.includes('/financialyears')?ok({FinancialYears:[{Id:1}]}):ok({Account:{Number:1930,Active:false}}));
  await assert.rejects(inactive.api.preflight(payload),/inactive/);
  const missing=runtime(async()=>ok({FinancialYears:[]}));await assert.rejects(missing.api.preflight(payload),/year/);
});
test('HTTP contract rejects invalid requests without database or Fortnox calls',async()=>{
  const rt=runtime(async()=>{throw new Error('unexpected network')});
  assert.equal((await rt.handle(new Request('https://example.test',{method:'GET'}))).status,405);
  assert.equal((await rt.handle(new Request('https://example.test',{method:'POST',body:'{}'}))).status,400);
  assert.equal((await rt.handle(new Request('https://example.test',{method:'OPTIONS'}))).status,204);
});
test('disabled accounting config blocks sync before token or external accounting calls',async()=>{
  let calls=0;
  const client={auth:{getUser:async()=>({data:{user:{id:'user'}},error:null})},from(table){
    const records={payments:{id:'00000000-0000-4000-8000-000000000001',workshop_id:'workshop'},workshop_members:{role:'owner'},fortnox_receipt_sync_jobs:{status:'pending_review'},fortnox_receipt_accounting_config:{validated_at:null,automatic_posting_enabled:false}};
    const q={select(){return q},eq(){return q},maybeSingle(){return q},single(){return q},then(resolve){resolve({data:records[table],error:null})}};return q;
  }};
  const rt=runtime(async()=>{calls++;throw new Error('unexpected network');},()=>client);
  const response=await rt.handle(new Request('https://example.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({paymentId:'00000000-0000-4000-8000-000000000001',action:'sync'})}));
  assert.equal((await response.json()).reason,'accounting_configuration_not_validated');assert.equal(calls,0);
});

test('series validation uses a fiscal-year query, never a slash path',async()=>{
 let seen=false;
 const {api}=runtime(async url=>{
  const u=new URL(url);
  if(u.pathname==='/3/financialyears')return ok({FinancialYears:[{Id:2}]});
  if(u.pathname==='/3/accounts/1930')return ok({Account:{Number:1930,Active:true}});
  assert.equal(u.pathname,'/3/voucherseries/A');assert.equal(u.searchParams.get('financialyeardate'),'2026-12-06');seen=true;
  return ok({VoucherSeries:{Code:'A'}});
 });
 await api.preflight({Voucher:{TransactionDate:'2026-12-06',VoucherSeries:'A',VoucherRows:[{Account:1930}]}});assert.equal(seen,true);
});
