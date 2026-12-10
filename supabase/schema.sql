-- Orbit MVP: Supabase schema for teams, shared ideation, and low-code prototypes.
create extension if not exists pgcrypto;

create table public.events (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  capacity integer not null default 100 check (capacity between 1 and 1000),
  status text not null default 'open' check (status in ('draft','open','closed')),
  created_at timestamptz not null default now()
);
insert into public.events (id,slug,name,capacity,status)
values ('00000000-0000-4000-8000-000000000001','global-impact-hackathon','Global Impact Hackathon',100,'open')
on conflict (slug) do nothing;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Participant',
  timezone text not null default 'UTC',
  country text,
  skills text[] not null default '{}',
  interests text[] not null default '{}',
  bio text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 60),
  description text not null default '' check (char_length(description) <= 500),
  capacity integer not null default 5 check (capacity between 2 and 8),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.team_members (
  team_id uuid not null references public.teams(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('captain','member')),
  active boolean not null default true,
  joined_at timestamptz not null default now(),
  primary key (team_id,user_id)
);
create unique index team_members_one_active_team_per_user on public.team_members(user_id) where active;

create table public.team_invites (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  inviter_id uuid not null references auth.users(id),
  invitee_id uuid not null references auth.users(id),
  status text not null default 'pending' check (status in ('pending','accepted','declined','expired')),
  created_at timestamptz not null default now(),
  unique (team_id,invitee_id)
);

create table public.idea_generations (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  requested_by uuid not null references auth.users(id),
  challenge text not null,
  model text not null,
  created_at timestamptz not null default now()
);

