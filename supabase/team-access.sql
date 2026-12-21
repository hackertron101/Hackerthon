-- Close two team access holes. Safe to run more than once.
--
-- 1. An invitee could edit their invitation's team_id, accept it, and so join
--    (and read the private ideas of) a team that never invited them.
-- 2. A captain could write team_members directly, adding people without their
--    consent and past the team's capacity, or raise the capacity itself.
--
-- Membership now changes only through create_team() and accept_team_invite().
begin;

drop policy if exists "invitee can respond" on public.team_invites;
drop policy if exists "captains manage roster" on public.team_members;

-- Supabase grants all privileges on new public tables by default, so revoke
-- everything first and then grant back only what the app needs.
revoke all on public.team_invites, public.team_members, public.teams from public, anon, authenticated;
grant select on public.team_members to authenticated;
grant select on public.team_invites to authenticated;
grant insert (team_id, inviter_id, invitee_id) on public.team_invites to authenticated;
grant select on public.teams to authenticated;
grant update (name, description) on public.teams to authenticated;

commit;
