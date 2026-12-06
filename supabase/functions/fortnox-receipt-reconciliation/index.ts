import { createClient } from "npm:@supabase/supabase-js@2.49.1";
const ORIGIN="https://bildiagnosiutbyab-lab.github.io";
const cors={"access-control-allow-origin":ORIGIN,"access-control-allow-headers":"authorization,apikey,content-type,x-client-info","access-control-allow-methods":"POST,OPTIONS","content-type":"application/json; charset=utf-8","cache-control":"no-store"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:cors});
const readOnly=async(path:string,token:string)=>{
 try{const response=await fetch("https://api.fortnox.se/3"+path,{headers:{authorization:"Bearer "+token,accept:"application/json"}});
  if(!response.ok)return {ok:false,status:response.status};
  return {ok:true,body:await response.json()};
 }catch{return {ok:false,status:0};}
};
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="POST")return reply({error:"POST required"},405);
 const bearer=req.headers.get("authorization")||"";
 if(!/^Bearer\s+\S+$/i.test(bearer))return reply({error:"Login required"},401);
 const url=Deno.env.get("SUPABASE_URL")||"",anon=Deno.env.get("SUPABASE_ANON_KEY")||Deno.env.get("SUPABASE_PUBLISHABLE_KEY")||"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
 if(!url||!anon||!service)return reply({error:"Configuration unavailable"},503);
 const client=createClient(url,anon,{global:{headers:{Authorization:bearer}}});
 const {data:user,error:userError}=await client.auth.getUser();
 if(userError||!user?.user)return reply({error:"Authentication failed"},401);
 const db=createClient(url,service);
 const {data:member,error:memberError}=await db.from("workshop_members").select("workshop_id,role").eq("user_id",user.user.id).limit(1).maybeSingle();
 if(memberError||!member||!["owner","admin"].includes(member.role))return reply({error:"Admin required"},403);
 const {data:jobs,error:queueError}=await db.from("fortnox_receipt_sync_jobs").select("payment_id,work_order_id,payment_method,amount,status,source_reference,quote_total,quote_vat,rounding_delta,review_reason,posted_at,fortnox_voucher_series,fortnox_voucher_number").eq("workshop_id",member.workshop_id).order("created_at",{ascending:true});
 if(queueError)return reply({error:"Unable to load reconciliation queue"},500);
 const {data:config}=await db.from("fortnox_receipt_accounting_config").select("swish_debit_account,zettle_clearing_account,sales_credit_account,vat_credit_account,rounding_account,voucher_series,validated_at,automatic_posting_enabled").eq("workshop_id",member.workshop_id).maybeSingle();
 const {data:authorization}=await db.from("fortnox_production_authorizations").select("tenant_id,company_name,verified_at").eq("workshop_id",member.workshop_id).eq("status","verified").order("verified_at",{ascending:false}).limit(1).maybeSingle();
 const items=jobs||[];
 let fortnox:{connected:boolean;bookkeepingGranted:boolean;accountCandidates?:unknown[];financialYears?:unknown;error?:string}={connected:false,bookkeepingGranted:false};
 if(authorization?.tenant_id&&authorization.company_name==="Bildiagnos i Utby AB"){
  const id=Deno.env.get("FORTNOX_CLIENT_ID")||"",secret=Deno.env.get("FORTNOX_CLIENT_SECRET")||"";
  if(id&&secret){
   try {
    const tokenResponse=await fetch("https://apps.fortnox.se/oauth-v1/token",{method:"POST",headers:{authorization:"Basic "+btoa(id+":"+secret),"content-type":"application/x-www-form-urlencoded",TenantId:authorization.tenant_id},body:new URLSearchParams({grant_type:"client_credentials",scope:"bookkeeping"})});
    if(!tokenResponse.ok){fortnox.error="bookkeeping_scope_http_"+tokenResponse.status;}
    else{
     const token=String((await tokenResponse.json()).access_token||"");
     if(!token)fortnox.error="bookkeeping_token_missing";
     else{
      const today=new Date().toISOString().slice(0,10);
      const years=await readOnly("/financialyears?date="+today,token);
      fortnox.connected=true;fortnox.bookkeepingGranted=years.ok;
      if(!years.ok)fortnox.error="financial_year_read_http_"+years.status;
      else {
       fortnox.financialYears=years.body;
       const codes=[1930,1910,1580,1581,3011,3010,2611,3740];
       const results=await Promise.all(codes.map(async code=>{
        const r=await readOnly("/accounts/"+code+"?financialyeardate="+today,token);
        const a=r.ok?(r.body?.Account||{}):{};
        return {number:code,exists:r.ok,description:String(a.Description||""),active:a.Active===true||a.Active==="true",status:r.status||200};
       }));
       fortnox.accountCandidates=results;
      }
     }
    }
   }catch{fortnox.error="fortnox_read_unavailable";}
  }else fortnox.error="fortnox_credentials_unavailable";
 }else fortnox.error="verified_authorization_missing";
 return reply({ok:true,mode:"read_only_preview",postingEnabled:false,accountingConfiguration:{...config,automatic_posting_enabled:false},fortnox,
  count:items.length,total:items.reduce((a,j)=>a+Number(j.amount),0),
  summary:{exact:items.filter(j=>!j.review_reason).length,rounding:items.filter(j=>j.review_reason==="rounding_difference").length,missingVat:items.filter(j=>j.review_reason==="missing_quote_and_vat_breakdown").length},
  message:"Queue is active; real posting is blocked until accounts, VAT, duplicate reconciliation and voucher series are validated.",
  items});
});