create table public.idea_groups (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  color text not null default 'lav',
  position_x double precision not null default 0,
  position_y double precision not null default 0,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.ideas (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  author_id uuid not null references auth.users(id),
  generation_id uuid references public.idea_generations(id) on delete set null,
  group_id uuid references public.idea_groups(id) on delete set null,
  title text not null check (char_length(title) <= 120),
  problem text not null default '' check (char_length(problem) <= 800),
  audience text not null default '' check (char_length(audience) <= 240),
  solution text not null default '' check (char_length(solution) <= 1000),
  impact text not null default '' check (char_length(impact) <= 400),
  feasibility text not null default '' check (char_length(feasibility) <= 400),
  status text not null default 'draft' check (status in ('draft','shortlisted','selected','archived')),
  position_x double precision not null default 0,
  position_y double precision not null default 0,
  color text not null default 'yellow' check (color in ('yellow','mint','pink','lav')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.idea_votes (
  idea_id uuid not null references public.ideas(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (idea_id,user_id)
);

create table public.app_projects (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null unique references public.teams(id) on delete cascade,
  name text not null default 'Team prototype',
  schema_version integer not null default 1,
  app_definition jsonb not null default '{"pages":[{"name":"Home","blocks":[]}]}'::jsonb,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.is_active_team_member(target_team uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.team_members tm
    where tm.team_id = target_team and tm.user_id = (select auth.uid()) and tm.active);
$$;
revoke all on function private.is_active_team_member(uuid) from public, anon;
grant execute on function private.is_active_team_member(uuid) to authenticated;

create or replace function private.create_team_impl(team_name text, team_description text default '', team_capacity integer default 5)
returns uuid language plpgsql security definer set search_path = '' as $$
declare new_team uuid; current_user_id uuid := auth.uid(); event_uuid uuid;
begin
  if current_user_id is null then raise exception 'Authentication required'; end if;
  if exists(select 1 from public.team_members where user_id=current_user_id and active) then raise exception 'You already belong to an active team'; end if;
  select id into event_uuid from public.events where slug='global-impact-hackathon' and status='open' limit 1;
  if event_uuid is null then raise exception 'Event is not open'; end if;
  insert into public.teams(event_id,name,description,capacity,created_by)
    values(event_uuid,trim(team_name),coalesce(team_description,''),least(greatest(team_capacity,2),8),current_user_id) returning id into new_team;
  insert into public.team_members(team_id,user_id,role) values(new_team,current_user_id,'captain');
  insert into public.app_projects(team_id,name,updated_by) values(new_team,trim(team_name)||' prototype',current_user_id);
  return new_team;
end $$;
revoke all on function private.create_team_impl(text,text,integer) from public, anon;
grant execute on function private.create_team_impl(text,text,integer) to authenticated;

create or replace function public.create_team(team_name text, team_description text default '', team_capacity integer default 5)
returns uuid language sql security invoker set search_path = '' as $$
  select private.create_team_impl($1,$2,$3);
$$;
revoke all on function public.create_team(text,text,integer) from public, anon;
grant execute on function public.create_team(text,text,integer) to authenticated;

create or replace function private.accept_team_invite_impl(invite_uuid uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare inv public.team_invites; team_row public.teams; member_count integer; current_user_id uuid := auth.uid();
begin
  if current_user_id is null then raise exception 'Authentication required'; end if;
  select * into inv from public.team_invites where id=invite_uuid for update;
  if inv.id is null or inv.invitee_id<>current_user_id or inv.status<>'pending' then raise exception 'Invitation is unavailable'; end if;
  if exists(select 1 from public.team_members where user_id=current_user_id and active) then raise exception 'You already belong to an active team'; end if;
  select * into team_row from public.teams where id=inv.team_id for update;
  select count(*) into member_count from public.team_members where team_id=team_row.id and active;
  if member_count>=team_row.capacity then raise exception 'Team is full'; end if;
  insert into public.team_members(team_id,user_id,role) values(team_row.id,current_user_id,'member');
  update public.team_invites set status='accepted' where id=invite_uuid;
  return team_row.id;
end $$;
revoke all on function private.accept_team_invite_impl(uuid) from public, anon;
grant execute on function private.accept_team_invite_impl(uuid) to authenticated;

create or replace function public.accept_team_invite(invite_uuid uuid)
returns uuid language sql security invoker set search_path = '' as $$
  select private.accept_team_invite_impl($1);
$$;
revoke all on function public.accept_team_invite(uuid) from public, anon;
grant execute on function public.accept_team_invite(uuid) to authenticated;

alter table public.events enable row level security;
alter table public.profiles enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.team_invites enable row level security;
alter table public.idea_generations enable row level security;
alter table public.idea_groups enable row level security;
alter table public.ideas enable row level security;
alter table public.idea_votes enable row level security;
alter table public.app_projects enable row level security;

grant select on public.events to authenticated;
grant select,insert,update on public.profiles to authenticated;
grant select,insert,update on public.teams to authenticated;
grant select,insert,update on public.team_members to authenticated;
grant select,insert,update on public.team_invites to authenticated;
grant select,insert on public.idea_generations to authenticated;
grant select,insert,update,delete on public.idea_groups to authenticated;
grant select,insert,update,delete on public.ideas to authenticated;
grant select,insert,delete on public.idea_votes to authenticated;
grant select,insert,update on public.app_projects to authenticated;

create policy "authenticated can read open event" on public.events for select to authenticated using (status='open');
create policy "participants read profiles" on public.profiles for select to authenticated using (true);
create policy "participants create own profile" on public.profiles for insert to authenticated with check (id=(select auth.uid()));
create policy "participants edit own profile" on public.profiles for update to authenticated using (id=(select auth.uid())) with check (id=(select auth.uid()));
create policy "participants read teams" on public.teams for select to authenticated using (true);
create policy "captains edit their team" on public.teams for update to authenticated using (created_by=(select auth.uid())) with check (created_by=(select auth.uid()));
create policy "members read rosters" on public.team_members for select to authenticated using (true);
create policy "captains manage roster" on public.team_members for all to authenticated using (exists(select 1 from public.teams t where t.id=team_id and t.created_by=(select auth.uid()))) with check (exists(select 1 from public.teams t where t.id=team_id and t.created_by=(select auth.uid())));
create policy "members and invitees read invites" on public.team_invites for select to authenticated using (invitee_id=(select auth.uid()) or private.is_active_team_member(team_id));
create policy "members invite participants" on public.team_invites for insert to authenticated with check (inviter_id=(select auth.uid()) and private.is_active_team_member(team_id));
create policy "invitee can respond" on public.team_invites for update to authenticated using (invitee_id=(select auth.uid())) with check (invitee_id=(select auth.uid()));
create policy "members read generations" on public.idea_generations for select to authenticated using (private.is_active_team_member(team_id));
create policy "members create generations" on public.idea_generations for insert to authenticated with check (requested_by=(select auth.uid()) and private.is_active_team_member(team_id));
create policy "members read idea groups" on public.idea_groups for select to authenticated using (private.is_active_team_member(team_id));
create policy "members create idea groups" on public.idea_groups for insert to authenticated with check (created_by=(select auth.uid()) and private.is_active_team_member(team_id));
create policy "members update idea groups" on public.idea_groups for update to authenticated using (private.is_active_team_member(team_id)) with check (private.is_active_team_member(team_id));
create policy "members delete idea groups" on public.idea_groups for delete to authenticated using (private.is_active_team_member(team_id));
create policy "members read ideas" on public.ideas for select to authenticated using (private.is_active_team_member(team_id));
create policy "members create ideas" on public.ideas for insert to authenticated with check (author_id=(select auth.uid()) and private.is_active_team_member(team_id));
create policy "members update ideas" on public.ideas for update to authenticated using (private.is_active_team_member(team_id)) with check (private.is_active_team_member(team_id));
create policy "authors delete draft ideas" on public.ideas for delete to authenticated using (author_id=(select auth.uid()) and status='draft' and private.is_active_team_member(team_id));
create policy "members read votes" on public.idea_votes for select to authenticated using (exists(select 1 from public.ideas i where i.id=idea_id and private.is_active_team_member(i.team_id)));
create policy "members cast own vote" on public.idea_votes for insert to authenticated with check (user_id=(select auth.uid()) and exists(select 1 from public.ideas i where i.id=idea_id and private.is_active_team_member(i.team_id)));
create policy "members remove own vote" on public.idea_votes for delete to authenticated using (user_id=(select auth.uid()));
create policy "members read app project" on public.app_projects for select to authenticated using (private.is_active_team_member(team_id));
create policy "members create app project" on public.app_projects for insert to authenticated with check (private.is_active_team_member(team_id));
create policy "members update app project" on public.app_projects for update to authenticated using (private.is_active_team_member(team_id)) with check (private.is_active_team_member(team_id));

create index team_members_user_active_idx on public.team_members(user_id,active);
create index team_invites_invitee_status_idx on public.team_invites(invitee_id,status);
create index ideas_team_created_idx on public.ideas(team_id,created_at desc);
create index idea_groups_team_idx on public.idea_groups(team_id);
create index idea_votes_idea_idx on public.idea_votes(idea_id);

-- Enable collaborative updates through Supabase Realtime.
do $$ declare t text; begin
  foreach t in array array['team_members','team_invites','ideas','idea_groups','idea_votes','app_projects'] loop
    if exists (select 1 from pg_publication where pubname='supabase_realtime')
       and not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I',t);
    end if;
  end loop;
end $$;
