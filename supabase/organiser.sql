-- Organiser controls: invite-only entry, deadlines, participant and team
-- management. There is no limit on participants; events.capacity is unused. Run after schema.sql (new project) or team-access.sql
-- (existing project). Safe to run more than once.
--
-- Afterwards, name the first organiser in the SQL editor:
--   select private.make_organiser('organiser@example.com');
begin;

alter table public.events add column if not exists invite_only boolean not null default true;
alter table public.events add column if not exists team_capacity integer not null default 5 check (team_capacity between 2 and 8);
alter table public.events add column if not exists starts_at timestamptz;
alter table public.events add column if not exists team_deadline timestamptz;
alter table public.events add column if not exists submission_deadline timestamptz;
-- The two partner institutions. Registration offers these, and random teams mix them.
alter table public.events add column if not exists institution_sg text not null default '' check (char_length(institution_sg) <= 120);
alter table public.events add column if not exists institution_eu text not null default '' check (char_length(institution_eu) <= 120);

-- Registration details. privacy_accepted_at records when the person agreed to the notice.
alter table public.profiles add column if not exists institution text not null default '' check (char_length(institution) <= 120);
alter table public.profiles add column if not exists privacy_accepted_at timestamptz;

-- First run only: people who already have a profile keep their access.
do $$ begin
  if to_regclass('public.event_members') is null then
    create table public.event_members (
      event_id uuid not null references public.events(id) on delete cascade,
      user_id uuid not null references auth.users(id) on delete cascade,
      role text not null default 'participant' check (role in ('organiser','participant')),
      status text not null default 'active' check (status in ('active','removed')),
      joined_at timestamptz not null default now(),
      primary key (event_id,user_id)
    );
    insert into public.event_members(event_id,user_id)
      select e.id, p.id from public.events e cross join public.profiles p where e.slug='global-impact-hackathon';
  end if;
end $$;

create table if not exists public.event_invites (
  event_id uuid not null references public.events(id) on delete cascade,
  email text not null check (email = lower(btrim(email))),
  role text not null default 'participant' check (role in ('organiser','participant')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (event_id,email)
);
create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  event_id uuid not null references public.events(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Supabase grants everything on new tables by default. Invites (emails) and the
-- audit log are only ever read through organiser_overview().
alter table public.event_members enable row level security;
alter table public.event_invites enable row level security;
alter table public.audit_log enable row level security;
revoke all on public.event_members, public.event_invites, public.audit_log from public, anon, authenticated;
revoke all on public.events from public, anon, authenticated;
grant select on public.event_members, public.events to authenticated;

-- ---------------------------------------------------------------- helpers
create or replace function private.current_event() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.events where slug='global-impact-hackathon';
$$;
create or replace function private.is_event_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.event_members where event_id=private.current_event() and user_id=auth.uid() and status='active');
$$;
create or replace function private.is_organiser() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.event_members where event_id=private.current_event() and user_id=auth.uid() and status='active' and role='organiser');
$$;
create or replace function private.require_organiser() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_organiser() then raise exception 'Organiser access required' using errcode='42501'; end if;
  return private.current_event();
