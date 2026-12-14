begin;

create table public.overtime_requests (
  id uuid primary key default gen_random_uuid(),
  signup_id uuid not null references public.shift_signups(id) on delete cascade,
  planned_start_at timestamptz not null,
  planned_end_at timestamptz not null,
  actual_start_at timestamptz not null,
  actual_end_at timestamptz not null,
  extra_minutes integer not null check (extra_minutes > 0),
  note text not null default '' check (char_length(note) <= 300),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null
);

create index overtime_requests_signup_idx on public.overtime_requests (signup_id);
create unique index overtime_requests_one_active_per_signup on public.overtime_requests (signup_id)
  where status in ('pending', 'approved');

alter table public.overtime_requests enable row level security;
revoke all on public.overtime_requests from public, anon, authenticated;
grant select on public.overtime_requests to authenticated;

create policy "eigen overuren en manageroverzicht" on public.overtime_requests
  for select to authenticated using (
    (select public.is_manager()) or exists (
      select 1 from public.shift_signups su
      where su.id = signup_id and su.user_id = (select auth.uid())
    )
  );

create function public.submit_overtime_request(
  p_signup uuid, p_actual_start timestamptz, p_actual_end timestamptz, p_note text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_start_local timestamp;
  v_start timestamptz;
  v_end timestamptz;
  v_extra integer;
begin
  select s.date + s.start_time,
    (s.date + s.end_time + case when s.end_time <= s.start_time
      then interval '1 day' else interval '0 day' end) at time zone 'Europe/Amsterdam'
  into v_start_local, v_end
  from public.shift_signups su
  join public.shifts s on s.id = su.shift_id
  where su.id = p_signup and su.user_id = (select auth.uid()) and su.available and s.published
  for update of su for share of s;

  if not found or v_end >= now() then
    raise exception 'Je kunt alleen overuren doorgeven voor je eigen afgeronde shift.';
  end if;

  v_start := v_start_local at time zone 'Europe/Amsterdam';
  -- Match the app when the scheduled start occurs twice on the winter time change.
  if (v_start - interval '1 hour') at time zone 'Europe/Amsterdam' = v_start_local then
    v_start := v_start - interval '1 hour';
  end if;

  if p_actual_start is null or p_actual_end is null or not isfinite(p_actual_start)
    or not isfinite(p_actual_end) or p_actual_start >= p_actual_end then
    raise exception 'Het einde moet na de start vallen.';
  end if;
  if p_actual_end > now() then
    raise exception 'Het einde mag niet in de toekomst liggen.';
  end if;
  if date_trunc('minute', p_actual_start) <> p_actual_start
    or date_trunc('minute', p_actual_end) <> p_actual_end then
    raise exception 'Vul de tijden in op hele minuten.';
  end if;
  if p_actual_start >= v_end or p_actual_end <= v_start then
    raise exception 'De ingevulde tijden moeten overlappen met je geplande shift.';
  end if;
  v_extra := (extract(epoch from p_actual_end - p_actual_start) / 60)::integer
    - round(extract(epoch from v_end - v_start) / 60)::integer;
  if v_extra <= 0 then
    raise exception 'Vul tijden in waarmee je langer hebt gewerkt dan gepland.';
  end if;
  if char_length(trim(coalesce(p_note, ''))) > 300 then
    raise exception 'Gebruik maximaal 300 tekens voor je toelichting.';
  end if;

  insert into public.overtime_requests (
    signup_id, planned_start_at, planned_end_at, actual_start_at, actual_end_at, extra_minutes, note
  ) values (p_signup, v_start, v_end, p_actual_start, p_actual_end, v_extra, trim(coalesce(p_note, '')))
  on conflict (signup_id) where status in ('pending', 'approved') do nothing;
  if not found then
    raise exception 'Er is al een openstaande of goedgekeurde aanvraag voor deze shift.';
  end if;
end;
$$;

create function public.review_overtime_request(p_request uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_user_id uuid;
  v_status text;
  v_available boolean;
begin
  if not public.is_manager() or p_approve is null then
    raise exception 'Alleen managers kunnen overuren beoordelen.';
  end if;

  select su.user_id, req.status, su.available
  into v_user_id, v_status, v_available
  from public.overtime_requests req
  join public.shift_signups su on su.id = req.signup_id
  where req.id = p_request
  for update of req for share of su;

  if not found or v_status <> 'pending' then
    raise exception 'Deze aanvraag is al beoordeeld of bestaat niet meer.';
  end if;
  if v_user_id = (select auth.uid()) then
    raise exception 'Een andere manager moet je aanvraag beoordelen.';
  end if;
  if p_approve and not v_available then
    raise exception 'De medewerker staat niet meer op deze shift.';
  end if;

  update public.overtime_requests
  set status = case when p_approve then 'approved' else 'rejected' end,
    reviewed_at = now(), reviewed_by = (select auth.uid())
  where id = p_request;
end;
$$;

revoke execute on function public.submit_overtime_request(uuid, timestamptz, timestamptz, text),
  public.review_overtime_request(uuid, boolean) from public, anon;
grant execute on function public.submit_overtime_request(uuid, timestamptz, timestamptz, text),
  public.review_overtime_request(uuid, boolean) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.overtime_requests;
  end if;
end;
$$;

commit;
