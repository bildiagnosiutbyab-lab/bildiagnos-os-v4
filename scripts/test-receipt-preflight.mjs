import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectAccountsAndZettle} from '../supabase/functions/fortnox-receipt-audit/preflight.mjs';
const config={swish_debit_account:1930,zettle_clearing_account:1580,sales_credit_account:3001,voucher_series:'A'};
const ok=data=>({ok:true,status:200,data});
const read=async path=>{
 if(path.startsWith('/accounts/'))return ok({Account:{Active:true,Description:'Account'}});
 if(path.startsWith('/financialyears'))return ok({FinancialYears:[{Id:2,FromDate:'2026-01-01',ToDate:'2026-12-31'}]});
 if(path.startsWith('/voucherseries?'))return ok({VoucherSeriesCollection:[{Code:'A',Description:'Manual'},{Code:'Z',Description:'Zettle'}]});
 if(path.startsWith('/vouchers?'))return ok({Vouchers:[{Year:2,VoucherSeries:'Z',VoucherNumber:3,Description:'Daily register'}]});
 return ok({Voucher:{Year:2,VoucherSeries:'Z',VoucherNumber:3,TransactionDate:'2026-12-04',Description:'Zettle',VoucherRows:[{Account:1930,Debit:980},{Account:6570,Debit:20},{Account:1580,Credit:1000}]}});
};
test('account preflight reads available series and reports Zettle accounting evidence without assuming settings',async()=>{
 const result=await inspectAccountsAndZettle(read,config,'2026-12-06');
 assert.equal(result.postingEnabled,false);assert.equal(result.voucherSeries.found,true);assert.equal(result.zettleEvidence.scanComplete,true);
 assert.equal(result.zettleEvidence.vouchers[0].rows.length,3);assert.equal(result.zettleEvidence.integrationSettingsVerified,false);
});
test('a failed Zettle scan is incomplete, never evidence of disconnection',async()=>{
 const result=await inspectAccountsAndZettle(path=>path.startsWith('/vouchers?')?{ok:false,status:429}:read(path),config,'2026-12-06');
 assert.equal(result.zettleEvidence.scanComplete,false);assert.equal(result.zettleEvidence.error,'voucher_list_unavailable');
});
