-- E4 candidate only. Requires the canonical cache schema and shared refresh
-- lease/fencing to be verified before integration or deployment.
begin;
create function public.yt1988_daily_commit_cache(
  p_day date,p_channel text,p_token uuid,p_row jsonb
) returns boolean language plpgsql security invoker set search_path='' as $$
declare v_count integer; v_row public.yt1988_channel_cache%rowtype;
begin
  if p_day is distinct from (clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date then
    return false;
  end if;
  if jsonb_typeof(p_row) is distinct from 'object'
     or p_row->>'profile_key' is distinct from 'owner'
     or p_row->>'channel_id' is distinct from p_channel
     or jsonb_typeof(p_row->'items') is distinct from 'array' then
    raise exception 'invalid_daily_cache_row';
  end if;
  -- The ACK takes the cycle lock and verifies the still-valid claim. Both ACK
  -- and cache write commit in the same transaction or both roll back.
  if not public.yt1988_daily_ack(p_day,p_channel,p_token,true) then return false; end if;
  v_row:=jsonb_populate_record(null::public.yt1988_channel_cache,p_row);
  if v_row.version is null or v_row.version<=0 or v_row.checked_at is null
    or v_row.last_success_at is null or v_row.last_error is distinct from ''
    or v_row.retry_after is not null or v_row.hash is null or v_row.hash=''
    or (v_row.checked_at at time zone 'Asia/Ho_Chi_Minh')::date is distinct from p_day
    or v_row.last_success_at is distinct from v_row.checked_at then
    raise exception 'invalid_success_snapshot';
  end if;
  insert into public.yt1988_channel_cache as c
    (profile_key,channel_id,items,hash,newest_video_id,newest_uploaded_at,checked_at,last_success_at,last_error,retry_after,version)
    values (v_row.profile_key,v_row.channel_id,v_row.items,v_row.hash,v_row.newest_video_id,v_row.newest_uploaded_at,v_row.checked_at,v_row.last_success_at,v_row.last_error,v_row.retry_after,v_row.version)
  on conflict(profile_key,channel_id) do update set
    items=excluded.items,hash=excluded.hash,newest_video_id=excluded.newest_video_id,
    newest_uploaded_at=excluded.newest_uploaded_at,checked_at=excluded.checked_at,
    last_success_at=excluded.last_success_at,last_error=excluded.last_error,
    retry_after=excluded.retry_after,version=excluded.version
    where c.version < excluded.version and c.checked_at <= excluded.checked_at;
  get diagnostics v_count=row_count;
  if v_count<>1 then raise exception 'daily_cache_conflict'; end if;
  return true;
end $$;
revoke all on function public.yt1988_daily_commit_cache(date,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.yt1988_daily_commit_cache(date,text,uuid,jsonb) to service_role;
commit;
