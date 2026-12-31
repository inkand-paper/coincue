-- Enable pg_net (in extensions schema per Security Advisor) and pg_cron for exact 1-minute alarm precision
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

create or replace function private.dispatch_due_alarms_if_needed()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_has_work boolean := false;
  v_cron_secret text;
  v_req_id bigint;
begin
  select exists (
    select 1
      from public.investment_alarms a
     where a.is_active = true
       and a.status = 'active'
       and a.next_run_at <= now()
       and (a.max_runs is null or a.completed_runs < a.max_runs)
  ) or exists (
    select 1
      from public.investment_executions e
     where e.status = 'awaiting_approval'
       and e.expires_at is not null
       and e.expires_at <= now()
  )
  into v_has_work;

  if not v_has_work then
    return null;
  end if;

  select ds.decrypted_secret
    into v_cron_secret
    from vault.decrypted_secrets ds
   where ds.name = 'coincue_cron_secret'
   order by ds.created_at desc
   limit 1;

  if v_cron_secret is null then
    return null;
  end if;

  select net.http_post(
    url := 'https://coincue.vercel.app/api/cron/check-alarms',
    body := jsonb_build_object('triggered_by', 'supabase_pg_cron', 'dispatched_at', now()),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_cron_secret
    ),
    timeout_milliseconds := 10000
  )
  into v_req_id;

  return v_req_id;
end;
$$;

revoke execute on function private.dispatch_due_alarms_if_needed() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'coincue-minute-alarm-dispatcher') then
    perform cron.unschedule('coincue-minute-alarm-dispatcher');
  end if;
end;
$$;

select cron.schedule(
  'coincue-minute-alarm-dispatcher',
  '* * * * *',
  'select private.dispatch_due_alarms_if_needed();'
);
