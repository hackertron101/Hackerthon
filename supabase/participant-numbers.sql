-- Sign-in by participant number instead of registration. The institutions keep names and email
-- addresses; Orbit holds only a number such as SP-001, a team, and a nickname the person picks.
--
-- Run LAST, after every other file here, and again if any of them is rerun. Safe to repeat.
-- Then create the first organiser and note the access code it returns:
--   select private.make_organiser('ORG-01');
begin;

do $$ begin
  if not (has_table_privilege('auth.users','insert,update,delete') and has_table_privilege('auth.identities','insert')
      and has_table_privilege('auth.sessions','delete')) then
    raise exception 'This role cannot create Supabase accounts. Run this in the Supabase SQL editor.';
  end if;
  if to_regprocedure('extensions.crypt(text,text)') is null then
    raise exception 'The pgcrypto extension is not in the "extensions" schema. Turn it on under Database > Extensions.';
  end if;
  if to_regclass('public.submissions') is null or to_regclass('public.closed_accounts') is null or to_regclass('public.team_requests') is null then
    raise exception 'Run the other SQL files first; see README.md';
  end if;
end $$;

-- Which number belongs to which account. Only organisers can read it, through the functions below.
create table if not exists public.participants (
  user_id uuid primary key references auth.users(id) on delete cascade,
  event_id uuid not null references public.events(id) on delete cascade,
  number text not null,
  number_key text generated always as (lower(replace(number,'-',''))) stored, -- SP-001 and SP001 are the same
  institution text not null default '' check (char_length(institution) <= 120),
  created_at timestamptz not null default now(),
  unique (event_id,number_key)
);
alter table public.participants enable row level security;
revoke all on public.participants from public, anon, authenticated;

update public.events set institution_sg=case when institution_sg='' then 'SP' else institution_sg end,
  institution_eu=case when institution_eu='' then 'TUAS' else institution_eu end where id=private.current_event();

-- ---------------------------------------------------------------- accounts
-- Eight characters without look-alikes (no 0/O, 1/I/L), e.g. K7MP4XQR.
create or replace function private.new_access_code() returns text
language sql volatile set search_path = '' as $$
  select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + get_byte(b.bytes,i) % 31, 1), '' order by i)
  from (select extensions.gen_random_bytes(8) bytes) b cross join generate_series(0,7) i;
$$;

-- Supabase needs an email-shaped sign-in name. This one is made from the number, and .invalid
-- addresses can never receive mail.
create or replace function private.create_numbered_account(ev uuid, participant_number text, member_institution text, member_role text, code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare uid uuid := gen_random_uuid(); addr text := lower(replace(participant_number,'-',''))||'@participants.invalid';
begin
  insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,
      confirmation_token,recovery_token,email_change,email_change_token_new,email_change_token_current)
    values('00000000-0000-0000-0000-000000000000',uid,'authenticated','authenticated',addr,extensions.crypt(code,extensions.gen_salt('bf',6)),now(),
      '{"provider":"email","providers":["email"]}','{}',now(),now(),'','','','','');
  insert into auth.identities(provider_id,user_id,identity_data,provider,created_at,updated_at)
    values(uid::text,uid,jsonb_build_object('sub',uid::text,'email',addr,'email_verified',true),'email',now(),now());
  insert into public.participants(user_id,event_id,number,institution) values(uid,ev,participant_number,member_institution);
  insert into public.event_members(event_id,user_id,role) values(ev,uid,member_role);
  return uid;
end $$;

