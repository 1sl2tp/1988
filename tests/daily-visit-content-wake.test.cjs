'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {dailyScopes,run}=require('../scripts/wake-daily-packages.cjs');
const html=fs.readFileSync('index.html','utf8');
const workflow=fs.readFileSync('.github/workflows/daily-package-wake.yml','utf8');
const state={state:{hashtags:[{id:'hash_music'},{id:'hash_music'},{hashtag_id:'hash_sport'},{id:'hash_off',enabled:false},{id:'live'},{id:'bad'}]}};
function fixture({stateReply=state,refreshReply={ok:true,queued:true,pending_scopes:['hash_music']},http=200}={}){
 const calls=[];
 const fetchImpl=async(url,options)=>{calls.push({url,...options});return calls.length===1?{ok:true,json:async()=>stateReply}:{ok:http===200,status:http,json:async()=>refreshReply};};
 return {calls,fetchImpl};
}
test('daily scheduler sends exactly one existing POST for every enabled non-LIVE scope',async()=>{
 const f=fixture();const result=await run(f);
 assert.equal(f.calls.length,2);assert.match(f.calls[0].url,/yt1988-state\?view=lite$/);assert.equal(f.calls[0].method,'GET');
 assert.match(f.calls[1].url,/yt1988-refresh$/);assert.equal(f.calls[1].method,'POST');
 assert.deepEqual(JSON.parse(f.calls[1].body),{scopes:['latest','week','hash_music','hash_sport'],client_check:true,daily_open:true});
 assert.equal(result.accepted,true);assert.equal(result.queued,true);assert.equal(result.pendingScopes,1);
});
test('bad roster fails closed before any POST',async()=>{const f=fixture({stateReply:{ok:true}});await assert.rejects(run(f),/invalid_source_roster/);assert.equal(f.calls.length,1);});
test('empty valid custom roster keeps both normal system scopes',()=>assert.deepEqual(dailyScopes({hashtags:[]}),['latest','week']));
test('busy, HTTP or application failure never retries',async()=>{
 for(const opts of [{refreshReply:{ok:true,reason:'refresh_already_running'}},{http:503},{refreshReply:{ok:false}}]){
  const f=fixture(opts);await assert.rejects(run(f));assert.equal(f.calls.length,2);
 }
});
test('not_due accepted, not falsely claimed completed',async()=>{const f=fixture({refreshReply:{ok:true,skipped:true,reason:'not_due'}});const out=await run(f);assert.equal(out.skipped,true);assert.equal(out.reportedScopes,null);});
test('workflow runs once per day at 05:00 VN, not on PR/push; no secrets',()=>{assert.match(workflow,/cron: '0 22 \* \* \*'/);assert.doesNotMatch(workflow,/pull_request:|push:|workflow_dispatch:|secrets\./);assert.match(workflow,/cancel-in-progress: false/);});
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
test('server source retains original queue, day gate and explicit LIVE exclusion',()=>{
 const server=fs.readFileSync('supabase/functions/yt1988-refresh/index.ts','utf8');
 assert.match(server,/const dailyOpen=clientCheck&&body\?\.daily_open===true/);
 assert.match(server,/vietnamDay\(last\)!==vietnamDay\(now\)/);
 assert.match(server,/if\(dailyOpen\)scopes=scopes\.filter\(scope=>scope!=="live"\)/);
 assert.match(server,/const MAX_SCOPES_PER_RUN=2/);
 assert.match(server,/triggerFollowupRefresh\(rest,authHeaders,pending\)/);
});
