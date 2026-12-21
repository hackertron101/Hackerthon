-- Only the person who created an idea can change its text. Teammates can still vote,
-- shortlist, group, move and lock it. Run after teams-and-ideas.sql. Safe to run more than once.
begin;

create or replace function private.protect_idea_text() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return new; end if; -- the project owner, in the SQL editor
  if (new.team_id,new.author_id,new.generation_id) is distinct from (old.team_id,old.author_id,old.generation_id) then
    raise exception 'An idea''s team and creator cannot be changed' using errcode='42501';
  end if;
  if auth.uid() is distinct from old.author_id
     and (new.title,new.problem,new.audience,new.solution,new.impact,new.feasibility) is distinct from (old.title,old.problem,old.audience,old.solution,old.impact,old.feasibility) then
    raise exception 'Only the person who created this idea can edit it' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function private.protect_idea_text() from public, anon, authenticated;
drop trigger if exists protect_idea_text on public.ideas;
create trigger protect_idea_text before update on public.ideas for each row execute function private.protect_idea_text();

commit;