-- A new code signs the person out everywhere, so an old or leaked code stops working at once.
create or replace function private.reset_access_code(target uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare code text := private.new_access_code();
begin
  update auth.users set encrypted_password=extensions.crypt(code,extensions.gen_salt('bf',6)), updated_at=now() where id=target;
  delete from auth.sessions where user_id=target;
  return code;
end $$;

-- Run by the project owner in the SQL editor. Running it again gives that organiser a new code.
drop function if exists private.make_organiser(text);
create function private.make_organiser(organiser_number text) returns text
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.current_event(); num text := upper(btrim(organiser_number)); uid uuid; code text;
begin
  if num is null or num !~ '^ORG-?[0-9]{1,6}$' then raise exception 'Use a number like ORG-01'; end if;
  select user_id into uid from public.participants where event_id=ev and number_key=lower(replace(num,'-',''));
  if uid is null then
    code := private.new_access_code();
    perform private.create_numbered_account(ev,num,'','organiser',code);
  else code := private.reset_access_code(uid); end if;
  return num||' access code: '||left(code,4)||'-'||right(code,4);
end $$;

-- ---------------------------------------------------------------- upload
-- entries: [{"number":"SP-001","team":"Team 1"}, ...]. New numbers get an account and a code;
-- known numbers move if their team changed; numbers missing from the file are left alone.
-- Codes are returned once and stored only as a hash. Everything succeeds or nothing does.
create or replace function private.organiser_upload_participants_impl(entries jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare ev public.events; r record; t public.teams; uid uuid; tid uuid; old uuid; st text; n integer; code text; num text; inst text; team_name text; keys text[] := '{}';
  created jsonb := '[]'; moved integer := 0; same integer := 0; new_teams integer := 0;
begin
  perform private.require_organiser();
  select * into ev from public.events where id=private.current_event() for update; -- one upload at a time
  if jsonb_typeof(entries) is distinct from 'array' or jsonb_array_length(entries) not between 1 and 500 then raise exception 'Upload between 1 and 500 participants at a time'; end if;

  -- Free places first, so two people can swap teams in one upload.
  for r in select e.value->>'number' number, e.value->>'team' team, e.ordinality line from jsonb_array_elements(entries) with ordinality e order by e.ordinality loop
    num := upper(btrim(coalesce(r.number,''))); team_name := btrim(regexp_replace(coalesce(r.team,''),'\s+',' ','g'));
    -- The strict shape keeps names and email addresses out.
    if num !~ ('^('||upper(ev.institution_sg)||'|'||upper(ev.institution_eu)||')-?[0-9]{1,6}$') then
      raise exception 'Row %: a Participant# must look like %-001 or %-001', r.line, upper(ev.institution_sg), upper(ev.institution_eu); end if;
    if lower(replace(num,'-',''))=any(keys) then raise exception 'Row %: % is in the file twice', r.line, num; end if;
    keys := keys||lower(replace(num,'-',''));
    if char_length(team_name) not between 2 and 60 or team_name like '%@%' then raise exception 'Row %: % needs a team name of 2 to 60 characters', r.line, num; end if;
    select p.user_id, m.status into uid, st from public.participants p join public.event_members m on m.user_id=p.user_id and m.event_id=p.event_id
      where p.event_id=ev.id and p.number_key=lower(replace(num,'-',''));
    if uid is null then continue; end if;
    if st<>'active' then raise exception 'Row %: % was removed from the event. Restore them first', r.line, num; end if;
    if exists(select 1 from public.team_members m join public.teams x on x.id=m.team_id where m.user_id=uid and m.active and lower(x.name)<>lower(team_name)) then perform private.leave_team(uid); end if;
  end loop;

  for r in select upper(btrim(e.value->>'number')) number, btrim(regexp_replace(e.value->>'team','\s+',' ','g')) team, e.ordinality line from jsonb_array_elements(entries) with ordinality e order by e.ordinality loop
    select user_id into uid from public.participants where event_id=ev.id and number_key=lower(replace(r.number,'-',''));
    old := uid;
    if uid is null then
      inst := case when r.number ~ ('^'||upper(ev.institution_sg)||'-?[0-9]+$') then ev.institution_sg else ev.institution_eu end;
      code := private.new_access_code();
      uid := private.create_numbered_account(ev.id,r.number,inst,'participant',code);
      created := created||jsonb_build_object('number',r.number,'team',r.team,'institution',inst,'code',code);
    elsif exists(select 1 from public.team_members where user_id=uid and active) then same := same+1; continue; -- already in this team
    end if;
    select * into t from public.teams where event_id=ev.id and lower(name)=lower(r.team) order by created_at,id limit 1;
    if t.id is null then
      insert into public.teams(event_id,name,capacity,created_by) values(ev.id,r.team,ev.team_capacity,uid) returning * into t;
      insert into public.app_projects(team_id,name,updated_by) values(t.id,r.team||' prototype',auth.uid());
      new_teams := new_teams+1;
    end if;
    select count(*) into n from public.team_members where team_id=t.id and active;
    if n>=greatest(t.capacity,ev.team_capacity) then raise exception 'Row %: % would have more than % people. Check the file, or raise the largest team size in Event settings', r.line, t.name, greatest(t.capacity,ev.team_capacity); end if;
    if t.capacity<ev.team_capacity then update public.teams set capacity=ev.team_capacity where id=t.id; end if;
    insert into public.team_members(team_id,user_id,role) values(t.id,uid,case when n=0 then 'captain' else 'member' end)
      on conflict (team_id,user_id) do update set active=true, role=excluded.role, joined_at=now();
    if n=0 then update public.teams set created_by=uid where id=t.id; end if;
    if old is not null then moved := moved+1; end if;
  end loop;
  perform private.audit('Uploaded participants',jsonb_build_object('count',jsonb_array_length(created),'moved',moved,'new_teams',new_teams));
  return jsonb_build_object('created',created,'moved',moved,'unchanged',same,'teams',new_teams);
end $$;

create or replace function private.organiser_new_codes_impl(targets uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.require_organiser(); r record; made jsonb := '[]';
begin
  if coalesce(cardinality(targets),0) not between 1 and 500 then raise exception 'Choose between 1 and 500 participants'; end if;
  for r in select p.user_id, p.number, p.institution, (select t.name from public.team_members x join public.teams t on t.id=x.team_id where x.user_id=p.user_id and x.active) team
    from public.participants p join public.event_members m on m.user_id=p.user_id and m.event_id=ev
    where p.event_id=ev and p.user_id=any(targets) and m.status='active' and m.role='participant' order by p.number_key loop
    made := made||jsonb_build_object('number',r.number,'team',coalesce(r.team,''),'institution',r.institution,'code',private.reset_access_code(r.user_id));
  end loop;
  if jsonb_array_length(made)=0 then raise exception 'Participant not found'; end if;
  perform private.audit('Made new access codes',jsonb_build_object('count',jsonb_array_length(made)));
  return made;
end $$;

-- ---------------------------------------------------------------- replaced rules
-- Only uploaded people and organisers are members; signing in never adds anyone.
create or replace function private.join_event_impl() returns text
language plpgsql security definer set search_path = '' as $$
declare mem public.event_members;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select * into mem from public.event_members where event_id=private.current_event() and user_id=auth.uid();
  return case mem.status when 'active' then mem.role when 'removed' then 'removed' else 'not_listed' end;
end $$;

-- A participant's institution comes from the upload, never from the browser. Details the event
-- no longer needs are not stored, whatever is sent.
create or replace function private.set_institution() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from public.closed_accounts where user_id=new.id) then return new; end if;
  new.institution := coalesce((select institution from public.participants where user_id=new.id),new.institution);
  new.display_name := btrim(new.display_name);
  if char_length(new.display_name) not between 1 and 40 then raise exception 'Enter a nickname of up to 40 characters'; end if;
  if new.display_name like '%@%' then raise exception 'Please don''t use an email address as your nickname'; end if;
  new.skills := '{}'; new.interests := '{}'; new.bio := ''; new.country := null; new.timezone := 'UTC';
  return new;
end $$;
drop trigger if exists set_institution on public.profiles;
create trigger set_institution before insert or update on public.profiles for each row execute function private.set_institution();

-- Masking also cuts the link between the account and the institution's list.
create or replace function private.forget_number() returns trigger
language plpgsql security definer set search_path = '' as $$
begin delete from public.participants where user_id=new.user_id; return null; end $$;
drop trigger if exists forget_number on public.closed_accounts;
create trigger forget_number after insert on public.closed_accounts for each row execute function private.forget_number();

create or replace function private.organiser_overview_impl() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare ev uuid := private.require_organiser();
begin
  return jsonb_build_object(
    'members', (select coalesce(jsonb_agg(jsonb_build_object('user_id',m.user_id,'number',coalesce(n.number,''),'name',coalesce(p.display_name,''),'institution',coalesce(n.institution,p.institution,''),'role',m.role,'status',m.status,'team_id',t.team_id) order by m.role, n.number_key nulls last, lower(p.display_name)),'[]')
      from public.event_members m left join public.participants n on n.user_id=m.user_id left join public.profiles p on p.id=m.user_id
      left join lateral (select team_id from public.team_members where user_id=m.user_id and active limit 1) t on true where m.event_id=ev),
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
    where key in ('name','team_capacity','starts_at','submission_deadline','institution_sg','institution_eu')));
  s.institution_sg := btrim(coalesce(s.institution_sg,'')); s.institution_eu := btrim(coalesce(s.institution_eu,''));
  if (s.institution_sg,s.institution_eu) is distinct from (old.institution_sg,old.institution_eu) then
    if exists(select 1 from public.participants where event_id=ev and institution<>'') then raise exception 'The institution names can''t change once participants are uploaded'; end if;
    if s.institution_sg !~ '^[A-Za-z]{2,12}$' or s.institution_eu !~ '^[A-Za-z]{2,12}$' then raise exception 'Use a short name of 2 to 12 letters, such as SP. Participant numbers start with it'; end if;
    if upper(s.institution_sg)=upper(s.institution_eu) or 'ORG' in (upper(s.institution_sg),upper(s.institution_eu)) then raise exception 'The two institutions must be different, and neither can be ORG'; end if;
  end if;
  if char_length(btrim(coalesce(s.name,''))) not between 2 and 100 then raise exception 'Event name must be 2 to 100 characters'; end if;
  if s.starts_at>s.submission_deadline then raise exception 'The submission deadline must come last'; end if;
  update public.events set name=btrim(s.name), team_capacity=s.team_capacity, starts_at=s.starts_at, submission_deadline=s.submission_deadline,
    institution_sg=s.institution_sg, institution_eu=s.institution_eu where id=ev;
  perform private.audit('Updated event settings',settings);
end $$;

-- ---------------------------------------------------------------- old accounts
-- Run by the project owner once numbered sign-in works:  select private.delete_email_accounts();
-- Permanently deletes every account that isn't a participant number, teams with no numbered
-- member, and the email addresses kept in invitations and sign-in logs.
create or replace function private.delete_email_accounts() returns text
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.current_event(); gone uuid[]; n_teams integer; heir uuid; t record;
begin
  if not exists(select 1 from public.participants p join public.event_members m on m.user_id=p.user_id where m.role='organiser' and m.status='active') then
    raise exception 'Create a numbered organiser first: select private.make_organiser(''ORG-01'');'; end if;
  -- Masked accounts hold no email address and still own their ideas, so they stay.
  select coalesce(array_agg(u.id),'{}') into gone from auth.users u where not exists(select 1 from public.participants p where p.user_id=u.id) and coalesce(u.email,'') not like 'closed-%@masked.invalid';
  delete from public.teams x where not exists(select 1 from public.team_members m join public.participants p on p.user_id=m.user_id where m.team_id=x.id);
  get diagnostics n_teams = row_count;
  delete from public.ideas where author_id=any(gone);
  delete from public.idea_generations where requested_by=any(gone);
  delete from public.idea_groups where created_by=any(gone);
  delete from public.team_invites where inviter_id=any(gone) or invitee_id=any(gone);
  update public.app_projects set updated_by=null where updated_by=any(gone);
  for t in select distinct m.team_id from public.team_members m where m.user_id=any(gone) loop delete from public.team_members where team_id=t.team_id and user_id=any(gone);
    if not exists(select 1 from public.team_members where team_id=t.team_id and active and role='captain') then
      select user_id into heir from public.team_members where team_id=t.team_id and active order by joined_at,user_id limit 1;
      update public.team_members set role='captain' where team_id=t.team_id and user_id=heir; end if;
  end loop;
  update public.teams x set created_by=(select user_id from public.team_members m where m.team_id=x.id order by (m.role='captain') desc, m.active desc, m.joined_at limit 1) where created_by=any(gone);
  delete from public.event_invites;
  delete from public.audit_log where actor_id=any(gone) or details ? 'name';
  delete from auth.users where id=any(gone);
  -- Supabase's own sign-in history also records addresses. Skipped where it isn't kept in the database.
  if to_regclass('auth.audit_log_entries') is not null and has_table_privilege('auth.audit_log_entries','delete') then execute 'delete from auth.audit_log_entries'; end if;
  return cardinality(gone)||' old accounts and '||n_teams||' old teams deleted';
end $$;

-- ---------------------------------------------------------------- entry points
-- Registration, email rules, self-service teams and random teams are gone.
do $$ declare f record; begin
  for f in select p.oid::regprocedure sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where (n.nspname='public' and p.proname in ('registration_options','create_team','accept_team_invite','request_to_join','withdraw_team_request','answer_team_request','invite_to_team','decline_team_invite','organiser_add_invites','organiser_remove_invite','organiser_random_teams'))
       or (n.nspname='private' and p.proname in ('create_team_impl','accept_team_invite_impl','request_to_join_impl','withdraw_team_request_impl','answer_team_request_impl','invite_to_team_impl','decline_team_invite_impl','organiser_add_invites_impl','organiser_remove_invite_impl','organiser_random_teams_impl','check_team_formation','check_team_has_room','institution_for'))
    order by n.nspname desc loop
    execute format('drop function %s',f.sig);
  end loop;
end $$;
revoke all on public.team_invites, public.team_requests from public, anon, authenticated;
-- Email addresses no longer decide who can join.
alter table public.events drop column if exists institution_sg_domain, drop column if exists institution_eu_domain;

create or replace function public.organiser_upload_participants(entries jsonb) returns jsonb language sql security invoker set search_path='' as $$ select private.organiser_upload_participants_impl($1); $$;
create or replace function public.organiser_new_codes(targets uuid[]) returns jsonb language sql security invoker set search_path='' as $$ select private.organiser_new_codes_impl($1); $$;

revoke all on function private.new_access_code(), private.create_numbered_account(uuid,text,text,text,text), private.reset_access_code(uuid), private.make_organiser(text),
  private.forget_number(), private.set_institution(), private.delete_email_accounts() from public, anon, authenticated;
revoke all on function private.organiser_upload_participants_impl(jsonb), public.organiser_upload_participants(jsonb), private.organiser_new_codes_impl(uuid[]), public.organiser_new_codes(uuid[]) from public, anon;
grant execute on function private.organiser_upload_participants_impl(jsonb), public.organiser_upload_participants(jsonb), private.organiser_new_codes_impl(uuid[]), public.organiser_new_codes(uuid[]) to authenticated;

commit;
