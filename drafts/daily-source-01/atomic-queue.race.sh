#!/usr/bin/env bash
# Disposable PostgreSQL ONLY. Never pass production credentials.
set -euo pipefail
: "${DAILY_TEST_CONTAINER:?dedicated postgres service container required}"
db=("$DAILY_TEST_CONTAINER")
p() { docker exec -i "${db[0]}" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
q() { p -Atq -c "$1"; }
expect() { if [[ "$1" != "$2" ]]; then echo "FAIL $3 expected=$2 actual=$1"; exit 1; fi; echo "PASS $3"; }
tmp="$(mktemp -d)"
cleanup() { rm -rf "$tmp"; }
trap cleanup EXIT
# Roles match Supabase semantics without any external service.
p <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
SQL
p < drafts/daily-source-01/atomic-queue.sql
# Execute fixture with the actual intended caller role.
sed '/^begin;$/a SET LOCAL ROLE service_role;' drafts/daily-source-01/atomic-queue.fixture.sql | p
echo 'PASS SQL fixture (service_role)'
d="$(q "select (clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date")"
a="UC$(printf '%022d' 1)"
expect "$(q "set role service_role; select public.yt1988_daily_seed('$d',jsonb_build_object('latest',(select jsonb_agg('UC'||lpad(i::text,22,'0')) from generate_series(1,14) i),'week',jsonb_build_array('$a'),'hash_empty','[]'::jsonb))")" t 'seed 14 unique channels / three scopes'
# A holds a real transaction open after claiming; B competes for the cycle row.
mkfifo "$tmp/a.in"
exec 3<>"$tmp/a.in"
docker exec -i -e PGAPPNAME=daily_source_worker_a "${db[0]}" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -Atq <"$tmp/a.in" >"$tmp/a.out" 2>"$tmp/a.err" &
pid_a=$!
printf "begin; set local role service_role; select count(*) from public.yt1988_daily_claim('%s',99);\n" "$d" >&3
wait_for() { local query="$1" result; for _ in $(seq 1 50); do result="$(q "$query")"; [[ "$result" == 1 ]] && return 0; sleep 0.1; done; echo 'FAIL session state barrier'; return 1; }
wait_for "select count(*) from pg_stat_activity where application_name='daily_source_worker_a' and state='idle in transaction' and query like '%yt1988_daily_claim%'"
docker exec -i -e PGAPPNAME=daily_source_worker_b "${db[0]}" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -Atq -c "set role service_role; select count(*) from public.yt1988_daily_claim('$d',12)" >"$tmp/b.out" 2>"$tmp/b.err" &
pid_b=$!
wait_for "select count(*) from pg_stat_activity where application_name='daily_source_worker_b' and wait_event_type='Lock'"
printf 'commit;\n\\q\n' >&3
exec 3>&-
wait "$pid_a"; wait "$pid_b"
expect "$(cat "$tmp/a.out")" 12 'worker A capped at 12'
expect "$(cat "$tmp/b.out")" 0 'worker B blocked then returned zero'
expect "$(q "select count(*) from public.yt1988_daily_channel where status='claimed'")" 12 'no duplicate claims'
expect "$(q "set role service_role; select count(*) from public.yt1988_daily_readiness('$d') where scope='latest' and total=14 and pending=14")" 1 'partial batch cannot publish'
expect "$(q "select count(*) from public.yt1988_daily_channel where status='pending'")" 2 'two pending after first batch'
# Durable status check: stale/unknown token cannot acknowledge.
expect "$(q "set role service_role; select public.yt1988_daily_ack('$d','$a',gen_random_uuid(),true)")" f 'wrong token rejected'
expect "$(q "set role service_role; select count(*) from public.yt1988_daily_channel where status='claimed' and public.yt1988_daily_ack(cycle_day,channel_id,claim_token,true)")" 12 'ack first batch'
expect "$(q "set role service_role; select count(*) from public.yt1988_daily_claim('$d',12)")" 2 'remaining channels claimed'
# Expired claims are ambiguous, never retried or mistaken for success.
q "update public.yt1988_daily_channel set claimed_at=clock_timestamp()-interval '11 minutes' where status='claimed'" >/dev/null
expect "$(q "set role service_role; select count(*) from public.yt1988_daily_channel where status='claimed' and public.yt1988_daily_ack(cycle_day,channel_id,claim_token,true)")" 0 'expired ACK rejected'
expect "$(q "set role service_role; select count(*) from public.yt1988_daily_claim('$d',12)")" 0 'expired claims never reattempted'
expect "$(q "set role service_role; select count(*) from public.yt1988_daily_readiness('$d') where scope='latest' and total=14 and pending=0 and succeeded=12 and degraded=2")" 1 'degraded package gate'
expect "$(q "set role service_role; select count(*) from public.yt1988_daily_readiness('$d') where scope='week' and total=1 and succeeded=1")" 1 'overlap uses same result'
expect "$(q "set role service_role; select count(*) from public.yt1988_daily_readiness('$d') where scope='hash_empty' and total=0 and pending=0 and degraded=0")" 1 'empty scope distinguished'
if p -c "set role anon; select * from public.yt1988_daily_claim('$d',1)" >"$tmp/anon.out" 2>&1; then echo 'FAIL anon claim allowed'; exit 1; fi
grep -qi 'permission denied' "$tmp/anon.out"; echo 'PASS anon claim rejected'
if p -c "set role service_role; select public.yt1988_daily_seed('$d',jsonb_build_object('live','[]'::jsonb))" >"$tmp/live.out" 2>&1; then echo 'FAIL LIVE seed allowed'; exit 1; fi
grep -q 'invalid_daily_scope' "$tmp/live.out"; echo 'PASS LIVE rejected'
echo 'DAILY-SOURCE-01 isolated PostgreSQL checks complete'

# E4: transactional cache bridge against a modeled canonical schema.
p < drafts/daily-source-01/cache-schema.fixture.sql
p < drafts/daily-source-01/cache-commit.sql
p < drafts/daily-source-01/cache-commit.fixture.sql
echo 'DAILY-SOURCE-01 E4 cache commit fixtures complete'
