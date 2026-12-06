// Read-only evidence. A voucher mentioning Zettle is evidence of activity, not proof
// that the integration is currently enabled or owns every sales/payout operation.
export async function inspectAccountsAndZettle(read, config, date) {
  const accounts = [...new Set([config.swish_debit_account,config.zettle_clearing_account,config.sales_credit_account,1930,3001,3011,2611,1510,1580,3740,6570].filter(Boolean))];
  const vals=[];
  for(const account of accounts) vals.push({account,...await read(`/accounts/${account}?financialyeardate=${date}`)});
  const year=await read('/financialyears?date='+date);
  const years=year.data?.FinancialYears;
  const fiscal=Array.isArray(years)&&years.length===1?years[0]:null;
  const series=await read(`/voucherseries?financialyeardate=${date}`);
  const seriesRows=Array.isArray(series.data?.VoucherSeriesCollection)?series.data.VoucherSeriesCollection:Array.isArray(series.data?.VoucherSeries)?series.data.VoucherSeries:[];
  const selectedSeries=seriesRows.find(x=>x.Code===config.voucher_series);
  const since=new Date(Date.parse(date+'T12:00:00Z')-45*86400000).toISOString().slice(0,10);
  const from=fiscal?.FromDate>since?fiscal.FromDate:since;
  const zettleSeries=new Set(seriesRows.filter(x=>/zettle|paypal/i.test(x.Description||'')).map(x=>x.Code));
  const list=[];let complete=Boolean(fiscal),error=null;
  if(fiscal) for(let page=1;page<=6;page++) {
    const q=new URLSearchParams({financialyeardate:date,fromdate:from,todate:date,limit:'500',page:String(page)});
    const result=await read('/vouchers?'+q);
    if(!result.ok||!Array.isArray(result.data?.Vouchers)){complete=false;error='voucher_list_unavailable';break;}
    list.push(...result.data.Vouchers);
    const pages=Number(result.data.MetaInformation?.['@TotalPages']);
    if(Number.isFinite(pages)?page>=pages:result.data.Vouchers.length<500)break;
    if(page===6){complete=false;error='voucher_list_truncated';}
  }
  const candidates=list.filter(x=>/zettle|paypal|kortinlösen/i.test(x.Description||'')||zettleSeries.has(x.VoucherSeries));
  if(candidates.length>30){complete=false;error='zettle_details_truncated';}
  const details=[];
  for(const v of candidates.slice(0,30)) {
    if(!/^[A-Z0-9]{1,8}$/i.test(v.VoucherSeries)||!Number.isInteger(Number(v.VoucherNumber))||Number(v.VoucherNumber)<=0||!Number.isInteger(Number(v.Year||fiscal?.Id))){complete=false;continue;}
    const r=await read(`/vouchers/${encodeURIComponent(v.VoucherSeries)}/${v.VoucherNumber}?financialyear=${v.Year||fiscal.Id}`);
    const voucher=r.data?.Voucher;
    if(!r.ok||!voucher){complete=false;continue;}
    const rows=Array.isArray(voucher.VoucherRows)?voucher.VoucherRows:voucher.VoucherRows?.VoucherRow;
    if(!Array.isArray(rows)){complete=false;continue;}
    details.push({year:voucher.Year,series:voucher.VoucherSeries,number:voucher.VoucherNumber,date:voucher.TransactionDate,description:voucher.Description,
      rows:rows.filter(x=>x.Removed!==true&&x.Removed!=='true').map(x=>({account:x.Account,debit:x.Debit,credit:x.Credit,information:x.TransactionInformation}))});
  }
  return {ok:true,mode:'fortnox_readonly_account_preflight',postingEnabled:false,
    accounts:vals.map(x=>({account:x.account,found:x.ok,http:x.status,active:x.data?.Account?.Active,description:x.data?.Account?.Description||null})),
    voucherSeries:{code:config.voucher_series,found:Boolean(series.ok&&selectedSeries),http:series.status,description:selectedSeries?.Description||null},
    seriesResponseKeys:Object.keys(series.data||{}),
    availableSeries:seriesRows.map(x=>({code:x.Code,description:x.Description})),
    financialYear:{found:Boolean(year.ok&&fiscal),http:year.status,data:years||null},
    zettleEvidence:{from,to:date,scanComplete:complete,error,vouchersListed:list.length,candidateCount:candidates.length,vouchers:details,
      conclusion:details.length?'zettle_voucher_activity_found_review_sales_and_payout_ownership':'no_zettle_vouchers_identified_in_window',integrationSettingsVerified:false}};
}
