const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const source=readFileSync('receiptFortnoxSync.mjs','utf8').replace(/^import .*;\n/gm,'').replace('export async function','async function');
const payment={id:'payment',work_order_id:'order',method:'Swish',amount:7000,status:'accepted'};
const job={payment_id:'payment',work_order_id:'order',payment_method:'Swish',amount:7000,status:'pending_review'};
function harness(respond){let calls=0;const api={functions:{invoke:async(name,options)=>{calls++;assert.equal(name,'fortnox-receipt-reconciliation');assert.equal(options.body.paymentId,'payment');assert.equal(options.body.dryRun,true);return respond(options);}}};return {sync:vm.runInNewContext(source+';syncReceiptWithFortnox',{supabase:api,Map,Number,Math}),calls:()=>calls};}
const response=items=>({data:{ok:true,mode:'read_only_preview',postingEnabled:false,fortnox:{connected:true,bookkeepingGranted:true},items}});
test('Swish automatically uses the existing integration in dry run',async()=>{const h=harness(()=>response([job]));const r=await h.sync(payment);assert.equal(r.status,'dry_run');assert.equal(r.postingEnabled,false);assert.equal(h.calls(),1);});
test('card receipts use the same path',async()=>{const h=harness(()=>response([{...job,payment_method:'Zettle / Kort'}]));assert.equal((await h.sync({...payment,method:'Zettle / Kort'})).status,'dry_run');});
test('simultaneous checks for one receipt share one request',async()=>{let finish;const h=harness(()=>new Promise(r=>finish=()=>r(response([job]))));const a=h.sync(payment),b=h.sync(payment);finish();await Promise.all([a,b]);assert.equal(h.calls(),1);});
test('existing posted receipt never queues another accounting write',async()=>{const h=harness(()=>response([{...job,status:'matched_existing'}]));assert.equal((await h.sync(payment)).status,'already_linked');assert.equal(h.calls(),1);});
test('wrong amount, order, method, missing or ambiguous queue entries are blocked',async()=>{for(const jobs of [[{...job,amount:6000}],[{...job,work_order_id:'other'}],[{...job,payment_method:'Faktura'}],[],[job,job]]){const h=harness(()=>response(jobs));assert.equal((await h.sync(payment)).status,'pending');}});
test('offline integration keeps saved payment available for retry',async()=>{const h=harness(()=>{throw Error('offline');});assert.equal((await h.sync(payment)).status,'pending');});
test('unexpected posting-enabled response is rejected',async()=>{const h=harness(()=>({data:{...response([job]).data,postingEnabled:true}}));assert.equal((await h.sync(payment)).status,'pending');});
test('unaccepted and invoice payments do not call the receipt integration',async()=>{const h=harness(()=>response([job]));await h.sync({...payment,status:'pending'});await h.sync({...payment,method:'Faktura'});assert.equal(h.calls(),0);});
test('backend connection errors are reported as pending',async()=>{const h=harness(()=>({data:{...response([job]).data,fortnox:{connected:false,bookkeepingGranted:false}}}));assert.equal((await h.sync(payment)).status,'pending');});
test('automatic call occurs only after the existing payment flow completes',async()=>{
 const repo=readFileSync('commercialRepository.js','utf8');
 const fn=repo.slice(repo.indexOf('export async function confirmCommercialPayment('),repo.indexOf('export async function removeCommercialService')).replace('export async function','async function');
 const events=[];let fail=false;
 const db={from(table){let inserted=false;const q={select(){return q},eq(){return q},insert(){inserted=true;return q},update(){return q},single(){return q},then(resolve){events.push('database');const data=table==='payments'?(inserted?payment:[]):table==='work_order_services'?[]:table==='work_order_parts'?[{quantity:1,sale_price:5600,status:'approved'}]:null;resolve({data,error:fail?new Error('database_failed'):null});}};return q;}};
 const confirm=vm.runInNewContext(fn+';confirmCommercialPayment',{supabase:db,throwIfError:e=>{if(e)throw e},serviceBillableQuantity:()=>1,syncReceiptWithFortnox:async()=>{events.push('sync');return {status:'dry_run',postingEnabled:false}}});
 const context={workOrder:{id:'order'},invoices:[]};await confirm(context,{method:'Swish',amount:7000});assert.equal(events.at(-1),'sync');events.length=0;fail=true;await assert.rejects(confirm(context,{method:'Swish',amount:7000}));assert.ok(!events.includes('sync'));
});
