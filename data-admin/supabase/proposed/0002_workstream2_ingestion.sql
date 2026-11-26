-- ============================================================================
-- PROPOSED · NOT APPLIED · NOT YET RUN AGAINST ANY DATABASE
-- Minerva Workstream 2: ingestion, Google sync, review, corrections, RLS.
--
-- Workstream 1 owns `members` and `events`. This file assumes they exist with
-- uuid primary keys and only ADDS what ingestion needs. Rename columns here to
-- match Workstream 1 before applying. Review with the team first.
-- ============================================================================

-- ---------- who is signed in ----------
create table if not exists public.profiles (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  member_id  uuid unique references public.members (id),
  role       text not null default 'member' check (role in ('member', 'officer', 'admin')),
  created_at timestamptz not null default now()
);

create or replace function public.is_officer() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where user_id = auth.uid() and role in ('officer', 'admin'));
$$;

create or replace function public.my_member_id() returns uuid
  language sql stable security definer set search_path = public as $$
  select member_id from profiles where user_id = auth.uid();
$$;

-- ---------- identifiers an officer confirmed during review ----------
create table if not exists public.member_aliases (
  id          uuid primary key default gen_random_uuid(),
  member_id   uuid not null references public.members (id) on delete cascade,
  kind        text not null check (kind in ('email', 'phone')),
  value       text not null,                    -- normalized: lowercase email / +1XXXXXXXXXX
  added_by    uuid references auth.users (id),
  review_id   uuid,
  created_at  timestamptz not null default now(),
  unique (kind, value)                           -- one identifier can only ever point at one member
);

-- ---------- sources and runs ----------
create table if not exists public.import_sources (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('upload', 'google_sheet', 'google_form')),
  label           text not null,
  spreadsheet_id  text,
  worksheet       text,
  event_mode      text not null default 'fixed' check (event_mode in ('fixed', 'column')),
  event_id        uuid references public.events (id),
  mapping         jsonb,                         -- { sig, map } remembered column mapping
  cursor          jsonb,                         -- fingerprints/idents seen at last successful sync
  status          text not null default 'never' check (status in ('never', 'syncing', 'ok', 'attention', 'error')),
  last_attempt_at timestamptz,
  last_success_at timestamptz,                   -- only moves when a whole run finishes
  last_error      text,
  created_by      uuid references auth.users (id),
  created_at      timestamptz not null default now(),
  unique (spreadsheet_id, worksheet)
);

create table if not exists public.import_runs (
  id              uuid primary key default gen_random_uuid(),
  source_id       uuid references public.import_sources (id),
  source_key      text not null,
  source_label    text not null,
  trigger         text not null check (trigger in ('upload', 'sync', 'retry')),
  parent_run_id   uuid references public.import_runs (id),
  file_name       text,
  file_type       text,
  sheet_name      text,
  event_id        uuid references public.events (id),
  started_by      uuid references auth.users (id),
  started_at      timestamptz not null default now(),
  finished_at     timestamptz,
  status          text not null check (status in ('running', 'succeeded', 'completed_with_issues', 'partial', 'failed')),
  processed       int not null default 0,
  created         int not null default 0,
  duplicates      int not null default 0,
  unmatched       int not null default 0,
  review          int not null default 0,
  failed          int not null default 0,
  attendance      int not null default 0,
  points          int not null default 0,
  source_changes  jsonb,
  note            text
);

-- every row a run could not import, with what was submitted, for investigation and retry
create table if not exists public.import_errors (
  id           uuid primary key default gen_random_uuid(),
  run_id       uuid not null references public.import_runs (id) on delete cascade,
  row_number   int not null,
  message      text not null,
  original     jsonb not null,
  event_id     uuid references public.events (id),
  resolved_by  uuid references public.import_runs (id),
  resolved_at  timestamptz,
  outcome      text,
  unique (run_id, row_number)
);

-- a source record is written at most once, whichever file or sync it arrives in
create table if not exists public.source_fingerprints (
  fingerprint  text primary key,
  run_id       uuid not null references public.import_runs (id),
  created_at   timestamptz not null default now()
);

-- ---------- verified attendance and the points ledger ----------
-- (if Workstream 1 already has these tables, add only the unique constraints and columns)
create table if not exists public.attendance (
  id             uuid primary key default gen_random_uuid(),
  member_id      uuid not null references public.members (id),
  event_id       uuid not null references public.events (id),
  checked_in_at  timestamp,                      -- wall-clock America/Chicago
  method         text not null,                  -- email / phone / exact name / officer review / correction request
  source         text not null check (source in ('upload', 'sync', 'retry', 'review', 'correction')),
  import_run_id  uuid references public.import_runs (id),
  fingerprint    text,
  created_at     timestamptz not null default now(),
  unique (member_id, event_id)                    -- one credit per member per event
);

create table if not exists public.points_ledger (
  id             uuid primary key default gen_random_uuid(),
  member_id      uuid not null references public.members (id),
  event_id       uuid not null references public.events (id),
  reason         text not null default 'Event attendance',
  points         int  not null check (points >= 0),
  attendance_id  uuid references public.attendance (id),
  created_at     timestamptz not null default now(),
  unique (member_id, event_id, reason)            -- one award per reason per event
);

