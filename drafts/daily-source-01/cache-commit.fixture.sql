-- Only after E3 race completes in the disposable service.
begin;
truncate public.yt1988_daily_cycle cascade;
set local role service_role;
do $$
declare d date:=(clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date;
 a text:='UC'||repeat('a',22); b text:='UC'||repeat('b',22);
 t uuid; ts timestamptz:=clock_timestamp(); row_a jsonb; row_b jsonb;
begin
 perform public.yt1988_daily_seed(d,jsonb_build_object('latest',jsonb_build_array(a,b),'week',jsonb_build_array(a)));
 select claim_token into strict t from public.yt1988_daily_claim(d,1);
 row_a:=jsonb_build_object('profile_key','owner','channel_id',a,'items','[]'::jsonb,'hash','confirmed-empty','checked_at',ts,'last_success_at',ts,'last_error','','version',10);
 if public.yt1988_daily_commit_cache(d,a,gen_random_uuid(),row_a) then raise exception 'wrong token'; end if;
 if exists(select 1 from public.yt1988_channel_cache where channel_id=a) then raise exception 'wrong token wrote cache'; end if;
 if not public.yt1988_daily_commit_cache(d,a,t,row_a) then raise exception 'cache commit'; end if;
 if not exists(select 1 from public.yt1988_channel_cache where channel_id=a and hash='confirmed-empty') then raise exception 'cache missing'; end if;
 if public.yt1988_daily_commit_cache(d,a,t,row_a) then raise exception 'duplicate ack'; end if;
 if not exists(select 1 from public.yt1988_daily_readiness(d) where scope='week' and total=1 and succeeded=1 and pending=0 and degraded=0) then raise exception 'shared ready'; end if;
 if not exists(select 1 from public.yt1988_daily_readiness(d) where scope='latest' and total=2 and pending=1) then raise exception 'partial readiness'; end if;
 select claim_token into strict t from public.yt1988_daily_claim(d,1);
 row_b:=row_a||jsonb_build_object('channel_id',b,'hash','stale','version',1);
 insert into public.yt1988_channel_cache(profile_key,channel_id,items,hash,checked_at,last_success_at,last_error,version)
 values('owner',b,'[]','last-good',ts,ts,'',20);
 begin
  perform public.yt1988_daily_commit_cache(d,b,t,row_b);
  raise exception 'expected conflict';
 exception when others then
  if sqlerrm <> 'daily_cache_conflict' then raise; end if;
 end;
 if not exists(select 1 from public.yt1988_daily_channel where channel_id=b and status='claimed') then raise exception 'ack did not roll back'; end if;
 if not exists(select 1 from public.yt1988_channel_cache where channel_id=b and hash='last-good' and version=20) then raise exception 'last good overwritten'; end if;
 if not public.yt1988_daily_ack(d,b,t,false) then raise exception 'failure ack'; end if;
 if not exists(select 1 from public.yt1988_daily_readiness(d) where scope='latest' and total=2 and succeeded=1 and degraded=1) then raise exception 'degraded readiness'; end if;
 raise notice 'PASS atomic cache+ACK, duplicate/stale rejection, rollback, last-good, shared readiness, confirmed empty';
end $$;
rollback;
