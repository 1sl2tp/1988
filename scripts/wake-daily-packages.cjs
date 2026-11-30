'use strict';
// Trigger only: reuse the same public API request as the old first visible visit.
// No secrets, browser, database writes, channel crawling, or media downloads here.
const BASE='https://mstltsunsawqomzniqok.supabase.co/functions/v1/';
function dailyScopes(payload){
  const state=payload?.state||payload;
  if(!state||!Array.isArray(state.hashtags))throw Error('invalid_source_roster');
  return [...new Set(['latest','week',...state.hashtags.filter(x=>x?.enabled!==false)
    .map(x=>String(x?.id||x?.hashtag_id||'')).filter(x=>/^hash_[a-z0-9]+$/.test(x))])];
}
async function run({fetchImpl=fetch}={}){
  const stateRes=await fetchImpl(BASE+'yt1988-state?view=lite',{
    method:'GET',cache:'no-store',signal:AbortSignal.timeout(15000)
  });
  if(!stateRes.ok)throw Error('state_http_'+stateRes.status);
  const state=await stateRes.json();
  if(state?.ok===false)throw Error('source_state_not_ok');
  const scopes=dailyScopes(state);
  // Exactly one POST; no retry, no per-scope POST and no LIVE.
  const response=await fetchImpl(BASE+'yt1988-refresh',{
    method:'POST',cache:'no-store',headers:{'content-type':'application/json'},
    body:JSON.stringify({scopes,client_check:true,daily_open:true}),
    signal:AbortSignal.timeout(180000)
  });
  if(!response.ok)throw Error('refresh_http_'+response.status);
  const result=await response.json();
  if(result?.ok!==true||result?.reason==='refresh_already_running'||
     (result?.skipped===true&&result?.reason!=='not_due'))throw Error('refresh_not_accepted');
  // Accepted is not the same as every scope having a new package.
  return {requestedScopes:scopes.length,accepted:true,
    queued:result.queued===true||result.reason==='refresh_queued',
    skipped:result.skipped===true,reason:typeof result.reason==='string'?result.reason.slice(0,80):null,
    degraded:result.degraded===true,pendingScopes:Array.isArray(result.pending_scopes)?result.pending_scopes.length:null,
    reportedScopes:Array.isArray(result.scopes)?result.scopes.length:null};
}
if(require.main===module)run().then(summary=>{console.log('DAILY_WAKE',JSON.stringify(summary));if(summary.degraded)process.exitCode=2;})
 .catch(error=>{console.error('DAILY_WAKE_FAILED',String(error?.message||error).slice(0,120));process.exitCode=1;});
module.exports={dailyScopes,run};
