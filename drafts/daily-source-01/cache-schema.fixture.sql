-- Disposable fixture modeled on fields in the existing refresh API.
-- NOT a production migration or proof of the deployed schema.
create table public.yt1988_channel_cache(
 profile_key text not null,channel_id text not null,items jsonb not null,
 hash text not null,newest_video_id text,newest_uploaded_at timestamptz,
 checked_at timestamptz not null,last_success_at timestamptz,last_error text,
 retry_after timestamptz,version bigint not null,
 primary key(profile_key,channel_id)
);
alter table public.yt1988_channel_cache enable row level security;
grant select,insert,update on public.yt1988_channel_cache to service_role;
