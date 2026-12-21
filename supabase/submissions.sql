-- One submission per team: a private draft that any teammate can edit, handed in before the
-- event's submission deadline. Run after organiser.sql. Safe to run more than once.
begin;

create table if not exists public.submissions (
  team_id uuid primary key references public.teams(id) on delete cascade,
  title text not null default '' check (char_length(title) <= 120),
  summary text not null default '' check (char_length(summary) <= 2000),
  demo_url text not null default '' check (demo_url = '' or (char_length(demo_url) <= 500 and demo_url ~* '^https?://[^[:space:]]+$')),
  video_url text not null default '' check (video_url = '' or (char_length(video_url) <= 500 and video_url ~* '^https?://[^[:space:]]+$')),
  slides_url text not null default '' check (slides_url = '' or (char_length(slides_url) <= 500 and slides_url ~* '^https?://[^[:space:]]+$')),
  status text not null default 'draft' check (status in ('draft','submitted')),
  version integer not null default 1,
  submitted_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.submissions enable row level security;
revoke all on public.submissions from public, anon, authenticated;
grant select on public.submissions to authenticated; -- changes only through save_submission()
drop policy if exists "team and organisers read submissions" on public.submissions;
create policy "team and organisers read submissions" on public.submissions for select to authenticated
  using (private.is_active_team_member(team_id) or (status='submitted' and (select private.is_organiser())));
drop policy if exists "event members only" on public.submissions;
create policy "event members only" on public.submissions as restrictive for all to authenticated using ((select private.is_event_member())) with check ((select private.is_event_member()));

-- seen_version is the version the person was editing (0 for none), so nobody overwrites a teammate unknowingly.
create or replace function private.save_submission_impl(details jsonb, submit boolean, seen_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare ev public.events; tid uuid; old public.submissions; s public.submissions;
begin
  if not private.is_event_member() then raise exception 'Event membership required'; end if;
  select team_id into tid from public.team_members where user_id=auth.uid() and active;
  if tid is null then raise exception 'Join or create a team first'; end if;
  perform 1 from public.teams where id=tid for update; -- one save at a time per team
  select * into ev from public.events where id=private.current_event();
  if ev.status='draft' then raise exception 'Submissions are not open yet'; end if;
  if ev.submission_deadline is not null and now()>ev.submission_deadline then raise exception 'Submissions have closed. Ask an organiser for help.'; end if;

  select * into old from public.submissions where team_id=tid;
  if coalesce(old.version,0)<>coalesce(seen_version,0) then raise exception 'A teammate has saved changes since you started editing' using errcode='PT409'; end if;
  if old.status='submitted' and not coalesce(submit,false) then raise exception 'Your team has already submitted. Update the submission instead.'; end if;

  s.title := btrim(coalesce(details->>'title','')); s.summary := btrim(coalesce(details->>'summary',''));
  s.demo_url := btrim(coalesce(details->>'demo_url','')); s.video_url := btrim(coalesce(details->>'video_url','')); s.slides_url := btrim(coalesce(details->>'slides_url',''));
  if exists(select 1 from unnest(array[s.demo_url,s.video_url,s.slides_url]) u where u<>'' and u !~* '^https?://[^[:space:]]+$') then raise exception 'Links must start with https://'; end if;
  if submit and s.title='' then raise exception 'Add a project name before submitting'; end if;
  if submit and s.summary='' then raise exception 'Add a summary before submitting'; end if;
  if submit and s.demo_url='' and s.video_url='' and s.slides_url='' then raise exception 'Add at least one link before submitting'; end if;

  insert into public.submissions(team_id,title,summary,demo_url,video_url,slides_url,status,submitted_at,updated_by)
    values(tid,s.title,s.summary,s.demo_url,s.video_url,s.slides_url,case when submit then 'submitted' else 'draft' end,case when submit then now() end,auth.uid())
    on conflict (team_id) do update set title=excluded.title, summary=excluded.summary, demo_url=excluded.demo_url, video_url=excluded.video_url, slides_url=excluded.slides_url,
      status=excluded.status, submitted_at=excluded.submitted_at, updated_by=excluded.updated_by, updated_at=now(), version=public.submissions.version+1
    returning * into s;
  return to_jsonb(s);
end $$;
create or replace function public.save_submission(details jsonb, submit boolean, seen_version integer) returns jsonb
language sql security invoker set search_path='' as $$ select private.save_submission_impl($1,$2,$3); $$;
revoke all on function private.save_submission_impl(jsonb,boolean,integer), public.save_submission(jsonb,boolean,integer) from public, anon;
grant execute on function private.save_submission_impl(jsonb,boolean,integer), public.save_submission(jsonb,boolean,integer) to authenticated;

do $$ begin
  if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='submissions') then
    alter publication supabase_realtime add table public.submissions;
  end if;
end $$;

commit;
