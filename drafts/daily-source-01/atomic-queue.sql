-- DAILY-SOURCE-01 E2 candidate, NOT an applied migration.
-- Validate against staging PostgreSQL and current canonical schema first.
begin;
create table public.yt1988_daily_cycle (
  profile_key text not null check (profile_key='owner'),
  cycle_day date not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(profile_key,cycle_day)
);
create table public.yt1988_daily_scope (
  profile_key text not null,
  cycle_day date not null,
  scope text not null check(scope in ('latest','week') or scope ~ '^hash_[a-z0-9]+$'),
  primary key(profile_key,cycle_day,scope),
  foreign key(profile_key,cycle_day) references public.yt1988_daily_cycle on delete cascade
);
create table public.yt1988_daily_channel (
  profile_key text not null,
  cycle_day date not null,
  channel_id text not null check(channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  status text not null default 'pending' check(status in ('pending','claimed','success','failed','ambiguous')),
  claim_token uuid,
  claimed_at timestamptz,
  finished_at timestamptz,
  primary key(profile_key,cycle_day,channel_id),
  foreign key(profile_key,cycle_day) references public.yt1988_daily_cycle on delete cascade
);
create table public.yt1988_daily_membership (
  profile_key text not null,
  cycle_day date not null,
  scope text not null,
  channel_id text not null,
  primary key(profile_key,cycle_day,scope,channel_id),
  foreign key(profile_key,cycle_day,scope) references public.yt1988_daily_scope on delete cascade,
  foreign key(profile_key,cycle_day,channel_id) references public.yt1988_daily_channel on delete cascade
);
alter table public.yt1988_daily_cycle enable row level security;
alter table public.yt1988_daily_scope enable row level security;
alter table public.yt1988_daily_channel enable row level security;
alter table public.yt1988_daily_membership enable row level security;
revoke all on public.yt1988_daily_cycle,public.yt1988_daily_scope,public.yt1988_daily_channel,public.yt1988_daily_membership from public,anon,authenticated,service_role;
grant select,insert,update on public.yt1988_daily_cycle,public.yt1988_daily_scope,public.yt1988_daily_channel,public.yt1988_daily_membership to service_role;
-- Trusted caller supplies effective canonical membership; one immutable
-- snapshot per VN day. Empty groups are retained. No LIVE scope allowed.
create function public.yt1988_daily_seed(p_day date,p_groups jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare v_count integer;
begin
  if p_day is distinct from (clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date
    or jsonb_typeof(p_groups) is distinct from 'object' then
    raise exception 'invalid_daily_seed';
  end if;
  if exists(select 1 from jsonb_each(p_groups) g where
    not (g.key in ('latest','week') or g.key ~ '^hash_[a-z0-9]+$')
    or jsonb_typeof(g.value) <> 'array') then raise exception 'invalid_daily_scope'; end if;
  insert into public.yt1988_daily_cycle(profile_key,cycle_day)
    values('owner',p_day) on conflict do nothing;
  get diagnostics v_count=row_count;
  if v_count=0 then return false; end if;
  insert into public.yt1988_daily_scope(profile_key,cycle_day,scope)
    select 'owner',p_day,g.key from jsonb_each(p_groups) g;
  insert into public.yt1988_daily_channel(profile_key,cycle_day,channel_id)
    select distinct 'owner',p_day,c.id from jsonb_each(p_groups) g
    cross join lateral jsonb_array_elements_text(g.value) c(id);
  insert into public.yt1988_daily_membership(profile_key,cycle_day,scope,channel_id)
    select distinct 'owner',p_day,g.key,c.id from jsonb_each(p_groups) g
    cross join lateral jsonb_array_elements_text(g.value) c(id);
  return true;
end $$;
-- Serialize batches on the cycle row. No reclaim of ambiguous attempts.
-- Fixed maximum 12 per batch; an expired claim is terminal/degraded, not retryable.
-- Worker MUST respect a separate shared refresh lease and upstream time budget.
create function public.yt1988_daily_claim(p_day date,p_limit integer default 12)
returns table(channel_id text,claim_token uuid) language plpgsql security invoker set search_path='' as $$
declare v_token uuid:=gen_random_uuid();
begin
  perform 1 from public.yt1988_daily_cycle c
    where c.profile_key='owner' and c.cycle_day=p_day for update;
  if not found then return; end if;
  update public.yt1988_daily_channel q
    set status='ambiguous',finished_at=clock_timestamp()
    where q.profile_key='owner' and q.cycle_day=p_day and q.status='claimed'
      and q.claimed_at<clock_timestamp()-interval '10 minutes';
  if exists(select 1 from public.yt1988_daily_channel q where q.profile_key='owner'
    and q.cycle_day=p_day and q.status='claimed') then return; end if;
  -- Never start fresh upstream attempts for yesterday's cycle.
  if p_day is distinct from (clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date then
    update public.yt1988_daily_channel q set status='ambiguous',finished_at=clock_timestamp()
      where q.profile_key='owner' and q.cycle_day=p_day and q.status='pending';
    return;
  end if;
  return query with chosen as (
    select q.channel_id from public.yt1988_daily_channel q
    where q.profile_key='owner' and q.cycle_day=p_day and q.status='pending'
    order by q.channel_id limit greatest(0,least(coalesce(p_limit,0),12))
    for update skip locked
  )
  update public.yt1988_daily_channel q set status='claimed',claim_token=v_token,claimed_at=clock_timestamp()
    from chosen c where q.profile_key='owner' and q.cycle_day=p_day and q.channel_id=c.channel_id
      and q.status='pending'
    returning q.channel_id,q.claim_token;
end $$;
-- ACK only after durable cache write and confirmed upstream outcome.
-- Stale/duplicate ACK returns false. No caller may turn a failure into success.
create function public.yt1988_daily_ack(p_day date,p_channel text,p_token uuid,p_success boolean)
returns boolean language plpgsql security invoker set search_path='' as $$
declare v_count integer;
begin
  if p_success is null then raise exception 'missing_outcome'; end if;
  perform 1 from public.yt1988_daily_cycle c where c.profile_key='owner' and c.cycle_day=p_day for update;
  if not found then return false; end if;
  update public.yt1988_daily_channel q set status=case when p_success then 'success' else 'failed' end,
    finished_at=clock_timestamp()
  where q.profile_key='owner' and q.cycle_day=p_day and q.channel_id=p_channel
    and q.status='claimed' and q.claim_token=p_token
    and q.claimed_at>=clock_timestamp()-interval '10 minutes';
  get diagnostics v_count=row_count;
  return v_count=1;
end $$;
-- Readiness only; NOT permission to publish without checking current
-- canonical membership/revision, cache validity and package verification.
create function public.yt1988_daily_readiness(p_day date)
returns table(scope text,total bigint,pending bigint,succeeded bigint,degraded bigint)
language sql stable security invoker set search_path='' as $$
  select s.scope,count(q.channel_id),
    count(*) filter(where q.status in ('pending','claimed')),
    count(*) filter(where q.status='success'),
    count(*) filter(where q.status in ('failed','ambiguous'))
  from public.yt1988_daily_scope s
  left join public.yt1988_daily_membership m using(profile_key,cycle_day,scope)
  left join public.yt1988_daily_channel q using(profile_key,cycle_day,channel_id)
  where s.profile_key='owner' and s.cycle_day=p_day
  group by s.scope order by s.scope
$$;
revoke all on function public.yt1988_daily_seed(date,jsonb),public.yt1988_daily_claim(date,integer),public.yt1988_daily_ack(date,text,uuid,boolean),public.yt1988_daily_readiness(date) from public,anon,authenticated;
grant execute on function public.yt1988_daily_seed(date,jsonb),public.yt1988_daily_claim(date,integer),public.yt1988_daily_ack(date,text,uuid,boolean),public.yt1988_daily_readiness(date) to service_role;
commit;
