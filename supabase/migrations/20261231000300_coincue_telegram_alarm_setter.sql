-- Enable Supabase Realtime on CoinCue tables so Telegram changes appear automatically on the Web Dashboard
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'investment_alarms'
  ) then
    alter publication supabase_realtime add table public.investment_alarms;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'investment_executions'
  ) then
    alter publication supabase_realtime add table public.investment_executions;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profiles'
  ) then
    alter publication supabase_realtime add table public.profiles;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'demo_holdings'
  ) then
    alter publication supabase_realtime add table public.demo_holdings;
  end if;
end;
$$;

create or replace function public.server_get_profile_by_telegram(
  p_server_secret text,
  p_chat_id text
)
returns table (
  user_id uuid,
  email text,
  timezone text,
  binance_connected boolean,
  default_trading_mode text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.verify_server_secret(p_server_secret);

  return query
  select p.id, p.email, p.timezone, p.binance_connected, p.default_trading_mode
    from public.profiles p
   where p.telegram_chat_id = p_chat_id
   limit 1;
end;
$$;

create or replace function public.server_set_alarm_from_telegram(
  p_server_secret text,
  p_chat_id text,
  p_mode text,
  p_name text,
  p_symbol text,
  p_base_asset text,
  p_amount_usdt numeric,
  p_require_approval boolean,
  p_interval_type text,
  p_interval_value integer,
  p_alarm_time text,
  p_day_of_week smallint,
  p_max_runs integer,
  p_next_run_at timestamptz,
  p_target_alarm_id bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_alarm public.investment_alarms%rowtype;
  v_action_taken text := 'created';
  v_other_alarms jsonb := '[]'::jsonb;
begin
  perform private.verify_server_secret(p_server_secret);

  select *
    into v_profile
    from public.profiles p
   where p.telegram_chat_id = p_chat_id
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_linked');
  end if;

  if p_mode = 'update_time' then
    if p_target_alarm_id is not null then
      select *
        into v_alarm
        from public.investment_alarms a
       where a.id = p_target_alarm_id
         and a.user_id = v_profile.id
       for update;
    elsif p_base_asset is not null and length(trim(p_base_asset)) > 0 then
      select *
        into v_alarm
        from public.investment_alarms a
       where a.user_id = v_profile.id
         and upper(a.base_asset) = upper(trim(p_base_asset))
         and a.status <> 'completed'
       order by a.is_active desc, a.updated_at desc
       limit 1
       for update;
    else
      select *
        into v_alarm
        from public.investment_alarms a
       where a.user_id = v_profile.id
         and a.status <> 'completed'
       order by a.is_active desc, a.updated_at desc
       limit 1
       for update;
    end if;

    if found then
      update public.investment_alarms
         set interval_type = p_interval_type,
             interval_value = p_interval_value,
             alarm_time = p_alarm_time,
             day_of_week = p_day_of_week,
             amount_usdt = coalesce(p_amount_usdt, amount_usdt),
             is_active = true,
             status = 'active',
             next_run_at = p_next_run_at,
             updated_at = now()
       where id = v_alarm.id
      returning * into v_alarm;

      v_action_taken := 'updated';

      select coalesce(
               jsonb_agg(
                 jsonb_build_object('id', o.id, 'base_asset', o.base_asset, 'name', o.name)
                 order by o.updated_at desc
               ),
               '[]'::jsonb
             )
        into v_other_alarms
        from public.investment_alarms o
       where o.user_id = v_profile.id
         and o.id <> v_alarm.id
         and o.status <> 'completed';

      return jsonb_build_object(
        'ok', true,
        'action', v_action_taken,
        'alarm', row_to_json(v_alarm),
        'other_alarms', v_other_alarms
      );
    end if;
  end if;

  insert into public.investment_alarms (
    user_id, name, symbol, base_asset, quote_asset, amount_usdt,
    trading_mode, require_approval, approval_expiry_minutes,
    interval_type, interval_value, alarm_time, day_of_week, timezone,
    max_runs, is_active, status, next_run_at
  )
  values (
    v_profile.id,
    coalesce(nullif(trim(p_name), ''), coalesce(p_base_asset, 'BTC') || ' Telegram Cue'),
    coalesce(p_symbol, 'BTCUSDT'),
    coalesce(p_base_asset, 'BTC'),
    'USDT',
    coalesce(p_amount_usdt, 25),
    case
      when v_profile.default_trading_mode = 'live' and v_profile.binance_connected then 'live'
      else 'demo'
    end,
    coalesce(p_require_approval, true),
    15,
    p_interval_type,
    p_interval_value,
    p_alarm_time,
    p_day_of_week,
    v_profile.timezone,
    p_max_runs,
    true,
    'active',
    p_next_run_at
  )
  returning * into v_alarm;

  return jsonb_build_object(
    'ok', true,
    'action', 'created',
    'alarm', row_to_json(v_alarm),
    'other_alarms', '[]'::jsonb
  );
end;
$$;

create or replace function public.server_telegram_alarm_control(
  p_server_secret text,
  p_chat_id text,
  p_alarm_id bigint,
  p_control text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_alarm public.investment_alarms%rowtype;
  v_exec_id bigint;
  v_token uuid;
  v_expires timestamptz;
  v_run_num integer;
begin
  perform private.verify_server_secret(p_server_secret);

  select *
    into v_profile
    from public.profiles p
   where p.telegram_chat_id = p_chat_id
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'Telegram chat is not linked.');
  end if;

  select *
    into v_alarm
    from public.investment_alarms a
   where a.id = p_alarm_id
     and a.user_id = v_profile.id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'Alarm not found.');
  end if;

  if p_control = 'toggle' then
    if v_alarm.status = 'completed' then
      return jsonb_build_object('ok', false, 'error', 'This alarm has already completed all scheduled runs.');
    end if;

    update public.investment_alarms
       set is_active = not v_alarm.is_active,
           status = case when not v_alarm.is_active then 'active' else 'paused' end,
           updated_at = now()
     where id = v_alarm.id
    returning * into v_alarm;

    return jsonb_build_object(
      'ok', true,
      'control', 'toggle',
      'is_active', v_alarm.is_active,
      'base_asset', v_alarm.base_asset,
      'name', v_alarm.name
    );
  end if;

  if v_alarm.max_runs is not null and v_alarm.completed_runs >= v_alarm.max_runs then
    return jsonb_build_object('ok', false, 'error', 'Alarm already completed all runs.');
  end if;

  update public.investment_executions
     set status = 'expired',
         decision_source = 'system_expiry',
         decided_at = now()
   where alarm_id = v_alarm.id
     and status = 'awaiting_approval';

  v_run_num := v_alarm.completed_runs + 1;
  v_expires := case
    when v_alarm.require_approval then now() + make_interval(mins => v_alarm.approval_expiry_minutes)
    else null
  end;

  insert into public.investment_executions (
    alarm_id, user_id, alarm_name, symbol, base_asset, quote_asset,
    trading_mode, amount_usdt, run_number, max_runs_snapshot, status,
    telegram_chat_id, decision_source, expires_at
  )
  values (
    v_alarm.id, v_alarm.user_id, v_alarm.name, v_alarm.symbol, v_alarm.base_asset, v_alarm.quote_asset,
    v_alarm.trading_mode, v_alarm.amount_usdt, v_run_num, v_alarm.max_runs,
    case when v_alarm.require_approval then 'awaiting_approval' else 'executing' end,
    p_chat_id,
    case when v_alarm.require_approval then null else 'auto' end,
    v_expires
  )
  returning id, public_token
    into v_exec_id, v_token;

  update public.investment_alarms
     set triggered_runs = v_alarm.triggered_runs + 1,
         last_triggered_at = now(),
         updated_at = now()
   where id = v_alarm.id;

  return jsonb_build_object(
    'ok', true,
    'control', 'ring',
    'claimed', jsonb_build_object(
      'execution_id', v_exec_id,
      'public_token', v_token,
      'alarm_id', v_alarm.id,
      'user_id', v_alarm.user_id,
      'alarm_name', v_alarm.name,
      'symbol', v_alarm.symbol,
      'base_asset', v_alarm.base_asset,
      'quote_asset', v_alarm.quote_asset,
      'trading_mode', v_alarm.trading_mode,
      'amount_usdt', v_alarm.amount_usdt,
      'require_approval', v_alarm.require_approval,
      'approval_expiry_minutes', v_alarm.approval_expiry_minutes,
      'run_number', v_run_num,
      'max_runs', v_alarm.max_runs,
      'expires_at', v_expires,
      'telegram_chat_id', p_chat_id
    )
  );
end;
$$;
