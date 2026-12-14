-- Run in the Supabase SQL Editor as postgres with two employees and a manager.
begin;

do $$
declare
  employee_a uuid;
  employee_b uuid;
  manager uuid;
  event_id uuid := gen_random_uuid();
  night_shift uuid := gen_random_uuid();
  winter_shift uuid := gen_random_uuid();
  future_shift uuid := gen_random_uuid();
  signup_a uuid := gen_random_uuid();
  signup_b uuid := gen_random_uuid();
  signup_manager uuid := gen_random_uuid();
  signup_future uuid := gen_random_uuid();
  signup_winter uuid := gen_random_uuid();
  request_id uuid;
  actual_start timestamptz := '2025-12-31 16:00+00';
  actual_end timestamptz := '2026-01-01 02:30+00';
begin
  select id into employee_a from public.profiles where role = 'employee' order by id limit 1;
  select id into employee_b from public.profiles where role = 'employee' and id <> employee_a order by id limit 1;
  select id into manager from public.profiles where role = 'manager' order by id limit 1;
  if employee_b is null or manager is null then
    raise exception 'Tests require two employee profiles and one manager profile';
  end if;

  perform set_config('request.jwt.claim.sub', manager::text, true);
  insert into public.events (id, title, start_date, end_date, manager_id)
  values (event_id, 'Overtime test', '2025-10-26', current_date + 2, manager);
  insert into public.shifts (id, event_id, title, date, start_time, end_time, required_people, published)
  values (night_shift, event_id, 'Night shift', '2025-12-31', '17:00', '02:00', 4, true),
    (winter_shift, event_id, 'Winter time shift', '2025-10-26', '02:30', '04:00', 4, true),
    (future_shift, event_id, 'Future shift', current_date + 2, '09:00', '17:00', 4, true);
  insert into public.shift_signups (id, shift_id, user_id)
  values (signup_a, night_shift, employee_a), (signup_b, night_shift, employee_b),
    (signup_manager, night_shift, manager), (signup_future, future_shift, employee_a),
    (signup_winter, winter_shift, employee_a);

  set local role anon;
  if has_table_privilege('public.overtime_requests', 'SELECT')
    or has_function_privilege('public.review_overtime_request(uuid,boolean)', 'EXECUTE')
    or has_function_privilege('public.submit_overtime_request(uuid,timestamptz,timestamptz,text)', 'EXECUTE') then
    raise exception 'Anonymous role has access to overtime';
  end if;
  reset role;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', employee_a::text, true);
  if has_table_privilege('public.overtime_requests', 'UPDATE') or has_table_privilege('public.overtime_requests', 'INSERT') then
    raise exception 'Employees can bypass the overtime procedures';
  end if;
  begin
    perform public.submit_overtime_request(signup_b, actual_start, actual_end, '');
    raise exception 'Employee submitted overtime for a coworker';
  exception when raise_exception then
    if sqlerrm <> 'Je kunt alleen overuren doorgeven voor je eigen afgeronde shift.' then raise; end if;
  end;
  begin
    perform public.submit_overtime_request(signup_future, actual_start, actual_end, '');
    raise exception 'Employee submitted overtime for a future shift';
  exception when raise_exception then
    if sqlerrm <> 'Je kunt alleen overuren doorgeven voor je eigen afgeronde shift.' then raise; end if;
  end;
  begin
    perform public.submit_overtime_request(signup_a, actual_start, actual_end - interval '90 minutes', '');
    raise exception 'An unextended shift was accepted as overtime';
  exception when raise_exception then
    if sqlerrm <> 'Vul tijden in waarmee je langer hebt gewerkt dan gepland.' then raise; end if;
  end;
  perform public.submit_overtime_request(signup_winter, '2025-10-26 00:30+00', '2025-10-26 03:30+00', '');
  if not exists (select 1 from public.overtime_requests
    where signup_id = signup_winter and extra_minutes = 30 and planned_start_at = '2025-10-26 00:30+00') then
    raise exception 'Winter time overtime used the wrong start instant';
  end if;
  perform public.submit_overtime_request(signup_a, actual_start, actual_end, 'Afbouw');
  select id into strict request_id from public.overtime_requests
    where signup_id = signup_a and status = 'pending' and extra_minutes = 90;
  begin
    perform public.submit_overtime_request(signup_a, actual_start, actual_end, '');
    raise exception 'Duplicate pending request accepted';
  exception when raise_exception then
    if sqlerrm <> 'Er is al een openstaande of goedgekeurde aanvraag voor deze shift.' then raise; end if;
  end;
  begin
    perform public.review_overtime_request(request_id, true);
    raise exception 'Employee approved their own overtime';
  exception when raise_exception then
    if sqlerrm <> 'Alleen managers kunnen overuren beoordelen.' then raise; end if;
  end;

  perform set_config('request.jwt.claim.sub', employee_b::text, true);
  if exists (select 1 from public.overtime_requests where id = request_id) then
    raise exception 'Coworker can read private overtime';
  end if;

  perform set_config('request.jwt.claim.sub', manager::text, true);
  perform public.submit_overtime_request(signup_manager, actual_start, actual_end, '');
  begin
    perform public.review_overtime_request((select id from public.overtime_requests where signup_id = signup_manager), true);
    raise exception 'Manager approved their own overtime';
  exception when raise_exception then
    if sqlerrm <> 'Een andere manager moet je aanvraag beoordelen.' then raise; end if;
  end;
  perform public.review_overtime_request(request_id, false);
  if not exists (select 1 from public.overtime_requests where id = request_id and status = 'rejected') then
    raise exception 'Rejection was not persisted';
  end if;

  perform set_config('request.jwt.claim.sub', employee_a::text, true);
  perform public.submit_overtime_request(signup_a, actual_start, actual_end - interval '15 minutes', 'Bijgewerkt');
  select id into strict request_id from public.overtime_requests
    where signup_id = signup_a and status = 'pending' and extra_minutes = 75;

  perform set_config('request.jwt.claim.sub', manager::text, true);
  perform public.review_overtime_request(request_id, true);
  begin
    perform public.review_overtime_request(request_id, false);
    raise exception 'A completed review was overwritten';
  exception when raise_exception then
    if sqlerrm <> 'Deze aanvraag is al beoordeeld of bestaat niet meer.' then raise; end if;
  end;

  perform set_config('request.jwt.claim.sub', employee_a::text, true);
  if not exists (select 1 from public.overtime_requests
    where id = request_id and status = 'approved' and reviewed_by = manager
      and extra_minutes = 75 and actual_start_at = actual_start
      and actual_end_at = actual_end - interval '15 minutes') then
    raise exception 'Employee cannot see the approved start and end times';
  end if;
end;
$$;

reset role;
select 'PASS overtime submission, rejection, resubmission, approval and access rules' as result;
rollback;
