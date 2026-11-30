'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {dailyScopes,run}=require('../scripts/wake-daily-packages.cjs');
const html=fs.readFileSync('index.html','utf8');
const workflow=fs.readFileSync('.github/workflows/daily-package-wake.yml','utf8');
const manual=fs.readFileSync('.github/workflows/manual-package-wake.yml','utf8');
const state={state:{hashtags:[...Array.from({length:12},(_,i)=>({id:'hash_'+i})),{id:'hash_0'},{id:'hash_off',enabled:false},{id:'live'},{id:'bad'}]}};
function fixture({stateReply=state,reply,now=()=>0}={}){
 const calls=[],posts=[];
 const fetchImpl=async(url,options)=>{
  calls.push({url,...options});
  if(options.method==='GET')return {ok:true,json:async()=>stateReply};
  const body=JSON.parse(options.body);posts.push(body);
  const n=posts.length;
  const out=reply?await reply(body.scopes,n):{ok:true,degraded:false,pending_scopes:[],scopes:body.scopes.map((scope,i)=>({scope,changed:i===0,reason:i===0?undefined:'same_input'}))};
  return {ok:out?.http===undefined,status:out?.http,json:async()=>out};
 };
 return {calls,posts,fetchImpl,now};
}
test('14 enabled normal groups: seven serial distinct pairs, no LIVE, explicit changed and unchanged',async()=>{
 const f=fixture();const out=await run(f);
 assert.equal(f.calls.length,8);assert.equal(f.calls[0].method,'GET');assert.match(f.calls[0].url,/yt1988-state\?view=lite$/);
 assert.equal(f.posts.length,7);
 assert.deepEqual(f.posts.flatMap(x=>x.scopes),dailyScopes(state));
 assert(f.posts.every(x=>x.scopes.length===2&&x.client_check===true&&x.daily_open===true));
 assert(f.calls.slice(1).every(x=>x.method==='POST'&&x.url.endsWith('/yt1988-refresh')));
 assert.equal(out.changed,7);assert.equal(out.unchanged,7);assert.equal(out.unverified,0);assert.equal(out.completeReported,true);
});
test('bad roster fails closed before any POST',async()=>{const f=fixture({stateReply:{ok:true}});await assert.rejects(run(f),/invalid_source_roster/);assert.equal(f.posts.length,0);});
test('empty roster retains normal system scopes',()=>assert.deepEqual(dailyScopes({hashtags:[]}),['latest','week']));
test('oversized roster rejected before POST',async()=>{const f=fixture({stateReply:{hashtags:Array.from({length:31},(_,i)=>({id:'hash_'+i}))}});await assert.rejects(run(f),/exceeds_budget/);assert.equal(f.posts.length,0);});
test('observed production response: pending 14 including current groups stops without replay',async()=>{
 const f=fixture({reply:scopes=>({ok:true,degraded:false,pending_scopes:dailyScopes(state),scopes:scopes.map(scope=>({scope,changed:true}))})});
 const out=await run(f);assert.equal(f.posts.length,1);assert.equal(out.pendingCount,14);assert.equal(out.changed,0);
 assert.equal(out.unverified,14);assert.equal(out.stopReason,'server_owns_pending');assert.equal(out.completeReported,false);
});
test('pending from other owner including LIVE never forwarded',async()=>{
 const f=fixture({reply:scopes=>({ok:true,degraded:false,pending_scopes:['live','hash_0'],scopes:scopes.map(scope=>({scope,changed:false,reason:'same_package'}))})});
 const out=await run(f);assert.equal(f.posts.length,1);assert.equal(out.unchanged,2);assert.equal(out.pendingCount,2);assert.equal(out.pendingNormal,1);
 assert(!f.posts.flatMap(x=>x.scopes).includes('live'));
});
test('busy and queued ACK stop, no duplicate POST',async()=>{
 for(const result of [{ok:true,skipped:true,reason:'refresh_already_running'},{ok:true,queued:true,reason:'refresh_queued'}]){
  const f=fixture({reply:()=>result});const out=await run(f);assert.equal(f.posts.length,1);assert.equal(out.completeReported,false);
 }
});
test('HTTP, transport or application failure stops with unknown ACK and no retry',async()=>{
 for(const reply of [()=>({http:503}),()=>{throw Error('timeout')},()=>({ok:false})]){
  const f=fixture({reply});const out=await run(f);assert.equal(f.posts.length,1);assert.equal(out.completeReported,false);
  assert.equal(out.groups[0].status,'ack_unknown');
 }
});
test('not_due is not completion evidence; continue only distinct unsubmitted pairs',async()=>{
 const f=fixture({reply:()=>({ok:true,skipped:true,reason:'not_due'})});const out=await run(f);
 assert.equal(f.posts.length,7);assert.equal(out.unverified,14);assert.equal(out.completeReported,false);
 assert(out.groups.every(x=>x.status==='not_due_unverified'));
});
test('missing pending field, missing rows, duplicate or unexpected scope fail closed',async()=>{
 for(const reply of [scopes=>({ok:true,degraded:false,scopes:[]}),scopes=>({ok:true,degraded:false,pending_scopes:[],scopes:[{scope:scopes[0],changed:true}]}),scopes=>({ok:true,degraded:false,pending_scopes:[],scopes:[{scope:'live',changed:true}]}),scopes=>({ok:true,degraded:false,pending_scopes:[],scopes:[{scope:scopes[0],changed:true},{scope:scopes[0],changed:true}]})]){
  const f=fixture({reply});const out=await run(f);assert.equal(f.posts.length,1);assert.equal(out.completeReported,false);
 }
});
test('degraded, insufficient coverage and ambiguous unchanged do not count as complete',async()=>{
 for(const [degraded,reason] of [[true,'same_input'],[false,'insufficient_channel_snapshots'],[false,'empty_candidate_kept_previous']]){
  const f=fixture({reply:scopes=>({ok:true,degraded,pending_scopes:[],scopes:scopes.map(scope=>({scope,changed:false,reason}))})});
  const out=await run(f);assert.equal(f.posts.length,1);assert.equal(out.unchanged,0);assert.equal(out.completeReported,false);
 }
});
test('bounded elapsed time: no additional POST when budget depleted',async()=>{
 let t=0;const f=fixture({now:()=>t,reply:scopes=>{t=800000;return {ok:true,degraded:false,pending_scopes:[],scopes:scopes.map(scope=>({scope,changed:true}))};}});
 const out=await run(f);assert.equal(f.posts.length,1);assert.equal(out.stopReason,'run_budget');
});
test('one clock at 05:00 VN; manual only dispatch, same concurrency, no secrets',()=>{
 assert.match(workflow,/cron: '0 22 \* \* \*'/);assert.doesNotMatch(workflow,/pull_request:|push:|workflow_dispatch:|secrets\./);
 assert.match(manual,/workflow_dispatch:/);assert.doesNotMatch(manual,/schedule:|push:|secrets\./);
 for(const w of [workflow,manual]){assert.match(w,/group: yt1988-daily-wake/);assert.match(w,/cancel-in-progress: false/);assert.match(w,/timeout-minutes: 17/);}
});
test('normal browser startup, resume and tab never send daily refresh',()=>{
 assert.doesNotMatch(html,/wakeDailyContentOnVisibleVisit|daily_open:true|acceptedVisitSignature/);
 const begin=html.indexOf('  async function checkPackagesOnDemand('),end=html.indexOf('  function resumeVisibleDemand(',begin);
 const segment=html.slice(begin,end);
 assert.match(segment,/scope==="live"&&packageWakeDue\(scope,now\)/);
 assert.match(segment,/await loadPackageManifest\(\)/);assert.match(segment,/return syncPreparedPackages\(wanted\)/);
 const startup=html.slice(html.indexOf('  async function loadExistingSourceNames()'),html.indexOf('  let cardTintObserver=',html.indexOf('  async function loadExistingSourceNames()')));
 assert.match(startup,/checkPackagesOnDemand\(\[activePackageScope\],\{wake:false\}\)/);
 const resume=html.slice(end,html.indexOf('  document.addEventListener("visibilitychange"',end));
 assert.match(resume,/refreshUnifiedLiveInBackground\(/);assert.match(resume,/checkPackagesOnDemand\(\[activePackageScope\],\{wake:false\}\)/);
});
test('existing server queue, day gate, bounded batch and LIVE exclusion retained',()=>{
 const server=fs.readFileSync('supabase/functions/yt1988-refresh/index.ts','utf8');
 assert.match(server,/const dailyOpen=clientCheck&&body\?\.daily_open===true/);
 assert.match(server,/vietnamDay\(last\)!==vietnamDay\(now\)/);
 assert.match(server,/if\(dailyOpen\)scopes=scopes\.filter\(scope=>scope!=="live"\)/);
 assert.match(server,/const MAX_SCOPES_PER_RUN=2/);
 assert.match(server,/triggerFollowupRefresh\(rest,authHeaders,pending\)/);
});