-- ---------- officer review ----------
create table if not exists public.review_items (
  id                 uuid primary key default gen_random_uuid(),
  run_id             uuid references public.import_runs (id),
  fingerprint        text not null unique,
  event_id           uuid references public.events (id),
  kind               text not null check (kind in ('review', 'unmatched')),
  status             text not null default 'pending' check (status in ('pending', 'resolved', 'dismissed')),
  reason             text not null,
  detail             text,
  original           jsonb not null,
  standardized       jsonb not null,
  candidates         jsonb not null default '[]',
  checked_in_at      timestamp,
  resolved_member_id uuid references public.members (id),
  resolved_by        uuid references auth.users (id),
  resolved_at        timestamptz,
  created_at         timestamptz not null default now()
);

create table if not exists public.review_notes (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid not null references public.review_items (id) on delete cascade,
  author     uuid references auth.users (id),
  body       text not null,
  created_at timestamptz not null default now()
);

-- ---------- member correction requests (never credit by themselves) ----------
create table if not exists public.correction_requests (
  id           uuid primary key default gen_random_uuid(),
  member_id    uuid not null references public.members (id),
  event_id     uuid references public.events (id),
  event_name   text not null,
  approx_date  date not null,
  explanation  text not null check (char_length(explanation) between 15 and 1000),
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by   uuid references auth.users (id),
  decided_at   timestamptz,
  note         text,
  outcome      text,
  created_at   timestamptz not null default now()
);
create unique index if not exists one_pending_request_per_event
  on public.correction_requests (member_id, event_id) where status = 'pending';

create table if not exists public.audit_log (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  actor      uuid references auth.users (id),
  action     text not null,
  target     text,
  detail     text
);

-- ---------- the one write path for credit ----------
-- Called only by server routes using the service role. ON CONFLICT makes
-- repeated or concurrent calls harmless.
create or replace function public.credit_attendance(
  p_member uuid, p_event uuid, p_checked_in timestamp, p_method text, p_source text,
  p_run uuid default null, p_fingerprint text default null
) returns table (created boolean, points int)
  language plpgsql security definer set search_path = public as $$
declare v_att uuid; v_pts int := 0;
begin
  insert into attendance (member_id, event_id, checked_in_at, method, source, import_run_id, fingerprint)
  values (p_member, p_event, p_checked_in, p_method, p_source, p_run, p_fingerprint)
  on conflict (member_id, event_id) do nothing
  returning id into v_att;
  if v_att is null then return query select false, 0; return; end if;
  insert into points_ledger (member_id, event_id, points, attendance_id)
  select p_member, p_event, coalesce(e.points, 1), v_att from events e where e.id = p_event
  on conflict (member_id, event_id, reason) do nothing
  returning points_ledger.points into v_pts;
  return query select true, coalesce(v_pts, 0);
end $$;
revoke all on function public.credit_attendance from public, anon, authenticated;

-- one sync per source at a time: the sync route takes this lock inside its transaction
--   select pg_try_advisory_xact_lock(hashtext('import_source:' || source_id::text));

-- ---------- row level security ----------
alter table public.profiles            enable row level security;
alter table public.member_aliases      enable row level security;
alter table public.import_sources      enable row level security;
alter table public.import_runs         enable row level security;
alter table public.import_errors       enable row level security;
alter table public.source_fingerprints enable row level security;
alter table public.attendance          enable row level security;
alter table public.points_ledger       enable row level security;
alter table public.review_items        enable row level security;
alter table public.review_notes        enable row level security;
alter table public.correction_requests enable row level security;
alter table public.audit_log           enable row level security;
alter table public.members             enable row level security;

-- profiles: you can read your own; officers read all; nobody edits roles from the client
create policy profiles_self    on public.profiles for select to authenticated using (user_id = auth.uid());
create policy profiles_officer on public.profiles for select to authenticated using (public.is_officer());

-- members: a member reads only their own row; officers manage the directory
create policy members_self          on public.members for select to authenticated using (id = public.my_member_id());
create policy members_officer_read  on public.members for select to authenticated using (public.is_officer());
create policy members_officer_write on public.members for insert to authenticated with check (public.is_officer());
create policy members_officer_edit  on public.members for update to authenticated using (public.is_officer()) with check (public.is_officer());

-- attendance and points: read-only to the member they belong to and to officers.
-- No insert/update/delete policies: only credit_attendance (service role) writes them.
create policy attendance_self    on public.attendance    for select to authenticated using (member_id = public.my_member_id());
create policy attendance_officer on public.attendance    for select to authenticated using (public.is_officer());
create policy points_self        on public.points_ledger for select to authenticated using (member_id = public.my_member_id());
create policy points_officer     on public.points_ledger for select to authenticated using (public.is_officer());

-- correction requests: members create and read their own pending requests only
create policy corrections_self_read on public.correction_requests for select to authenticated
  using (member_id = public.my_member_id());
create policy corrections_self_create on public.correction_requests for insert to authenticated
  with check (member_id = public.my_member_id() and status = 'pending' and decided_by is null and decided_at is null and outcome is null);
create policy corrections_officer_read on public.correction_requests for select to authenticated using (public.is_officer());
-- decisions go through a server route (it must call credit_attendance), so no client update policy

-- officer-only reading for the pipeline's own tables; writes happen server-side
create policy aliases_officer     on public.member_aliases      for select to authenticated using (public.is_officer());
create policy sources_officer     on public.import_sources      for select to authenticated using (public.is_officer());
create policy runs_officer        on public.import_runs         for select to authenticated using (public.is_officer());
create policy errors_officer      on public.import_errors       for select to authenticated using (public.is_officer());
create policy review_officer      on public.review_items        for select to authenticated using (public.is_officer());
create policy review_notes_off    on public.review_notes        for select to authenticated using (public.is_officer());
create policy audit_officer       on public.audit_log           for select to authenticated using (public.is_officer());
-- source_fingerprints: no policies at all → invisible to every client role
