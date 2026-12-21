-- Participants can ask to join a team; teams can answer. Also lets people decline
-- an invitation, and authors delete their own ideas. Run after organiser.sql. Safe to run more than once.
begin;

create table if not exists public.team_requests (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','declined','withdrawn')),
  created_at timestamptz not null default now(),
  unique (team_id,user_id)
);
create index if not exists team_requests_user_idx on public.team_requests(user_id,status);
alter table public.team_requests enable row level security;
revoke all on public.team_requests from public, anon, authenticated;
grant select on public.team_requests to authenticated; -- changes only through the functions below
drop policy if exists "requester and team read requests" on public.team_requests;
create policy "requester and team read requests" on public.team_requests for select to authenticated using (user_id=(select auth.uid()) or private.is_active_team_member(team_id));
drop policy if exists "event members only" on public.team_requests;
create policy "event members only" on public.team_requests as restrictive for all to authenticated using ((select private.is_event_member())) with check ((select private.is_event_member()));

-- Shared checks: the event is open for team changes and the team has a free place.
create or replace function private.check_team_has_room(target_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare ev public.events; t public.teams; n integer;
begin
  select * into ev from public.events where id=private.current_event();
  if ev.status<>'open' then raise exception 'Event is not open'; end if;
  if ev.team_deadline is not null and now()>ev.team_deadline then raise exception 'Team formation has closed. Ask an organiser for help.'; end if;
  select * into t from public.teams where id=target_team and event_id=ev.id for update;
  if t.id is null then raise exception 'Team not found'; end if;
  select count(*) into n from public.team_members where team_id=t.id and active;
  if n=0 then raise exception 'This team has no members to answer you'; end if;
  if n>=t.capacity then raise exception 'Team is full'; end if;
end $$;

create or replace function private.request_to_join_impl(target_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare old text;
begin
  perform private.check_team_formation();
  perform private.check_team_has_room(target_team);
  if exists(select 1 from public.team_invites where team_id=target_team and invitee_id=auth.uid() and status='pending') then raise exception 'This team has already invited you'; end if;
  select status into old from public.team_requests where team_id=target_team and user_id=auth.uid();
  if old='pending' then raise exception 'You have already asked to join this team'; end if;
  if old='declined' then raise exception 'This team has declined your request'; end if;
  insert into public.team_requests(team_id,user_id) values(target_team,auth.uid())
    on conflict (team_id,user_id) do update set status='pending', created_at=now();
end $$;

create or replace function private.withdraw_team_request_impl(request_uuid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_event_member() then raise exception 'Event membership required'; end if;
  update public.team_requests set status='withdrawn' where id=request_uuid and user_id=auth.uid() and status='pending';
  if not found then raise exception 'Request is unavailable'; end if;
end $$;

-- Any member of the team can answer, the same as inviting.
create or replace function private.answer_team_request_impl(request_uuid uuid, accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.team_requests;
begin
  if not private.is_event_member() then raise exception 'Event membership required'; end if;
  select * into r from public.team_requests where id=request_uuid;
  if r.id is null or not private.is_active_team_member(r.team_id) then raise exception 'Request is unavailable'; end if;
  perform pg_advisory_xact_lock(hashtextextended(r.user_id::text,0)); -- same per-person lock as every team change
  select * into r from public.team_requests where id=request_uuid for update;
  if r.status<>'pending' then raise exception 'Request is unavailable'; end if;
  if not coalesce(accept,false) then update public.team_requests set status='declined' where id=r.id; return; end if;
  if not exists(select 1 from public.event_members where event_id=private.current_event() and user_id=r.user_id and status='active') then raise exception 'This person has left the event'; end if;
  if exists(select 1 from public.team_members where user_id=r.user_id and active) then raise exception 'This person has already joined a team'; end if;
  perform private.check_team_has_room(r.team_id);
  insert into public.team_members(team_id,user_id,role) values(r.team_id,r.user_id,'member')
    on conflict (team_id,user_id) do update set active=true, role='member', joined_at=now();
  update public.team_requests set status='accepted' where id=r.id;
end $$;

create or replace function private.invite_to_team_impl(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare tid uuid; old text;
begin
  if not private.is_event_member() then raise exception 'Event membership required'; end if;
  select team_id into tid from public.team_members where user_id=auth.uid() and active;
  if tid is null then raise exception 'Join or create a team first'; end if;
  perform private.check_team_has_room(tid);
  if not exists(select 1 from public.event_members where event_id=private.current_event() and user_id=target and status='active' and role='participant') then raise exception 'Participant not found'; end if;
  if exists(select 1 from public.team_members where user_id=target and active) then raise exception 'This person has already joined a team'; end if;
  if exists(select 1 from public.team_requests where team_id=tid and user_id=target and status='pending') then raise exception 'This person has already asked to join your team'; end if;
  select status into old from public.team_invites where team_id=tid and invitee_id=target;
  if old='pending' then raise exception 'Your team has already invited this person'; end if;
  if old='declined' then raise exception 'This person has declined your invitation'; end if;
  insert into public.team_invites(team_id,inviter_id,invitee_id) values(tid,auth.uid(),target)
    on conflict (team_id,invitee_id) do update set status='pending', inviter_id=excluded.inviter_id, created_at=now();
end $$;

create or replace function private.decline_team_invite_impl(invite_uuid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_event_member() then raise exception 'Event membership required'; end if;
  update public.team_invites set status='declined' where id=invite_uuid and invitee_id=auth.uid() and status='pending';
  if not found then raise exception 'Invitation is unavailable'; end if;
end $$;

-- Once someone joins a team by any route, their other requests and invitations lapse.
create or replace function private.after_joining_team() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.active then
    update public.team_requests set status='withdrawn' where user_id=new.user_id and status='pending';
    update public.team_invites set status='expired' where invitee_id=new.user_id and status='pending';
  end if;
  return null;
end $$;
drop trigger if exists close_other_requests on public.team_members;
create trigger close_other_requests after insert or update of active on public.team_members for each row execute function private.after_joining_team();

create or replace function public.request_to_join(target_team uuid) returns void language sql security invoker set search_path='' as $$ select private.request_to_join_impl($1); $$;
create or replace function public.withdraw_team_request(request_uuid uuid) returns void language sql security invoker set search_path='' as $$ select private.withdraw_team_request_impl($1); $$;
create or replace function public.answer_team_request(request_uuid uuid, accept boolean) returns void language sql security invoker set search_path='' as $$ select private.answer_team_request_impl($1,$2); $$;
create or replace function public.invite_to_team(target uuid) returns void language sql security invoker set search_path='' as $$ select private.invite_to_team_impl($1); $$;
create or replace function public.decline_team_invite(invite_uuid uuid) returns void language sql security invoker set search_path='' as $$ select private.decline_team_invite_impl($1); $$;

revoke all on function private.check_team_has_room(uuid), private.after_joining_team() from public, anon, authenticated;
do $$ declare f regprocedure; begin
  foreach f in array array['private.request_to_join_impl(uuid)','private.withdraw_team_request_impl(uuid)','private.answer_team_request_impl(uuid,boolean)','private.invite_to_team_impl(uuid)','private.decline_team_invite_impl(uuid)',
    'public.request_to_join(uuid)','public.withdraw_team_request(uuid)','public.answer_team_request(uuid,boolean)','public.invite_to_team(uuid)','public.decline_team_invite(uuid)']::regprocedure[] loop
    execute format('revoke all on function %s from public, anon',f);
    execute format('grant execute on function %s to authenticated',f);
  end loop;
  if exists (select 1 from pg_publication where pubname='supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='team_requests') then
    alter publication supabase_realtime add table public.team_requests;
  end if;
end $$;

-- Authors can delete their own ideas until the team locks one as its choice.
drop policy if exists "authors delete draft ideas" on public.ideas;
drop policy if exists "authors delete own ideas" on public.ideas;
create policy "authors delete own ideas" on public.ideas for delete to authenticated using (author_id=(select auth.uid()) and status<>'selected' and private.is_active_team_member(team_id));

commit;