end $$;
create or replace function private.audit(action text, details jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.audit_log(event_id,actor_id,action,details) values(private.current_event(),auth.uid(),$1,$2);
$$;

-- Take someone off their active team; the longest-standing member becomes captain.
create or replace function private.leave_team(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m record; heir uuid;
begin
  for m in select team_id, role from public.team_members where user_id=target and active loop
    perform 1 from public.teams where id=m.team_id for update;
    update public.team_members set active=false, role='member' where team_id=m.team_id and user_id=target;
    if m.role='captain' then
      select user_id into heir from public.team_members where team_id=m.team_id and active order by joined_at, user_id limit 1;
      if heir is not null then
        update public.team_members set role='captain' where team_id=m.team_id and user_id=heir;
        update public.teams set created_by=heir where id=m.team_id;
      end if;
    end if;
  end loop;
end $$;

-- Run by the project owner in the SQL editor; participants cannot call it.
create or replace function private.make_organiser(organiser_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.current_event(); addr text := lower(btrim(organiser_email)); uid uuid;
begin
  if addr is null or addr !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'Not an email address: %', organiser_email; end if;
  insert into public.event_invites(event_id,email,role) values(ev,addr,'organiser') on conflict (event_id,email) do update set role='organiser';
  select id into uid from auth.users where lower(email)=addr and email_confirmed_at is not null;
  if uid is null then return addr || ' will become an organiser when they first sign in'; end if;
  insert into public.event_members(event_id,user_id,role) values(ev,uid,'organiser') on conflict (event_id,user_id) do update set role='organiser', status='active';
  return addr || ' is now an organiser';
end $$;

-- ---------------------------------------------------------------- joining
-- Returns the caller's role, or why they cannot come in.
create or replace function private.join_event_impl() returns text
language plpgsql security definer set search_path = '' as $$
declare ev public.events; mem public.event_members; addr text; inv public.event_invites;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select * into ev from public.events where id=private.current_event();
  select * into mem from public.event_members where event_id=ev.id and user_id=auth.uid();
  if mem.status='active' then return mem.role; end if;
  if mem.status='removed' then return 'removed'; end if;
  select lower(email) into addr from auth.users where id=auth.uid() and email_confirmed_at is not null;
  select * into inv from public.event_invites where event_id=ev.id and email=addr;
  if inv.role is distinct from 'organiser' then
    if ev.status<>'open' then return 'closed'; end if;
    if ev.invite_only and inv.email is null then return 'not_invited'; end if;
  end if;
  insert into public.event_members(event_id,user_id,role) values(ev.id,auth.uid(),coalesce(inv.role,'participant')) on conflict do nothing;
  return coalesce(inv.role,'participant');
end $$;

-- ---------------------------------------------------------------- teams
create or replace function private.check_team_formation() returns public.events
language plpgsql security definer set search_path = '' as $$
declare ev public.events;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if not private.is_event_member() then raise exception 'Event membership required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0)); -- one team change at a time per person
  select * into ev from public.events where id=private.current_event();
  if ev.status<>'open' then raise exception 'Event is not open'; end if;
  if ev.team_deadline is not null and now()>ev.team_deadline then raise exception 'Team formation has closed. Ask an organiser for help.'; end if;
  if exists(select 1 from public.team_members where user_id=auth.uid() and active) then raise exception 'You already belong to an active team'; end if;
  return ev;
end $$;

create or replace function private.create_team_impl(team_name text, team_description text default '', team_capacity integer default 5)
returns uuid language plpgsql security definer set search_path = '' as $$
declare new_team uuid; ev public.events;
begin
  ev := private.check_team_formation();
  insert into public.teams(event_id,name,description,capacity,created_by)
    values(ev.id,trim(team_name),coalesce(team_description,''),least(greatest(coalesce($3,ev.team_capacity),2),ev.team_capacity),auth.uid()) returning id into new_team;
  insert into public.team_members(team_id,user_id,role) values(new_team,auth.uid(),'captain');
  insert into public.app_projects(team_id,name,updated_by) values(new_team,trim(team_name)||' prototype',auth.uid());
  return new_team;
end $$;

create or replace function private.accept_team_invite_impl(invite_uuid uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare inv public.team_invites; team_row public.teams; member_count integer;
begin
  perform private.check_team_formation();
  select * into inv from public.team_invites where id=invite_uuid for update;
  if inv.id is null or inv.invitee_id<>auth.uid() or inv.status<>'pending' then raise exception 'Invitation is unavailable'; end if;
  select * into team_row from public.teams where id=inv.team_id for update;
  select count(*) into member_count from public.team_members where team_id=team_row.id and active;
  if member_count>=team_row.capacity then raise exception 'Team is full'; end if;
  insert into public.team_members(team_id,user_id,role) values(team_row.id,auth.uid(),'member')
    on conflict (team_id,user_id) do update set active=true, role='member', joined_at=now();
  update public.team_invites set status='accepted' where id=invite_uuid;
  return team_row.id;
end $$;

-- ---------------------------------------------------------------- organiser actions
create or replace function private.organiser_overview_impl() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare ev uuid := private.require_organiser();
begin
  return jsonb_build_object(
    'members', (select coalesce(jsonb_agg(jsonb_build_object('user_id',m.user_id,'email',u.email,'name',coalesce(p.display_name,''),'institution',coalesce(p.institution,''),'role',m.role,'status',m.status,'team_id',t.team_id) order by m.role, lower(coalesce(p.display_name,u.email))),'[]')
      from public.event_members m join auth.users u on u.id=m.user_id left join public.profiles p on p.id=m.user_id
      left join lateral (select team_id from public.team_members where user_id=m.user_id and active limit 1) t on true where m.event_id=ev),
    'invites', (select coalesce(jsonb_agg(jsonb_build_object('email',i.email,'role',i.role) order by i.email),'[]')
      from public.event_invites i where i.event_id=ev and not exists(select 1 from public.event_members m join auth.users u on u.id=m.user_id where m.event_id=ev and lower(u.email)=i.email)),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'capacity',t.capacity,'members',(select count(*) from public.team_members m where m.team_id=t.id and m.active)) order by lower(t.name)),'[]') from public.teams t where t.event_id=ev),
    'log', (select coalesce(jsonb_agg(to_jsonb(l) order by l.at desc),'[]') from (select a.created_at at, a.action, a.details, coalesce(p.display_name,'Organiser') actor from public.audit_log a left join public.profiles p on p.id=a.actor_id where a.event_id=ev order by a.id desc limit 15) l));
