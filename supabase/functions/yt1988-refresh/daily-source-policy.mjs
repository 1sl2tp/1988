// Draft pure policy only. No I/O, scheduler, authorization or persistence.
// Input selectedByScope must already reflect canonical selected/blocked rules.
// attemptDayByChannel must be derived from durable atomic attempt claims, not package timestamps.
export function vietnamDay(ms){return new Date(ms+7*60*60*1000).toISOString().slice(0,10)}
export function planDailySources({enabledScopes,selectedByScope,attemptDayByChannel,nowMs}){
  const day=vietnamDay(nowMs);
  const scopes=[...new Set(enabledScopes)].filter(s=>s==="latest"||s==="week"||/^hash_[a-z0-9]+$/.test(s));
  const groups=Object.fromEntries(scopes.map(s=>[s,[...new Set((selectedByScope[s]||[]).filter(id=>typeof id==="string"&&/^UC[A-Za-z0-9_-]{22}$/.test(id)))]]));
  const channels=[...new Set(scopes.flatMap(s=>groups[s]))];
  const due=channels.filter(id=>attemptDayByChannel[id]!==day);
  return {day,scopes,groups,channels,due};
}
