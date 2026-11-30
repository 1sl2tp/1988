-- Run ONLY against disposable PostgreSQL after loading candidate DDL.
-- Single-session regression; concurrency requires separate sessions.
begin;
do $$
declare d date:=(clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date;
  a text:='UC'||repeat('a',22); b text:='UC'||repeat('b',22); t uuid; c integer;
begin
  if not public.yt1988_daily_seed(d,jsonb_build_object('latest',jsonb_build_array(a,b,a),'week',jsonb_build_array(a),'hash_empty','[]'::jsonb)) then raise exception 'seed'; end if;
  if public.yt1988_daily_seed(d,jsonb_build_object('latest',jsonb_build_array(b))) then raise exception 'duplicate seed'; end if;
  select q.claim_token into strict t from public.yt1988_daily_claim(d,1) q;
  select count(*) into c from public.yt1988_daily_claim(d,12);
  if c<>0 then raise exception 'parallel batch'; end if;
  if public.yt1988_daily_ack(d,a,gen_random_uuid(),true) then raise exception 'bad token'; end if;
  if not public.yt1988_daily_ack(d,a,t,true) then raise exception 'valid ack'; end if;
  if public.yt1988_daily_ack(d,a,t,true) then raise exception 'duplicate ack'; end if;
  select q.claim_token into strict t from public.yt1988_daily_claim(d,12) q where q.channel_id=b;
  if not public.yt1988_daily_ack(d,b,t,false) then raise exception 'failed ack'; end if;
  select count(*) into c from public.yt1988_daily_claim(d,12);
  if c<>0 then raise exception 'failed channel retried'; end if;
  if not exists(select 1 from public.yt1988_daily_readiness(d) r where r.scope='latest' and r.total=2 and r.pending=0 and r.succeeded=1 and r.degraded=1) then raise exception 'latest readiness'; end if;
  if not exists(select 1 from public.yt1988_daily_readiness(d) r where r.scope='week' and r.total=1 and r.succeeded=1) then raise exception 'shared membership'; end if;
  if not exists(select 1 from public.yt1988_daily_readiness(d) r where r.scope='hash_empty' and r.total=0) then raise exception 'empty scope'; end if;
  if has_function_privilege('anon','public.yt1988_daily_claim(date,integer)','execute') or has_function_privilege('authenticated','public.yt1988_daily_seed(date,jsonb)','execute') then raise exception 'public execution'; end if;
end $$;
rollback;
