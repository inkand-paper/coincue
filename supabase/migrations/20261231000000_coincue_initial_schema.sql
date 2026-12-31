-- CoinCue Initial Database Schema (Postgres 17 / Supabase)
-- Security model:
-- 1. All public tables enforce Row-Level Security (RLS) scoped to `TO authenticated` with `(select auth.uid())`.
-- 2. Encrypted exchange API credentials and internal worker state live in the non-exposed `private` schema.
-- 3. Server-only privileged RPCs verify a 256-bit `SERVER_RPC_SECRET` against its SHA-256 digest in `private.server_config`
--    and enforce `SET search_path = ''`.

create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Internal server configuration (stores SHA-256 digest of SERVER_RPC_SECRET)
create table if not exists private.server_config (
  key text primary key,
  secret_sha256 text not null,
  updated_at timestamptz not null default now()
);

-- Encrypted Exchange API Credentials (never exposed via PostgREST Data API)
create table if not exists private.exchange_credentials (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  exchange text not null default 'binance' check (exchange in ('binance')),
  api_key_encrypted text not null,
  api_secret_encrypted text not null,
  api_key_masked text not null,
  can_trade boolean not null default true,
  can_withdraw boolean not null default false check (can_withdraw = false),
  verified_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, exchange)
);

create index if not exists private_exchange_credentials_user_id_idx
  on private.exchange_credentials (user_id);

-- Idempotency log for Vercel Schedules executionIds
create table if not exists private.schedule_runs (
  execution_id text primary key,
  schedule_name text not null,
  ran_at timestamptz not null default now()
);

revoke all on all tables in schema private from public, anon, authenticated;

-- Constant-time verification helper for server-only RPCs
create or replace function private.verify_server_secret(p_secret text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expected text;
  v_actual text;
begin
  if p_secret is null or length(p_secret) < 16 then
    raise exception 'Unauthorized server RPC call' using errcode = '42501';
  end if;

  select sc.secret_sha256
    into v_expected
    from private.server_config sc
   where sc.key = 'server_rpc_secret';

  if v_expected is null then
    raise exception 'Server RPC secret is not configured' using errcode = '42501';
  end if;

  v_actual := encode(extensions.digest(convert_to(p_secret, 'UTF8'), 'sha256'), 'hex');

  if v_actual is distinct from v_expected then
    raise exception 'Unauthorized server RPC call' using errcode = '42501';
  end if;
end;
$$;

revoke execute on function private.verify_server_secret(text) from public, anon, authenticated;

-- Helper to advance an alarm's next_run_at cleanly into the future without burst catch-ups
create or replace function private.compute_next_run_at(
  p_prev_next timestamptz,
  p_interval_type text,
  p_interval_value integer
)
returns timestamptz
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_step interval;
  v_next timestamptz;
  v_now timestamptz := now();
begin
  v_step := case p_interval_type
    when 'minutes' then make_interval(mins => greatest(p_interval_value, 1))
    when 'hours'   then make_interval(hours => greatest(p_interval_value, 1))
    when 'daily'   then make_interval(days => greatest(p_interval_value, 1))
    when 'weekly'  then make_interval(days => 7 * greatest(p_interval_value, 1))
    else make_interval(days => 1)
  end;

  v_next := coalesce(p_prev_next, v_now) + v_step;
  while v_next <= v_now loop
    v_next := v_next + v_step;
  end loop;

  return v_next;
end;
$$;

revoke execute on function private.compute_next_run_at(timestamptz, text, integer) from public, anon, authenticated;

-- ============================================================================
-- PUBLIC TABLES (All protected by RLS)
-- ============================================================================

-- 1. User Profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  default_trading_mode text not null default 'demo' check (default_trading_mode in ('demo', 'live')),
  demo_balance_usdt numeric(20, 8) not null default 10000.00000000 check (demo_balance_usdt >= 0),
  binance_connected boolean not null default false,
  binance_key_masked text,
  binance_connected_at timestamptz,
  telegram_chat_id text,
  telegram_username text,
  telegram_linked_at timestamptz,
  timezone text not null default 'Asia/Dhaka',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.profiles force row level security;

create policy profiles_select_own on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);

