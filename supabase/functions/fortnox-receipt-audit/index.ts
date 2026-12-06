import {createClient} from "npm:@supabase/supabase-js@2.49.1";
const CORS={"access-control-allow-origin":"https://bildiagnosiutbyab-lab.github.io","access-control-allow-headers":"authorization,apikey,content-type,x-client-info","access-control-allow-methods":"POST,OPTIONS","content-type":"application/json; charset=utf-8","cache-control":"no-store"};
const out=(x:unknown,s=200)=>new Response(JSON.stringify(x),{status:s,headers:CORS});
type Row={Account:number|string;Credit?:number|string;Debit?:number|string;TransactionInformation?:string};
const localDate=(v:unknown)=>{const d=new Date(String(v||""));return Number.isFinite(d.getTime())?new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Stockholm",year:"numeric",month:"2-digit",day:"2-digit"}).format(d):null;};
const money=(v:unknown)=>Math.round(Number(v||0)*100)/100;
const norm=(v:unknown)=>String(v||"").normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]/g,"");
const read=async(path:string,token:string)=>{
 try{const r=await fetch("https://api.fortnox.se/3"+path,{headers:{authorization:"Bearer "+token,accept:"application/json"}});
 if(!r.ok)return {ok:false,status:r.status,data:null};
 return {ok:true,status:r.status,data:await r.json()};}
 catch{return {ok:false,status:0,data:null};}
};
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:CORS});
 if(req.method!=="POST")return out({error:"POST required"},405);
 const bearer=req.headers.get("authorization")||"";
 if(!/^Bearer\s+\S+$/i.test(bearer))return out({error:"Login required"},401);
 const url=Deno.env.get("SUPABASE_URL")||"",anon=Deno.env.get("SUPABASE_ANON_KEY")||"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
 if(!url||!anon||!service)return out({error:"Backend configuration missing"},503);
 const userClient=createClient(url,anon,{global:{headers:{Authorization:bearer}}});
 const {data:who,error:userError}=await userClient.auth.getUser(bearer.slice(7).trim());
 if(userError||!who?.user)return out({error:"Invalid user session"},401);
 const db=createClient(url,service);
 const {data:member,error:merr}=await db.from("workshop_members").select("workshop_id,role").eq("user_id",who.user.id).limit(1).maybeSingle();
 if(merr||!member||!["owner","admin"].includes(member.role))return out({error:"Workshop administrator required"},403);
 const {data:authz}=await db.from("fortnox_production_authorizations").select("tenant_id,company_name").eq("workshop_id",member.workshop_id).eq("status","verified").order("verified_at",{ascending:false}).limit(1).maybeSingle();
 if(!authz?.tenant_id||authz.company_name!=="Bildiagnos i Utby AB")return out({error:"Verified production authorization missing"},409);
 const cid=Deno.env.get("FORTNOX_CLIENT_ID")||"",secret=Deno.env.get("FORTNOX_CLIENT_SECRET")||"";
 if(!cid||!secret)return out({error:"Fortnox client unavailable"},503);
 const tr=await fetch("https://apps.fortnox.se/oauth-v1/token",{method:"POST",headers:{authorization:"Basic "+btoa(cid+":"+secret),"content-type":"application/x-www-form-urlencoded",TenantId:authz.tenant_id},body:new URLSearchParams({grant_type:"client_credentials",scope:"bookkeeping"})});
 if(!tr.ok)return out({error:"Fortnox bookkeeping token unavailable",status:tr.status},424);
 const token=String((await tr.json()).access_token||"");if(!token)return out({error:"Fortnox token empty"},424);
 const {data:config,error:configError}=await db.from("fortnox_receipt_accounting_config").select("swish_debit_account,zettle_clearing_account,sales_credit_account,voucher_series").eq("workshop_id",member.workshop_id).maybeSingle();
 if(configError||!config)return out({error:"Accounting configuration unavailable",postingEnabled:false},409);
 const body=await req.clone().json().catch(()=>({}));
 if(body?.action==="preflight"){
   const entries=Array.from(new Set([config.swish_debit_account,config.zettle_clearing_account,config.sales_credit_account,1930,3001,3011,2611,1510,1580,3740,6570].filter(Boolean)));
   const preflightDate=localDate(new Date().toISOString())!;
   const vals=await Promise.all(entries.map(async account=>({account,...await read("/accounts/"+account+"?financialyeardate="+preflightDate,token)})));
   const series=await read("/voucherseries/"+encodeURIComponent(config.voucher_series)+"/financialyeardate="+preflightDate,token);
   const year=await read("/financialyears/?date="+preflightDate,token);
   return out({ok:true,mode:"fortnox_readonly_account_preflight",postingEnabled:false,
     accounts:vals.map(x=>({account:x.account,found:x.ok,http:x.status,active:x.data?.Account?.Active,description:x.data?.Account?.Description||x.data?.Account?.Name||null})),
     voucherSeries:{code:config.voucher_series,found:series.ok,http:series.status,description:series.data?.VoucherSeries?.Description||null},
     financialYear:{found:year.ok,http:year.status,data:year.data?.FinancialYears||null}});
 }
 const {data:jobs,error:jerr}=await db.from("fortnox_receipt_sync_jobs").select("id,payment_id,work_order_id,amount,payment_method,review_reason,reconciliation_basis,status").eq("workshop_id",member.workshop_id).order("created_at",{ascending:true});
 if(jerr||!jobs)return out({error:"Queue unavailable"},500);
 const ids=jobs.map(j=>j.payment_id);
 const {data:payments,error:perr}=await db.from("payments").select("id,customer_id,accepted_at").in("id",ids);
 if(perr||!payments)return out({error:"Payment dates unavailable"},500);
 const {data:customers}=await db.from("customers").select("id,display_name").in("id",payments.map(p=>p.customer_id));
 const {data:orders}=await db.from("work_orders").select("id,order_number").in("id",jobs.map(j=>j.work_order_id).filter(Boolean));
 const payMap=new Map(payments.map(p=>[p.id,p])),customerMap=new Map((customers||[]).map(c=>[c.id,c.display_name])),orderMap=new Map((orders||[]).map(o=>[o.id,o.order_number]));
 const dates=payments.map(p=>localDate(p.accepted_at)).filter(Boolean).sort() as string[];
 if(!jobs.length)return out({ok:true,mode:"read_only_fortnox_voucher_audit",postingEnabled:false,results:[],vouchersListed:0,vouchersInspected:0,scanTruncated:false});
 if(dates.length!==payments.length||!dates.length)return out({error:"Payment dates missing; scan blocked",postingEnabled:false},409);
 const from=new Date(Date.parse(dates[0]+"T12:00:00Z")-3*86400000).toISOString().slice(0,10);
 const to=new Date(Date.parse(dates[dates.length-1]+"T12:00:00Z")+3*86400000).toISOString().slice(0,10);
 const list=[] as Array<any>;
 let truncated=false;
 const yearsResponse=await read("/financialyears?limit=500",token);
 if(!yearsResponse.ok||!Array.isArray(yearsResponse.data?.FinancialYears))return out({error:"Financial years unavailable",postingEnabled:false},424);
 const years=yearsResponse.data.FinancialYears.filter((y:any)=>y.FromDate<=to&&y.ToDate>=from).sort((a:any,b:any)=>String(a.FromDate).localeCompare(String(b.FromDate)));
 // Fiscal years can start in any month. Never partition by calendar year.
 let cursor=from;
 for(const year of years){
  const start=from>year.FromDate?from:year.FromDate,end=to<year.ToDate?to:year.ToDate;
  if(start>cursor)truncated=true;
  cursor=new Date(Date.parse(end+"T12:00:00Z")+86400000).toISOString().slice(0,10);
  for(let page=1;page<=12;page++){
   const q=new URLSearchParams({financialyeardate:start,fromdate:start,todate:end,limit:"500",page:String(page)});
   const r=await read("/vouchers?"+q,token);
   if(!r.ok)return out({error:"Fortnox voucher listing failed",status:r.status,itemsRead:list.length,postingEnabled:false},424);
   const a=r.data?.Vouchers||[];if(!Array.isArray(a))return out({error:"Unexpected voucher listing shape",postingEnabled:false},424);
   list.push(...a);
   if(a.length<500)break;
   if(page===12)truncated=true;
  }
 }
 if(cursor<=to)truncated=true;
 const allRows=[] as Array<any>;
 for(const item of list){
  const date=String(item.TransactionDate||item.Date||"").slice(0,10),desc=String(item.Description||"");
  const match=jobs.some(j=>{
   const p=payMap.get(j.payment_id),day=localDate(p?.accepted_at)||"",name=norm(customerMap.get(p?.customer_id)||"");
   const diff=Math.abs(Date.parse(date+"T00:00:00Z")-Date.parse(day+"T00:00:00Z"))/86400000;
   return (Number.isFinite(diff)&&diff<=1)&&(name.length>=5&&norm(desc).includes(name)||Number(j.amount)>0&&desc.includes(String(money(j.amount))));
  });
  if(match)allRows.push(item);
 }
 // Include known book entries even if the list description is only a bank transaction.
 for(const j of jobs){const b=j.reconciliation_basis||{};if(b.voucher_series&&b.voucher_number&&!allRows.some(x=>String(x.VoucherSeries)===String(b.voucher_series)&&Number(x.VoucherNumber)===Number(b.voucher_number)))allRows.push({VoucherSeries:b.voucher_series,VoucherNumber:b.voucher_number,TransactionDate:b.voucher_date});}
 const selected=Array.from(new Map([...allRows,...list].map(x=>[`${x.Year||""}/${x.VoucherSeries}/${x.VoucherNumber}`,x])).values()).slice(0,150);
 if(list.length>150)truncated=true;
 const found=[] as Array<any>;
 for(let i=0;i<selected.length;i+=4){
  const slice=selected.slice(i,i+4);
  const got=await Promise.all(slice.map(async x=>{
   const series=String(x.VoucherSeries||""),number=Number(x.VoucherNumber);
   if(!/^[A-Z0-9]{1,8}$/i.test(series)||!Number.isInteger(number)||number<=0)return null;
   const q=new URLSearchParams(x.Year?{financialyear:String(x.Year)}:{financialyeardate:String(x.TransactionDate||from).slice(0,10)});
   const r=await read("/vouchers/"+encodeURIComponent(series)+"/"+number+"?"+q,token);
   if(!r.ok||!r.data?.Voucher){truncated=true;return null;}
   return r.data.Voucher;
  }));
  found.push(...got.filter(Boolean));
  if(i+4<selected.length)await new Promise(r=>setTimeout(r,850));
 }
 const results=[] as Array<any>;
 for(const j of jobs){
  const p=payMap.get(j.payment_id),customer=String(customerMap.get(p?.customer_id)||""),date=localDate(p?.accepted_at)||"";
  const matches=[] as Array<any>;
  for(const v of found){
   const rows:Row[]=Array.isArray(v.VoucherRows)?v.VoucherRows:Array.isArray(v.VoucherRows?.VoucherRow)?v.VoucherRows.VoucherRow:[];
   const description=String(v.Description||"")+" "+String(v.Comments||"")+" "+rows.map(r=>r.TransactionInformation||"").join(" ");
   const day=String(v.TransactionDate||"").slice(0,10),dateDiff=Math.abs(Date.parse(day+"T00:00:00Z")-Date.parse(date+"T00:00:00Z"))/86400000;
   if(!Number.isFinite(dateDiff)||dateDiff>1)continue;
   const debit1930=money(rows.filter(r=>Number(r.Account)===(j.payment_method==="Zettle / Kort"?config.zettle_clearing_account:config.swish_debit_account)).reduce((a,r)=>a+Number(r.Debit||0),0));
   const revenue=money(rows.filter(r=>[config.sales_credit_account,3001,3011,3010].includes(Number(r.Account))).reduce((a,r)=>a+Number(r.Credit||0),0));
   const vat=money(rows.filter(r=>Number(r.Account)===2611).reduce((a,r)=>a+Number(r.Credit||0),0));
   if(debit1930!==money(j.amount)||revenue<=0||vat<0||Math.abs(revenue+vat-debit1930)>1)continue;
   const n=norm(customer),descriptionMatch=n.length>=5&&norm(description).includes(n);
   const b=j.reconciliation_basis||{};
   const knownVoucher=b.voucher_series===String(v.VoucherSeries)&&Number(b.voucher_number)===Number(v.VoucherNumber);
   matches.push({series:v.VoucherSeries,number:v.VoucherNumber,date:day,debit:debit1930,revenue,vat,description:String(v.Description||"").slice(0,150),descriptionMatch,knownVoucher,confidence:descriptionMatch&&knownVoucher?"high":descriptionMatch?"medium":knownVoucher?"manual_reference":"date_amount_only"});
  }
  results.push({order:orderMap.get(j.work_order_id),payment_id:j.payment_id,customer,amount:money(j.amount),date,status:j.status,reviewReason:j.review_reason||null,existingEvidence:j.reconciliation_basis||null,candidates:matches});
 }
 return out({ok:true,mode:"read_only_fortnox_voucher_audit",postingEnabled:false,source:"Fortnox vouchers API",vouchersListed:list.length,vouchersInspected:found.length,scanTruncated:truncated,scanFrom:from,scanTo:to,results});
});
