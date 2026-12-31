-- Read-only summary RPC for live Telegram bot commands (/status, /alarms, /portfolio)
create or replace function public.server_get_telegram_summary(
  p_server_secret text,
  p_chat_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_alarms jsonb;
  v_holdings jsonb;
  v_pending_count integer;
begin
  perform private.verify_server_secret(p_server_secret);

  select *
    into v_profile
    from public.profiles p
   where p.telegram_chat_id = p_chat_id
   limit 1;

  if not found then
    return jsonb_build_object('linked', false);
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', a.id,
               'name', a.name,
               'symbol', a.symbol,
               'base_asset', a.base_asset,
               'amount_usdt', a.amount_usdt,
               'trading_mode', a.trading_mode,
               'require_approval', a.require_approval,
               'interval_type', a.interval_type,
               'interval_value', a.interval_value,
               'alarm_time', a.alarm_time,
               'completed_runs', a.completed_runs,
               'max_runs', a.max_runs,
               'is_active', a.is_active,
               'status', a.status,
               'next_run_at', a.next_run_at
             )
             order by a.created_at desc
           ),
           '[]'::jsonb
         )
    into v_alarms
    from public.investment_alarms a
   where a.user_id = v_profile.id;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'symbol', h.symbol,
               'base_asset', h.base_asset,
               'quantity', h.quantity,
               'total_invested_usdt', h.total_invested_usdt,
               'avg_buy_price', h.avg_buy_price
             )
             order by h.total_invested_usdt desc
           ),
           '[]'::jsonb
         )
    into v_holdings
    from public.demo_holdings h
   where h.user_id = v_profile.id;

  select count(*)::integer
    into v_pending_count
    from public.investment_executions e
   where e.user_id = v_profile.id
     and e.status = 'awaiting_approval'
     and (e.expires_at is null or e.expires_at > now());

  return jsonb_build_object(
    'linked', true,
    'email', v_profile.email,
    'demo_balance_usdt', v_profile.demo_balance_usdt,
    'binance_connected', v_profile.binance_connected,
    'pending_count', v_pending_count,
    'alarms', v_alarms,
    'holdings', v_holdings
  );
end;
$$;
