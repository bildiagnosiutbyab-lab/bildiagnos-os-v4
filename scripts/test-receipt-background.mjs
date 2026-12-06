import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reconcileSettlement,activationReadiness,persistSettlement} from '../supabase/functions/fortnox-receipt-sync/settlement.mjs';
import {runBackground} from '../supabase/functions/fortnox-receipt-sync/background.mjs';
const swish={paymentId:'p1',workshopId:'w1',method:'Swish',providerReference:'swish-ref',status:'matched_existing',amount:2401};
const bank={id:'bank-1',workshopId:'w1',verified:true,accountVerified:true,currency:'SEK',direction:'credit',reference:'swish-ref',amount:2401};
const card={...swish,method:'Zettle / Kort',amount:6500,providerReference:'zettle-705'};
const payout={id:'payout-1',workshopId:'w1',verified:true,complete:true,currency:'SEK',gross:6500,fee:120.25,feeVat:0,feeDocumentVerified:true,net:6379.75,bankReference:'payout-ref',payments:[{reference:'zettle-705',amount:6500}]};
const cardBank={...bank,reference:'payout-ref',amount:6379.75};
test('Swish exact provider reference and bank credit reconcile',()=>assert.equal(reconcileSettlement([swish],bank).net,2401));
test('date/amount coincidence cannot reconcile',()=>assert.throws(()=>reconcileSettlement([swish],{...bank,reference:'other'})));
test('cross-tenant, reversed, unverified, wrong currency or debit bank events fail closed',()=>{
  for(const delta of [{workshopId:'w2'},{verified:false},{accountVerified:false},{reversed:true},{currency:'EUR'},{direction:'debit'},{amount:2400}]) assert.throws(()=>reconcileSettlement([swish],{...bank,...delta}));
});
test('Zettle gross/fee/net balance without re-booking sale',()=>assert.deepEqual(reconcileSettlement([card],cardBank,payout),{status:'reconciled',bankId:'bank-1',payoutId:'payout-1',paymentIds:['p1'],gross:6500,fee:120.25,net:6379.75}));
test('aggregated payout matches every member and individual gross',()=>{
 const receipts=[card,{...card,paymentId:'p2',providerReference:'zettle-706',amount:100}];
 const p={...payout,gross:6600,net:6479.75,payments:[...payout.payments,{reference:'zettle-706',amount:100}]};
 assert.equal(reconcileSettlement(receipts,{...cardBank,amount:6479.75},p).gross,6600);
 assert.throws(()=>reconcileSettlement(receipts,cardBank,payout));
});
test('Zettle refunds, fees without evidence, VAT on fee and partial batches require review',()=>{
 for(const delta of [{adjustments:[{refund:1}]},{feeDocumentVerified:false},{feeVat:1},{complete:false},{fee:120},{payments:[{reference:'wrong',amount:6500}]}]) assert.throws(()=>reconcileSettlement([card],cardBank,{...payout,...delta}));
});
test('duplicate receipts or duplicate provider membership rejected',()=>{
 assert.throws(()=>reconcileSettlement([card,card],cardBank,payout));
 assert.throws(()=>reconcileSettlement([card],cardBank,{...payout,payments:[...payout.payments,...payout.payments]}));
});
test('persistence runs only after successful full verification',async()=>{
 let calls=0; const store={commitOnce:async r=>{calls++;return r;}};
 await assert.rejects(persistSettlement(store,[swish],{...bank,amount:1})); assert.equal(calls,0);
 await persistSettlement(store,[swish],bank); assert.equal(calls,1);
});
test('activation lists every missing connection and never enables posting',()=>{
 const r=activationReadiness({snapshotCaptureVerified:true}); assert.equal(r.ready,false); assert.ok(r.blockers.includes('bankFeedConnected')); assert.equal(r.postingEnabled,false);
 const s=Object.fromEntries(r.blockers.map(k=>[k,true])); assert.equal(activationReadiness({...s,snapshotCaptureVerified:true}).ready,true);
});
function fixture(jobs){
 const locks=new Set(),alerts=new Set(),finished=[],failures=[];
 return {locks,alerts,finished,failures,store:{due:async()=>jobs,claim:async id=>{if(locks.has(id))return null;locks.add(id);return 'lease';},finish:async(id,lease,r)=>finished.push(r),fail:async(id,lease,e)=>failures.push(e),alertOnce:async(id,code)=>alerts.add(id+':'+code),release:async id=>locks.delete(id)}};
}
const job={id:'j1',status:'pending_review',snapshotVerified:true};
test('background excludes all historical or already posted receipts',async()=>{
 const f=fixture([{...job,historical:true},{...job,status:'posted'},{...job,status:'matched_existing'},{...job,snapshotVerified:false}]);
 const r=await runBackground({...f,readiness:{ready:true},processReceipt:()=>assert.fail()}); assert.equal(r.processed,0);
});
test('background readiness blocker prevents even fetching jobs',async()=>assert.equal((await runBackground({store:{due:()=>assert.fail()},readiness:{ready:false,blockers:['bankFeedConnected']}})).status,'blocked'));
test('concurrent background runners claim once and successful receipts stay silent',async()=>{
 const f=fixture([job]);let calls=0;let release;const barrier=new Promise(r=>release=r);
 const args={...f,readiness:{ready:true},processReceipt:async()=>{calls++;await barrier;return {status:'posted'};}};
 const a=runBackground(args);const b=runBackground(args);release();await Promise.all([a,b]);assert.equal(calls,1);assert.equal(f.alerts.size,0);
});
test('transient reads back off, notify once and release lease',async()=>{
 const f=fixture([job]);const args={...f,now:1000,readiness:{ready:true},processReceipt:async()=>{throw new Error('provider_unavailable');}};
 await runBackground(args);await runBackground(args);assert.equal(f.alerts.size,1);assert.equal(f.failures[0].nextAttemptAt,61000);assert.equal(f.locks.size,0);
});
test('unknown POST outcome and permanent discrepancies never receive automatic write retries',async()=>{
 const f=fixture([{...job,attempted_at:'2026-12-06'}]);await runBackground({...f,readiness:{ready:true},processReceipt:async()=>{throw new Error('provider_unavailable');}});assert.equal(f.failures[0].nextAttemptAt,null);
});
