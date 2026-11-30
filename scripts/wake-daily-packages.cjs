'use strict';
// DAILY-DRAIN-01: bounded public-API coordinator; no crawler, secrets, SQL,
// media downloads or LIVE. Server owns cache, shared lease and pending work.
const BASE='https://mstltsunsawqomzniqok.supabase.co/functions/v1/';
const MAX_SCOPES=32, BATCH_SIZE=2, MAX_POSTS=16, REQUEST_MS=180000, RUN_MS=900000;
const normalScope=x=>x==='latest'||x==='week'||/^hash_[a-z0-9]+$/.test(x);
function dailyScopes(payload){
  const state=payload?.state||payload;
  if(!state||!Array.isArray(state.hashtags))throw Error('invalid_source_roster');
  const scopes=[...new Set(['latest','week',...state.hashtags.filter(x=>x?.enabled!==false)
    .map(x=>String(x?.id||x?.hashtag_id||'')).filter(normalScope).filter(x=>x.startsWith('hash_'))])];
  if(scopes.length>MAX_SCOPES)throw Error('source_roster_exceeds_budget');
  return scopes;
}
const safeReason=x=>typeof x==='string'?x.slice(0,80):null;
async function run({fetchImpl=fetch,now=Date.now}={}){
  const started=now();
  const stateRes=await fetchImpl(BASE+'yt1988-state?view=lite',{
    method:'GET',cache:'no-store',signal:AbortSignal.timeout(15000)
  });
  if(!stateRes.ok)throw Error('state_http_'+stateRes.status);
  const state=await stateRes.json();
  if(state?.ok===false)throw Error('source_state_not_ok');
  const scopes=dailyScopes(state);
  const status=new Map(scopes.map(scope=>[scope,{scope,status:'not_requested'}]));
  let posts=0,stopReason=null,pending=[];
  const set=(scope,s,reason)=>status.set(scope,{scope,status:s,...(reason?{reason}: {})});
  for(let i=0;i<scopes.length;i+=BATCH_SIZE){
    const batch=scopes.slice(i,i+BATCH_SIZE);
    if(posts>=MAX_POSTS||now()-started+REQUEST_MS>RUN_MS){stopReason='run_budget';break;}
    // Never retry a submitted group, even if the transport loses its ACK.
    for(const scope of batch)set(scope,'ack_unknown');
    posts++;
    let result;
    try{
      const response=await fetchImpl(BASE+'yt1988-refresh',{
        method:'POST',cache:'no-store',headers:{'content-type':'application/json'},
        body:JSON.stringify({scopes:batch,client_check:true,daily_open:true}),
        signal:AbortSignal.timeout(REQUEST_MS)
      });
      if(!response.ok){stopReason='refresh_http_'+response.status;break;}
      result=await response.json();
    }catch{stopReason='refresh_ack_unknown';break;}
    if(result?.ok!==true){stopReason='refresh_not_ok';break;}
    const reason=safeReason(result.reason);
    if(reason==='refresh_already_running'||result.queued===true||reason==='refresh_queued'){
      for(const scope of batch)set(scope,reason==='refresh_already_running'?'busy_unknown':'queued_unverified',reason);
      stopReason='server_owns_pending';break;
    }
    if(result.skipped===true){
      if(reason!=='not_due'){stopReason='unexpected_skip';break;}
      for(const scope of batch)set(scope,'not_due_unverified',reason);
      continue;
    }
    // pending_scopes is the existing server's global pending snapshot. Without
    // a cycle-specific read endpoint we cannot safely take ownership from it.
    if(!Array.isArray(result.pending_scopes)||!Array.isArray(result.scopes)){
      stopReason='missing_completion_evidence';break;
    }
    if(result.pending_scopes.some(x=>typeof x!=='string')||
       result.scopes.some(x=>!x||typeof x.scope!=='string'||!batch.includes(x.scope))||
       new Set(result.scopes.map(x=>x.scope)).size!==result.scopes.length){
      stopReason='unexpected_scope_response';break;
    }
    pending=[...new Set(result.pending_scopes)];
    for(const scope of batch){
      const row=result.scopes.find(x=>x.scope===scope);
      if(pending.includes(scope)){set(scope,'pending_unverified');continue;}
      if(!row){set(scope,'unreported');continue;}
      const why=safeReason(row.reason);
      if(result.degraded!==false){set(scope,'degraded_unverified',why);continue;}
      if(row.changed===true)set(scope,'changed_reported',why);
      else if(row.changed===false&&['same_input','same_package','no_selected_sources'].includes(why))
        set(scope,'unchanged_reported',why);
      else set(scope,'unverified',why);
    }
    // A pending scope can belong to another owner, including a user LIVE
    // request. Do not POST any further work while that queue owns continuation.
    // Never forward any pending scope from the server (especially LIVE).
    if(pending.length){
      for(const scope of scopes)if(pending.includes(scope)&&status.get(scope).status==='not_requested')
        set(scope,'pending_unverified');
      stopReason='server_owns_pending';break;
    }
    if(result.degraded!==false||batch.some(scope=>!['changed_reported','unchanged_reported'].includes(status.get(scope).status))){
      stopReason='batch_completion_unverified';break;
    }
  }
  const groups=[...status.values()];
  const changed=groups.filter(x=>x.status==='changed_reported').length;
  const unchanged=groups.filter(x=>x.status==='unchanged_reported').length;
  // "reported" means explicit API evidence, not durable proof of per-channel
  // daily attempts or a verified queue drain. not_due is not a completion ACK.
  return {requestedScopes:scopes.length,posts,changed,unchanged,
    unverified:groups.length-changed-unchanged,
    completeReported:!stopReason&&changed+unchanged===groups.length,
    stopReason,pendingCount:pending.length,pendingNormal:pending.filter(normalScope).length,
    groups};
}
if(require.main===module)run().then(summary=>{
  console.log('DAILY_DRAIN',JSON.stringify(summary));
  if(!summary.completeReported)process.exitCode=2;
}).catch(error=>{console.error('DAILY_DRAIN_FAILED',String(error?.message||error).slice(0,120));process.exitCode=1;});
module.exports={dailyScopes,run};