end $$;

create or replace function private.organiser_update_event_impl(settings jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.require_organiser(); s public.events; old public.events;
begin
  select * into s from public.events where id=ev for update;
  old := s;
  s := jsonb_populate_record(s, (select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(settings)
    where key in ('name','status','team_capacity','invite_only','starts_at','team_deadline','submission_deadline','institution_sg','institution_eu')));
  s.institution_sg := btrim(coalesce(s.institution_sg,'')); s.institution_eu := btrim(coalesce(s.institution_eu,''));
  if s.institution_sg<>'' and lower(s.institution_sg)=lower(s.institution_eu) then raise exception 'The two institutions must be different'; end if;
  if char_length(btrim(coalesce(s.name,''))) not between 2 and 100 then raise exception 'Event name must be 2 to 100 characters'; end if;
  if s.starts_at>s.submission_deadline or s.team_deadline>s.submission_deadline then raise exception 'The submission deadline must come last'; end if;
  update public.events set name=btrim(s.name), status=s.status, team_capacity=s.team_capacity, invite_only=s.invite_only,
    starts_at=s.starts_at, team_deadline=s.team_deadline, submission_deadline=s.submission_deadline,
    institution_sg=s.institution_sg, institution_eu=s.institution_eu where id=ev;
  -- Correcting an institution's name carries over to people already registered under it.
  update public.profiles set institution=case when institution=old.institution_sg then s.institution_sg else s.institution_eu end
    where (institution=old.institution_sg and old.institution_sg<>'' and s.institution_sg not in ('',old.institution_sg))
       or (institution=old.institution_eu and old.institution_eu<>'' and s.institution_eu not in ('',old.institution_eu));
  perform private.audit('Updated event settings',settings);
end $$;

create or replace function private.organiser_add_invites_impl(emails text[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.require_organiser(); added integer; bad text;
begin
  if coalesce(array_length(emails,1),0) not between 1 and 500 then raise exception 'Add between 1 and 500 emails at a time'; end if;
  select e into bad from unnest(emails) e where e is null or btrim(e) !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' limit 1;
  if found then raise exception 'Not an email address: %', coalesce(bad,'(blank)'); end if;
  insert into public.event_invites(event_id,email,created_by) select distinct ev,lower(btrim(e)),auth.uid() from unnest(emails) e on conflict do nothing;
  get diagnostics added = row_count;
  if added>0 then perform private.audit('Added invitations',jsonb_build_object('count',added)); end if;
  return added;
end $$;

create or replace function private.organiser_remove_invite_impl(invite_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.require_organiser();
begin
  delete from public.event_invites where event_id=ev and email=lower(btrim(invite_email)) and role='participant';
  if not found then raise exception 'Invitation not found'; end if;
  perform private.audit('Withdrew an invitation','{}');
end $$;

create or replace function private.organiser_set_status_impl(target uuid, new_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.require_organiser(); mem public.event_members; who text;
begin
  select * into mem from public.event_members where event_id=ev and user_id=target for update;
  if mem.user_id is null then raise exception 'Participant not found'; end if;
  if mem.role='organiser' then raise exception 'Organisers cannot be removed here'; end if;
  if new_status is null or new_status not in ('active','removed') then raise exception 'Unknown status'; end if;
  if mem.status=new_status then return; end if;
  if new_status='removed' then
    perform pg_advisory_xact_lock(hashtextextended(target::text,0));
    perform private.leave_team(target);
  end if;
  update public.event_members set status=new_status where event_id=ev and user_id=target;
  select display_name into who from public.profiles where id=target;
  perform private.audit(case new_status when 'active' then 'Restored a participant' else 'Removed a participant' end,jsonb_build_object('name',who));
end $$;

-- Organisers can move people after the team deadline; team size still applies.
create or replace function private.organiser_set_team_impl(target uuid, new_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.require_organiser(); t public.teams; n integer; who text;
begin
  if not exists(select 1 from public.event_members where event_id=ev and user_id=target and status='active') then raise exception 'Participant not found'; end if;
  perform pg_advisory_xact_lock(hashtextextended(target::text,0));
  if new_team is not null then
    if exists(select 1 from public.team_members where user_id=target and team_id=new_team and active) then return; end if;
    select * into t from public.teams where id=new_team and event_id=ev for update;
    if t.id is null then raise exception 'Team not found'; end if;
    select count(*) into n from public.team_members where team_id=new_team and active;
    if n>=t.capacity then raise exception 'Team is full'; end if;
  end if;
  perform private.leave_team(target);
  if new_team is not null then
    insert into public.team_members(team_id,user_id,role) values(new_team,target,case when n=0 then 'captain' else 'member' end)
      on conflict (team_id,user_id) do update set active=true, role=excluded.role, joined_at=now();
    if n=0 then update public.teams set created_by=target where id=new_team; end if;
  end if;
  select display_name into who from public.profiles where id=target;
  perform private.audit('Changed a participant''s team',jsonb_build_object('name',who,'team',coalesce(t.name,'No team')));
end $$;

-- Randomly place participants who have no team into new teams of 4 or 5, each with
-- at least 2 from each institution. Makes as many teams as that allows; anyone who
-- cannot be placed within the rule stays without a team. Existing teams are untouched.
create or replace function private.organiser_random_teams_impl() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare ev public.events; sg uuid[]; eu uuid[]; pool uuid[]; picks uuid[]; k integer; extra integer; n integer; i integer; tid uuid; placed integer := 0;
begin
  perform private.require_organiser();
  select * into ev from public.events where id=private.current_event() for update;
  if ev.institution_sg='' or ev.institution_eu='' then raise exception 'Set both institutions in the event settings first'; end if;
  if ev.team_capacity<4 then raise exception 'The largest team size must be at least 4'; end if;
  -- Same per-person lock as joining a team, so nobody can end up on two.
  perform pg_advisory_xact_lock(hashtextextended(u::text,0)) from (select user_id u from public.event_members where event_id=ev.id and status='active' and role='participant' order by user_id) x;
  select coalesce(array_agg(p.id order by random()) filter (where p.institution=ev.institution_sg),'{}'), coalesce(array_agg(p.id order by random()) filter (where p.institution=ev.institution_eu),'{}') into sg, eu
    from public.event_members m join public.profiles p on p.id=m.user_id
    where m.event_id=ev.id and m.status='active' and m.role='participant' and not exists(select 1 from public.team_members t where t.user_id=m.user_id and t.active);
  k := least(cardinality(sg),cardinality(eu))/2;
  if k=0 then raise exception 'At least 2 people without a team are needed from each institution'; end if;
  select array_agg(u order by random()) into pool from unnest(sg[2*k+1:] || eu[2*k+1:]) u; -- candidates for a fifth place
  extra := case when ev.team_capacity>=5 then least(k,coalesce(cardinality(pool),0)) else 0 end;
  select coalesce(max(substring(name from '^Team ([0-9]{1,6})$')::integer),0) into n from public.teams where event_id=ev.id;
  for i in 1..k loop
    picks := sg[2*i-1:2*i] || eu[2*i-1:2*i];
    if i<=extra then picks := picks || pool[i]; end if;
    select array_agg(u order by random()) into picks from unnest(picks) u; -- first one is captain
    insert into public.teams(event_id,name,capacity,created_by) values(ev.id,'Team '||(n+i),least(ev.team_capacity,5),picks[1]) returning id into tid;
    insert into public.team_members(team_id,user_id,role) select tid,u,case when u=picks[1] then 'captain' else 'member' end from unnest(picks) u;
    insert into public.app_projects(team_id,name,updated_by) values(tid,'Team '||(n+i)||' prototype',auth.uid());
    placed := placed+cardinality(picks);
  end loop;
  perform private.audit('Assigned random teams',jsonb_build_object('teams',k,'placed',placed));
  return jsonb_build_object('teams',k,'placed',placed,'left',cardinality(sg)+cardinality(eu)-placed);
end $$;

-- ---------------------------------------------------------------- public entry points
-- What the registration form needs before anyone signs in. Nothing personal.
create or replace function public.registration_options() returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('institutions', to_jsonb(array_remove(array[institution_sg,institution_eu],''))) from public.events where slug='global-impact-hackathon';
$$;
revoke all on function public.registration_options() from public;
grant execute on function public.registration_options() to anon, authenticated;
create or replace function public.organiser_random_teams() returns jsonb language sql security invoker set search_path='' as $$ select private.organiser_random_teams_impl(); $$;
create or replace function public.join_event() returns text language sql security invoker set search_path='' as $$ select private.join_event_impl(); $$;
create or replace function public.organiser_overview() returns jsonb language sql security invoker set search_path='' as $$ select private.organiser_overview_impl(); $$;
create or replace function public.organiser_update_event(settings jsonb) returns void language sql security invoker set search_path='' as $$ select private.organiser_update_event_impl($1); $$;
create or replace function public.organiser_add_invites(emails text[]) returns integer language sql security invoker set search_path='' as $$ select private.organiser_add_invites_impl($1); $$;
create or replace function public.organiser_remove_invite(invite_email text) returns void language sql security invoker set search_path='' as $$ select private.organiser_remove_invite_impl($1); $$;
create or replace function public.organiser_set_status(target uuid, new_status text) returns void language sql security invoker set search_path='' as $$ select private.organiser_set_status_impl($1,$2); $$;
create or replace function public.organiser_set_team(target uuid, new_team uuid) returns void language sql security invoker set search_path='' as $$ select private.organiser_set_team_impl($1,$2); $$;

do $$ declare f regprocedure; begin
  -- Internal helpers: nobody but the owner. Everything else here: signed-in users.
  foreach f in array array['private.current_event()','private.require_organiser()','private.audit(text,jsonb)','private.leave_team(uuid)','private.make_organiser(text)','private.check_team_formation()']::regprocedure[] loop
    execute format('revoke all on function %s from public, anon, authenticated',f);
  end loop;
  foreach f in array array['private.is_event_member()','private.is_organiser()','private.join_event_impl()','private.organiser_overview_impl()','private.organiser_update_event_impl(jsonb)','private.organiser_add_invites_impl(text[])','private.organiser_remove_invite_impl(text)','private.organiser_set_status_impl(uuid,text)','private.organiser_set_team_impl(uuid,uuid)','private.organiser_random_teams_impl()','public.organiser_random_teams()',
    'public.join_event()','public.organiser_overview()','public.organiser_update_event(jsonb)','public.organiser_add_invites(text[])','public.organiser_remove_invite(text)','public.organiser_set_status(uuid,text)','public.organiser_set_team(uuid,uuid)']::regprocedure[] loop
    execute format('revoke all on function %s from public, anon',f);
    execute format('grant execute on function %s to authenticated',f);
  end loop;
end $$;

-- ---------------------------------------------------------------- access rules
drop policy if exists "authenticated can read open event" on public.events;
drop policy if exists "signed-in users read event" on public.events;
create policy "signed-in users read event" on public.events for select to authenticated using (status<>'draft' or (select private.is_event_member()));
drop policy if exists "members read event members" on public.event_members;
create policy "members read event members" on public.event_members for select to authenticated using ((select private.is_event_member()));

-- Restrictive: applies on top of every existing rule, so signing in is no longer
-- enough to see anything; you must be an active member of the event.
do $$ declare t text; begin
  foreach t in array array['profiles','teams','team_members','team_invites','idea_generations','idea_groups','ideas','idea_votes','app_projects'] loop
    execute format('drop policy if exists "event members only" on public.%I',t);
    execute format('create policy "event members only" on public.%I as restrictive for all to authenticated using ((select private.is_event_member())) with check ((select private.is_event_member()))',t);
  end loop;
end $$;

commit;
