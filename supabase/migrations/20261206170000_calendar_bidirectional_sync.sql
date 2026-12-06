alter table public.appointments
  add column if not exists calendar_resource text not null default 'ranulfo-1';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'appointments_calendar_resource_check'
      and conrelid = 'public.appointments'::regclass
  ) then
    alter table public.appointments
      add constraint appointments_calendar_resource_check
      check (calendar_resource in ('ranulfo-1', 'ranulfo-2', 'extra'));
  end if;
end $$;

create unique index if not exists appointments_google_event_unique
  on public.appointments (workshop_id, google_calendar_id, google_event_id)
  where google_event_id is not null;