create policy profiles_insert_own on public.profiles
  for insert to authenticated
  with check ((select auth.uid()) = id);

create policy profiles_update_own on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- Auto-create profile row when a user signs up via Supabase Auth
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    new.email,
    coalesce(split_part(new.email, '@', 1), 'Investor')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke execute on function private.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- 2. Demo Wallet Holdings
create table if not exists public.demo_holdings (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  base_asset text not null,
  quote_asset text not null default 'USDT',
  quantity numeric(28, 12) not null default 0 check (quantity >= 0),
  total_invested_usdt numeric(20, 8) not null default 0 check (total_invested_usdt >= 0),
  avg_buy_price numeric(24, 10) not null default 0 check (avg_buy_price >= 0),
  updated_at timestamptz not null default now(),
  unique (user_id, symbol)
);

alter table public.demo_holdings enable row level security;
alter table public.demo_holdings force row level security;

create policy demo_holdings_select_own on public.demo_holdings
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- 3. Investment Alarms
create table if not exists public.investment_alarms (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  symbol text not null,
  base_asset text not null,
  quote_asset text not null default 'USDT',
  amount_usdt numeric(20, 8) not null check (amount_usdt >= 1 and amount_usdt <= 1000000),
  trading_mode text not null default 'demo' check (trading_mode in ('demo', 'live')),
  require_approval boolean not null default true,
  approval_expiry_minutes integer not null default 15 check (approval_expiry_minutes between 2 and 1440),
  interval_type text not null check (interval_type in ('minutes', 'hours', 'daily', 'weekly')),
  interval_value integer not null default 1 check (interval_value >= 1 and interval_value <= 10080),
  alarm_time text,
  day_of_week smallint check (day_of_week is null or (day_of_week between 0 and 6)),
  timezone text not null default 'Asia/Dhaka',
  max_runs integer check (max_runs is null or (max_runs >= 1 and max_runs <= 10000)),
  completed_runs integer not null default 0 check (completed_runs >= 0),
  triggered_runs integer not null default 0 check (triggered_runs >= 0),
  is_active boolean not null default true,
  status text not null default 'active' check (status in ('active', 'paused', 'completed')),
  next_run_at timestamptz not null,
  last_triggered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists investment_alarms_user_id_idx
  on public.investment_alarms (user_id, created_at desc);

create index if not exists investment_alarms_due_idx
  on public.investment_alarms (next_run_at)
  where is_active = true and status = 'active';

alter table public.investment_alarms enable row level security;
alter table public.investment_alarms force row level security;

create policy investment_alarms_select_own on public.investment_alarms
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy investment_alarms_insert_own on public.investment_alarms
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy investment_alarms_update_own on public.investment_alarms
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy investment_alarms_delete_own on public.investment_alarms
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 4. Investment Executions (Alarm triggers, pending approvals, completed/skipped trades)
create table if not exists public.investment_executions (
  id bigint generated always as identity primary key,
  public_token uuid not null default gen_random_uuid() unique,
  alarm_id bigint references public.investment_alarms(id) on delete set null,
  user_id uuid not null references auth.users(id) on delete cascade,
  alarm_name text not null default 'Investment Alarm',
  symbol text not null,
  base_asset text not null,
  quote_asset text not null default 'USDT',
  trading_mode text not null check (trading_mode in ('demo', 'live')),
  amount_usdt numeric(20, 8) not null,
  run_number integer not null default 1,
  max_runs_snapshot integer,
  status text not null check (status in ('awaiting_approval', 'executing', 'completed', 'skipped', 'expired', 'failed')),
  quoted_price numeric(24, 10),
  executed_price numeric(24, 10),
  executed_quantity numeric(28, 12),
  exchange_order_id text,
  telegram_message_id bigint,
  telegram_chat_id text,
  decision_source text check (decision_source is null or decision_source in ('telegram', 'dashboard', 'auto', 'system_expiry')),
  error_message text,
  expires_at timestamptz,
  triggered_at timestamptz not null default now(),
  decided_at timestamptz,
  executed_at timestamptz
);

create index if not exists investment_executions_user_id_idx
  on public.investment_executions (user_id, triggered_at desc);

create index if not exists investment_executions_alarm_id_idx
  on public.investment_executions (alarm_id);

create index if not exists investment_executions_pending_idx
  on public.investment_executions (expires_at)
  where status = 'awaiting_approval';

alter table public.investment_executions enable row level security;
alter table public.investment_executions force row level security;

create policy investment_executions_select_own on public.investment_executions
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- 5. One-Time Telegram Account Link Tokens
create table if not exists public.telegram_link_tokens (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  token text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists telegram_link_tokens_user_id_idx
  on public.telegram_link_tokens (user_id);

alter table public.telegram_link_tokens enable row level security;
alter table public.telegram_link_tokens force row level security;

create policy telegram_link_tokens_select_own on public.telegram_link_tokens
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy telegram_link_tokens_insert_own on public.telegram_link_tokens
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy telegram_link_tokens_delete_own on public.telegram_link_tokens
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Explicit Data API grants on public tables (paired with strict RLS)
grant usage on schema public to anon, authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select on public.demo_holdings to authenticated;
grant select, insert, update, delete on public.investment_alarms to authenticated;
grant select on public.investment_executions to authenticated;
grant select, insert, delete on public.telegram_link_tokens to authenticated;

-- ============================================================================
-- SERVER-ONLY PRIVILEGED RPC FUNCTIONS (Guarded by 256-bit SERVER_RPC_SECRET)
-- ============================================================================

-- 1. Store encrypted Binance credentials (requires SERVER_RPC_SECRET + matching authenticated user)
create or replace function public.server_upsert_binance_credentials(
  p_server_secret text,
  p_user_id uuid,
  p_api_key_encrypted text,
  p_api_secret_encrypted text,
  p_api_key_masked text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.verify_server_secret(p_server_secret);

  if (select auth.uid()) is distinct from p_user_id then
    raise exception 'User identity mismatch' using errcode = '42501';
  end if;

  insert into private.exchange_credentials (
    user_id,
    exchange,
    api_key_encrypted,
    api_secret_encrypted,
    api_key_masked,
    can_trade,
    can_withdraw,
    verified_at,
    updated_at
  )
  values (
    p_user_id,
    'binance',
    p_api_key_encrypted,
    p_api_secret_encrypted,
    p_api_key_masked,
    true,
    false,
    now(),
    now()
  )
  on conflict (user_id, exchange) do update set
    api_key_encrypted = excluded.api_key_encrypted,
    api_secret_encrypted = excluded.api_secret_encrypted,
    api_key_masked = excluded.api_key_masked,
    can_trade = true,
    can_withdraw = false,
    verified_at = now(),
    updated_at = now();

  update public.profiles
     set binance_connected = true,
         binance_key_masked = p_api_key_masked,
         binance_connected_at = now(),
         updated_at = now()
   where id = p_user_id;
end;
$$;

-- 2. Disconnect Binance credentials
create or replace function public.server_disconnect_binance_credentials(
  p_server_secret text,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.verify_server_secret(p_server_secret);

  if (select auth.uid()) is distinct from p_user_id then
    raise exception 'User identity mismatch' using errcode = '42501';
  end if;

  delete from private.exchange_credentials
   where user_id = p_user_id and exchange = 'binance';

  update public.profiles
     set binance_connected = false,
         binance_key_masked = null,
         default_trading_mode = 'demo',
         updated_at = now()
   where id = p_user_id;

  update public.investment_alarms
     set is_active = false,
         status = 'paused',
         updated_at = now()
   where user_id = p_user_id
     and trading_mode = 'live'
     and status = 'active';
end;
$$;

-- 3. Retrieve encrypted Binance credentials on the server for order execution
create or replace function public.server_get_binance_credentials(
  p_server_secret text,
  p_user_id uuid
)
returns table (
  api_key_encrypted text,
  api_secret_encrypted text,
  api_key_masked text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.verify_server_secret(p_server_secret);

  return query
  select ec.api_key_encrypted, ec.api_secret_encrypted, ec.api_key_masked
    from private.exchange_credentials ec
   where ec.user_id = p_user_id
     and ec.exchange = 'binance';
end;
$$;

-- 4. Reset Demo Wallet back to $10,000 virtual USDT
create or replace function public.server_reset_demo_wallet(
  p_server_secret text,
  p_user_id uuid,
  p_initial_balance numeric default 10000
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.verify_server_secret(p_server_secret);

  if (select auth.uid()) is distinct from p_user_id then
    raise exception 'User identity mismatch' using errcode = '42501';
  end if;

  delete from public.demo_holdings where user_id = p_user_id;

  update public.profiles
     set demo_balance_usdt = greatest(coalesce(p_initial_balance, 10000), 0),
         updated_at = now()
   where id = p_user_id;
end;
$$;

-- 5. Idempotency check for Vercel Schedules executionId
create or replace function public.server_record_schedule_run(
  p_server_secret text,
  p_execution_id text,
  p_schedule_name text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.verify_server_secret(p_server_secret);

  insert into private.schedule_runs (execution_id, schedule_name)
  values (p_execution_id, p_schedule_name)
  on conflict (execution_id) do nothing;

  return found;
end;
$$;

-- 6. Expire stale approval prompts
create or replace function public.server_expire_stale_executions(
  p_server_secret text
)
returns table (
  execution_id bigint,
  public_token uuid,
  symbol text,
  amount_usdt numeric,
  telegram_chat_id text,
  telegram_message_id bigint
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.verify_server_secret(p_server_secret);

  return query
  update public.investment_executions ie
     set status = 'expired',
         decision_source = 'system_expiry',
         decided_at = now()
   where ie.status = 'awaiting_approval'
     and ie.expires_at is not null
     and ie.expires_at <= now()
  returning ie.id, ie.public_token, ie.symbol, ie.amount_usdt, ie.telegram_chat_id, ie.telegram_message_id;
end;
$$;

-- 7. Atomically claim due alarms using FOR UPDATE SKIP LOCKED
create or replace function public.server_claim_due_alarms(
  p_server_secret text,
  p_batch_limit integer default 25
)
returns table (
  execution_id bigint,
  public_token uuid,
  alarm_id bigint,
  user_id uuid,
  alarm_name text,
  symbol text,
  base_asset text,
  quote_asset text,
  trading_mode text,
  amount_usdt numeric,
  require_approval boolean,
  approval_expiry_minutes integer,
  run_number integer,
  max_runs integer,
  expires_at timestamptz,
  telegram_chat_id text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alarm record;
  v_exec_id bigint;
  v_token uuid;
  v_expires timestamptz;
  v_run_num integer;
  v_tg_chat text;
begin
  perform private.verify_server_secret(p_server_secret);

  for v_alarm in
    select a.*
      from public.investment_alarms a
     where a.is_active = true
       and a.status = 'active'
       and a.next_run_at <= now()
       and (a.max_runs is null or a.completed_runs < a.max_runs)
     order by a.next_run_at asc
     limit greatest(coalesce(p_batch_limit, 25), 1)
     for update skip locked
  loop
    -- Expire any previous pending approval on the same alarm before firing the next cue
    update public.investment_executions
       set status = 'expired',
           decision_source = 'system_expiry',
           decided_at = now()
     where public.investment_executions.alarm_id = v_alarm.id
       and public.investment_executions.status = 'awaiting_approval';

    select p.telegram_chat_id
      into v_tg_chat
      from public.profiles p
     where p.id = v_alarm.user_id;

    v_run_num := v_alarm.completed_runs + 1;
    v_expires := case
      when v_alarm.require_approval then now() + make_interval(mins => v_alarm.approval_expiry_minutes)
      else null
    end;

    insert into public.investment_executions (
      alarm_id,
      user_id,
      alarm_name,
      symbol,
      base_asset,
      quote_asset,
      trading_mode,
      amount_usdt,
      run_number,
      max_runs_snapshot,
      status,
      telegram_chat_id,
      decision_source,
      expires_at
    )
    values (
      v_alarm.id,
      v_alarm.user_id,
      v_alarm.name,
      v_alarm.symbol,
      v_alarm.base_asset,
      v_alarm.quote_asset,
      v_alarm.trading_mode,
      v_alarm.amount_usdt,
      v_run_num,
      v_alarm.max_runs,
      case when v_alarm.require_approval then 'awaiting_approval' else 'executing' end,
      v_tg_chat,
      case when v_alarm.require_approval then null else 'auto' end,
      v_expires
    )
    returning id, public.investment_executions.public_token
      into v_exec_id, v_token;

    update public.investment_alarms
       set triggered_runs = v_alarm.triggered_runs + 1,
           last_triggered_at = now(),
           next_run_at = private.compute_next_run_at(v_alarm.next_run_at, v_alarm.interval_type, v_alarm.interval_value),
           updated_at = now()
     where id = v_alarm.id;

    execution_id := v_exec_id;
    public_token := v_token;
    alarm_id := v_alarm.id;
    user_id := v_alarm.user_id;
    alarm_name := v_alarm.name;
    symbol := v_alarm.symbol;
    base_asset := v_alarm.base_asset;
    quote_asset := v_alarm.quote_asset;
    trading_mode := v_alarm.trading_mode;
    amount_usdt := v_alarm.amount_usdt;
    require_approval := v_alarm.require_approval;
    approval_expiry_minutes := v_alarm.approval_expiry_minutes;
    run_number := v_run_num;
    max_runs := v_alarm.max_runs;
    expires_at := v_expires;
    telegram_chat_id := v_tg_chat;
    return next;
  end loop;
end;
$$;

-- 8. Instant manual trigger ("Test Ring Now") for an authenticated user's own alarm
create or replace function public.server_trigger_alarm_now(
  p_server_secret text,
  p_user_id uuid,
  p_alarm_id bigint
)
returns table (
  execution_id bigint,
  public_token uuid,
  alarm_id bigint,
  user_id uuid,
  alarm_name text,
  symbol text,
  base_asset text,
  quote_asset text,
  trading_mode text,
  amount_usdt numeric,
  require_approval boolean,
  approval_expiry_minutes integer,
  run_number integer,
  max_runs integer,
  expires_at timestamptz,
  telegram_chat_id text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alarm public.investment_alarms%rowtype;
  v_exec_id bigint;
  v_token uuid;
  v_expires timestamptz;
  v_run_num integer;
  v_tg_chat text;
begin
  perform private.verify_server_secret(p_server_secret);

  if (select auth.uid()) is distinct from p_user_id then
    raise exception 'User identity mismatch' using errcode = '42501';
  end if;

  select *
    into v_alarm
    from public.investment_alarms a
   where a.id = p_alarm_id
     and a.user_id = p_user_id
   for update;

  if not found then
    raise exception 'Alarm not found' using errcode = 'P0002';
  end if;

  if v_alarm.max_runs is not null and v_alarm.completed_runs >= v_alarm.max_runs then
    raise exception 'Alarm has already completed all scheduled investments' using errcode = 'P0001';
  end if;

  -- Expire any currently open prompt on this alarm
  update public.investment_executions
     set status = 'expired',
         decision_source = 'system_expiry',
         decided_at = now()
   where public.investment_executions.alarm_id = v_alarm.id
     and public.investment_executions.status = 'awaiting_approval';

  select p.telegram_chat_id
    into v_tg_chat
    from public.profiles p
   where p.id = v_alarm.user_id;

  v_run_num := v_alarm.completed_runs + 1;
  v_expires := case
    when v_alarm.require_approval then now() + make_interval(mins => v_alarm.approval_expiry_minutes)
    else null
  end;

  insert into public.investment_executions (
    alarm_id,
    user_id,
    alarm_name,
    symbol,
    base_asset,
    quote_asset,
    trading_mode,
    amount_usdt,
    run_number,
    max_runs_snapshot,
    status,
    telegram_chat_id,
    decision_source,
    expires_at
  )
  values (
    v_alarm.id,
    v_alarm.user_id,
    v_alarm.name,
    v_alarm.symbol,
    v_alarm.base_asset,
    v_alarm.quote_asset,
    v_alarm.trading_mode,
    v_alarm.amount_usdt,
    v_run_num,
    v_alarm.max_runs,
    case when v_alarm.require_approval then 'awaiting_approval' else 'executing' end,
    v_tg_chat,
    case when v_alarm.require_approval then null else 'auto' end,
    v_expires
  )
  returning id, public.investment_executions.public_token
    into v_exec_id, v_token;

  update public.investment_alarms
     set triggered_runs = v_alarm.triggered_runs + 1,
         last_triggered_at = now(),
         updated_at = now()
   where id = v_alarm.id;

  return query
  select
    v_exec_id,
    v_token,
    v_alarm.id,
    v_alarm.user_id,
    v_alarm.name,
    v_alarm.symbol,
    v_alarm.base_asset,
    v_alarm.quote_asset,
    v_alarm.trading_mode,
    v_alarm.amount_usdt,
    v_alarm.require_approval,
    v_alarm.approval_expiry_minutes,
    v_run_num,
    v_alarm.max_runs,
    v_expires,
    v_tg_chat;
end;
$$;

-- 9. Update quoted price and Telegram message metadata on an execution
create or replace function public.server_update_execution_quote(
  p_server_secret text,
  p_execution_id bigint,
  p_quoted_price numeric,
  p_telegram_chat_id text default null,
  p_telegram_message_id bigint default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.verify_server_secret(p_server_secret);

  update public.investment_executions
     set quoted_price = coalesce(p_quoted_price, quoted_price),
         telegram_chat_id = coalesce(p_telegram_chat_id, telegram_chat_id),
         telegram_message_id = coalesce(p_telegram_message_id, telegram_message_id)
   where id = p_execution_id;
end;
$$;

-- 10. Atomically claim an awaiting_approval execution for Approve or Skip (prevents double-buy!)
create or replace function public.server_claim_execution_for_action(
  p_server_secret text,
  p_public_token uuid,
  p_action text,
  p_decision_source text,
  p_expected_user_id uuid default null,
  p_expected_telegram_chat_id text default null
)
returns table (
  claim_outcome text,
  execution_id bigint,
  user_id uuid,
  alarm_id bigint,
  alarm_name text,
  symbol text,
  base_asset text,
  quote_asset text,
  trading_mode text,
  amount_usdt numeric,
  run_number integer,
  max_runs_snapshot integer,
  current_status text,
  telegram_chat_id text,
  telegram_message_id bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exec public.investment_executions%rowtype;
  v_profile_chat text;
begin
  perform private.verify_server_secret(p_server_secret);

  if p_action not in ('approve', 'skip') then
    raise exception 'Invalid action' using errcode = '22023';
  end if;

  select *
    into v_exec
    from public.investment_executions ie
   where ie.public_token = p_public_token
   for update;

  if not found then
    return query select
      'not_found'::text, null::bigint, null::uuid, null::bigint, null::text,
      null::text, null::text, null::text, null::text, null::numeric,
      null::integer, null::integer, null::text, null::text, null::bigint;
    return;
  end if;

  if p_expected_user_id is not null and v_exec.user_id is distinct from p_expected_user_id then
    raise exception 'Forbidden execution ownership' using errcode = '42501';
  end if;

  if p_expected_telegram_chat_id is not null then
    select p.telegram_chat_id into v_profile_chat
      from public.profiles p
     where p.id = v_exec.user_id;

    if v_profile_chat is distinct from p_expected_telegram_chat_id then
      raise exception 'Forbidden Telegram chat ownership' using errcode = '42501';
    end if;
  end if;

  if v_exec.status <> 'awaiting_approval' then
    return query select
      'already_handled'::text, v_exec.id, v_exec.user_id, v_exec.alarm_id, v_exec.alarm_name,
      v_exec.symbol, v_exec.base_asset, v_exec.quote_asset, v_exec.trading_mode, v_exec.amount_usdt,
      v_exec.run_number, v_exec.max_runs_snapshot, v_exec.status, v_exec.telegram_chat_id, v_exec.telegram_message_id;
    return;
  end if;

  if v_exec.expires_at is not null and v_exec.expires_at <= now() then
    update public.investment_executions
       set status = 'expired',
           decision_source = 'system_expiry',
           decided_at = now()
     where id = v_exec.id;

    return query select
      'expired'::text, v_exec.id, v_exec.user_id, v_exec.alarm_id, v_exec.alarm_name,
      v_exec.symbol, v_exec.base_asset, v_exec.quote_asset, v_exec.trading_mode, v_exec.amount_usdt,
      v_exec.run_number, v_exec.max_runs_snapshot, 'expired'::text, v_exec.telegram_chat_id, v_exec.telegram_message_id;
    return;
  end if;

  if p_action = 'skip' then
    update public.investment_executions
       set status = 'skipped',
           decision_source = p_decision_source,
           decided_at = now()
     where id = v_exec.id;

    return query select
      'skipped'::text, v_exec.id, v_exec.user_id, v_exec.alarm_id, v_exec.alarm_name,
      v_exec.symbol, v_exec.base_asset, v_exec.quote_asset, v_exec.trading_mode, v_exec.amount_usdt,
      v_exec.run_number, v_exec.max_runs_snapshot, 'skipped'::text, v_exec.telegram_chat_id, v_exec.telegram_message_id;
    return;
  end if;

  -- p_action = 'approve'
  update public.investment_executions
     set status = 'executing',
         decision_source = p_decision_source,
         decided_at = now()
   where id = v_exec.id;

  return query select
    'claimed_for_execution'::text, v_exec.id, v_exec.user_id, v_exec.alarm_id, v_exec.alarm_name,
    v_exec.symbol, v_exec.base_asset, v_exec.quote_asset, v_exec.trading_mode, v_exec.amount_usdt,
    v_exec.run_number, v_exec.max_runs_snapshot, 'executing'::text, v_exec.telegram_chat_id, v_exec.telegram_message_id;
end;
$$;

-- 11. Finalize an executing investment (updates Demo Wallet holdings/balance & alarm repeat counts atomically)
create or replace function public.server_finalize_execution(
  p_server_secret text,
  p_execution_id bigint,
  p_succeeded boolean,
  p_executed_price numeric default null,
  p_executed_quantity numeric default null,
  p_actual_quote_spent numeric default null,
  p_exchange_order_id text default null,
  p_error_message text default null
)
returns table (
  final_status text,
  final_error text,
  new_completed_runs integer,
  alarm_completed boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exec public.investment_executions%rowtype;
  v_profile public.profiles%rowtype;
  v_spent numeric(20, 8);
  v_new_runs integer := 0;
  v_alarm_done boolean := false;
  v_max_runs integer;
begin
  perform private.verify_server_secret(p_server_secret);

  select *
    into v_exec
    from public.investment_executions ie
   where ie.id = p_execution_id
   for update;

  if not found then
    raise exception 'Execution not found' using errcode = 'P0002';
  end if;

  if v_exec.status <> 'executing' then
    return query select v_exec.status, v_exec.error_message, 0, false;
    return;
  end if;

  if not p_succeeded then
    update public.investment_executions
       set status = 'failed',
           error_message = coalesce(p_error_message, 'Order execution failed'),
           executed_at = now()
     where id = v_exec.id;

    return query select 'failed'::text, coalesce(p_error_message, 'Order execution failed'), 0, false;
    return;
  end if;

  v_spent := coalesce(p_actual_quote_spent, v_exec.amount_usdt);

  if v_exec.trading_mode = 'demo' then
    select *
      into v_profile
      from public.profiles p
     where p.id = v_exec.user_id
     for update;

    if v_profile.demo_balance_usdt < v_spent then
      update public.investment_executions
         set status = 'failed',
             error_message = format('Insufficient Demo Wallet USDT balance ($%s available, $%s required)', round(v_profile.demo_balance_usdt, 2), round(v_spent, 2)),
             executed_at = now()
       where id = v_exec.id;

      return query select
        'failed'::text,
        format('Insufficient Demo Wallet USDT balance ($%s available, $%s required)', round(v_profile.demo_balance_usdt, 2), round(v_spent, 2)),
        0,
        false;
      return;
    end if;

    update public.profiles
       set demo_balance_usdt = demo_balance_usdt - v_spent,
           updated_at = now()
     where id = v_exec.user_id;

    insert into public.demo_holdings (
      user_id,
      symbol,
      base_asset,
      quote_asset,
      quantity,
      total_invested_usdt,
      avg_buy_price,
      updated_at
    )
    values (
      v_exec.user_id,
      v_exec.symbol,
      v_exec.base_asset,
      v_exec.quote_asset,
      p_executed_quantity,
      v_spent,
      p_executed_price,
      now()
    )
    on conflict (user_id, symbol) do update set
      quantity = public.demo_holdings.quantity + excluded.quantity,
      total_invested_usdt = public.demo_holdings.total_invested_usdt + excluded.total_invested_usdt,
      avg_buy_price = (public.demo_holdings.total_invested_usdt + excluded.total_invested_usdt)
                      / nullif(public.demo_holdings.quantity + excluded.quantity, 0),
      updated_at = now();
  end if;

  update public.investment_executions
     set status = 'completed',
         executed_price = p_executed_price,
         executed_quantity = p_executed_quantity,
         amount_usdt = v_spent,
         exchange_order_id = p_exchange_order_id,
         error_message = null,
         executed_at = now()
   where id = v_exec.id;

  if v_exec.alarm_id is not null then
    update public.investment_alarms
       set completed_runs = completed_runs + 1,
           is_active = case
             when max_runs is not null and (completed_runs + 1) >= max_runs then false
             else is_active
           end,
           status = case
             when max_runs is not null and (completed_runs + 1) >= max_runs then 'completed'
             else status
           end,
           updated_at = now()
     where id = v_exec.alarm_id
    returning completed_runs, max_runs
      into v_new_runs, v_max_runs;

    v_alarm_done := (v_max_runs is not null and v_new_runs >= v_max_runs);
  end if;

  return query select 'completed'::text, null::text, coalesce(v_new_runs, 1), v_alarm_done;
end;
$$;

-- 12. Link a Telegram chat to a CoinCue user via one-time deep-link token (/start <token>)
create or replace function public.server_link_telegram_by_token(
  p_server_secret text,
  p_token text,
  p_chat_id text,
  p_username text default null
)
returns table (
  linked boolean,
  user_email text,
  message text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token_row public.telegram_link_tokens%rowtype;
  v_email text;
begin
  perform private.verify_server_secret(p_server_secret);

  select *
    into v_token_row
    from public.telegram_link_tokens t
   where t.token = trim(p_token)
     and t.used_at is null
     and t.expires_at > now()
   for update;

  if not found then
    return query select false, null::text, 'This link code is invalid or has expired. Generate a fresh link from your CoinCue dashboard.'::text;
    return;
  end if;

  update public.telegram_link_tokens
     set used_at = now()
   where id = v_token_row.id;

  -- Detach this Telegram chat from any older account first
  update public.profiles
     set telegram_chat_id = null,
         telegram_username = null,
         telegram_linked_at = null,
         updated_at = now()
   where telegram_chat_id = p_chat_id
     and id <> v_token_row.user_id;

  update public.profiles
     set telegram_chat_id = p_chat_id,
         telegram_username = p_username,
         telegram_linked_at = now(),
         updated_at = now()
   where id = v_token_row.user_id
  returning email into v_email;

  return query select true, v_email, 'Telegram connected! You will now receive 1-tap Approve/Skip alerts before each crypto investment.'::text;
end;
$$;
