-- Tighten EXECUTE grants: user-scoped server RPCs cannot even be called by `anon`
revoke execute on function public.server_upsert_binance_credentials(text, uuid, text, text, text) from public, anon;
grant execute on function public.server_upsert_binance_credentials(text, uuid, text, text, text) to authenticated;

revoke execute on function public.server_disconnect_binance_credentials(text, uuid) from public, anon;
grant execute on function public.server_disconnect_binance_credentials(text, uuid) to authenticated;

revoke execute on function public.server_reset_demo_wallet(text, uuid, numeric) from public, anon;
grant execute on function public.server_reset_demo_wallet(text, uuid, numeric) to authenticated;

revoke execute on function public.server_trigger_alarm_now(text, uuid, bigint) from public, anon;
grant execute on function public.server_trigger_alarm_now(text, uuid, bigint) to authenticated;
