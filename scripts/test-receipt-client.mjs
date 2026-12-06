import { test } from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync('commercialRepository.js','utf8');
const code=source.slice(source.indexOf('export async function confirmCommercialPayment('),source.indexOf('export async function removeCommercialService')).replace('export async function','async function');
const context={workOrder:{id:'order'}};
const create=(db)=>new Function('supabase','throwIfError',code+';return confirmCommercialPayment;')(db,e=>{if(e)throw e;});
test('client uses one transaction and retains committed receipt if Fortnox is offline',async()=>{
 let calls=0;
 const fn=create({rpc:async(name,args)=>{calls++;assert.equal(name,'confirm_commercial_payment');assert.equal(args.p_order_id,'order');return {data:{id:'payment',method:'Swish',accounting_snapshot:{total:7000}}};},functions:{invoke:async()=>{throw new Error('offline');}}});
 const result=await fn(context,{method:'Swish',amount:'7000'});
 assert.equal(calls,1);assert.equal(result.id,'payment');assert.equal(result.fortnoxSync.status,'pending');
});
test('rejected transaction never calls Fortnox',async()=>{
 let calls=0;
 const fn=create({rpc:async()=>({error:new Error('duplicate')}),functions:{invoke:async()=>calls++}});
 await assert.rejects(fn(context,{method:'Swish',amount:7000}),/duplicate/);assert.equal(calls,0);
});
