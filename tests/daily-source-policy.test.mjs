import { planDailySources, vietnamDay } from "../supabase/functions/yt1988-refresh/daily-source-policy.mjs";
function runTests(planDailySources,vietnamDay){
  const a="UC"+"a".repeat(22),b="UC"+"b".repeat(22),c="UC"+"c".repeat(22);
  const nowMs=Date.parse("2026-12-01T05:00:00+07:00");
  const base={enabledScopes:["latest","week","hash_music","live","latest","disabled"],selectedByScope:{latest:[a,a,b],week:[a],hash_music:[b],live:[c],disabled:[c]},attemptDayByChannel:{},nowMs};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const result=planDailySources(base);
  const cases=[
    ["05:00 VN day",result.day==="2026-12-01"],
    ["exclude live and unknown scopes",eq(result.scopes,["latest","week","hash_music"])],
    ["dedupe across groups",eq(result.channels,[a,b])],
    ["dedupe within group",eq(result.groups.latest,[a,b])],
    ["same-day attempted channel skipped",eq(planDailySources({...base,attemptDayByChannel:{[a]:"2026-12-01"}}).due,[b])],
    ["previous-day attempted channel eligible",eq(planDailySources({...base,attemptDayByChannel:{[a]:"2026-11-30"}}).due,[a,b])],
    ["all attempted: zero new work",planDailySources({...base,attemptDayByChannel:{[a]:"2026-12-01",[b]:"2026-12-01"}}).due.length===0],
    ["midnight VN rollover",vietnamDay(Date.parse("2026-11-30T16:59:59Z"))==="2026-11-30"&&vietnamDay(Date.parse("2026-11-30T17:00:00Z"))==="2026-12-01"],
    ["empty scopes: zero new work",planDailySources({...base,enabledScopes:[]}).due.length===0],
    ["invalid channel ids excluded",eq(planDailySources({...base,selectedByScope:{latest:["bad",null,a]}}).channels,[a])],
    ["new enabled group reuses attempted channel",planDailySources({...base,enabledScopes:["hash_new"],selectedByScope:{hash_new:[a]},attemptDayByChannel:{[a]:"2026-12-01"}}).due.length===0]
  ];
  for(const [name,pass] of cases)if(!pass)throw Error(name);
  return cases.map(([name])=>name);
}
const passed=runTests(planDailySources,vietnamDay);
for(const name of passed)console.log("PASS "+name);
console.log(`${passed.length}/${passed.length} fixtures passed`);
