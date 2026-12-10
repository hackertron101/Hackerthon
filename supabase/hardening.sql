-- Move SECURITY DEFINER implementations to the unexposed private schema.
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
returns uuid language sql security invoker set search_path = '' as $$ select private.create_team_impl($1,$2,$3); $$;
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
returns uuid language sql security invoker set search_path = '' as $$ select private.accept_team_invite_impl($1); $$;
revoke all on function public.accept_team_invite(uuid) from public, anon;
grant execute on function public.accept_team_invite(uuid) to authenticated;

-- Recreate policies that depend on the membership helper in private.
drop policy if exists "members and invitees read invites" on public.team_invites;
drop policy if exists "members invite participants" on public.team_invites;
drop policy if exists "members read generations" on public.idea_generations;
drop policy if exists "members create generations" on public.idea_generations;
drop policy if exists "members read idea groups" on public.idea_groups;
drop policy if exists "members create idea groups" on public.idea_groups;
drop policy if exists "members update idea groups" on public.idea_groups;
drop policy if exists "members delete idea groups" on public.idea_groups;
drop policy if exists "members read ideas" on public.ideas;
drop policy if exists "members create ideas" on public.ideas;
drop policy if exists "members update ideas" on public.ideas;
drop policy if exists "authors delete draft ideas" on public.ideas;
drop policy if exists "members read votes" on public.idea_votes;
drop policy if exists "members cast own vote" on public.idea_votes;
drop policy if exists "members read app project" on public.app_projects;
drop policy if exists "members create app project" on public.app_projects;
drop policy if exists "members update app project" on public.app_projects;

create policy "members and invitees read invites" on public.team_invites for select to authenticated using (invitee_id=(select auth.uid()) or private.is_active_team_member(team_id));
create policy "members invite participants" on public.team_invites for insert to authenticated with check (inviter_id=(select auth.uid()) and private.is_active_team_member(team_id));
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
create policy "members read app project" on public.app_projects for select to authenticated using (private.is_active_team_member(team_id));
create policy "members create app project" on public.app_projects for insert to authenticated with check (private.is_active_team_member(team_id));
create policy "members update app project" on public.app_projects for update to authenticated using (private.is_active_team_member(team_id)) with check (private.is_active_team_member(team_id));

-- Remove the old exposed helper after dependent policies are recreated.
revoke all on function public.is_active_team_member(uuid) from public, anon, authenticated;
drop function public.is_active_team_member(uuid);
