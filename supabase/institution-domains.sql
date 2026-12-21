-- Entry by email domain instead of an invite list. Run after organiser.sql, and
-- again if organiser.sql is ever rerun. Safe to run more than once.
--
-- Anyone with a confirmed email address at a partner institution can join, and the
-- address decides their institution. Subdomains count, e.g. students.sp.edu.sg.
-- Organisers are still named with private.make_organiser() and can use any address.
begin;

do $$ begin
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='events' and column_name='institution_sg_domain') then
    alter table public.events add column institution_sg_domain text not null default '' check (institution_sg_domain='' or institution_sg_domain ~ '^([a-z0-9-]+\.)+[a-z]{2,}$');
    alter table public.events add column institution_eu_domain text not null default '' check (institution_eu_domain='' or institution_eu_domain ~ '^([a-z0-9-]+\.)+[a-z]{2,}$');
    -- First run only, so later changes made on the Organiser page are kept.
    update public.profiles p set institution=case when p.institution=e.institution_sg then 'SP' else 'TUAS' end
      from public.events e where e.slug='global-impact-hackathon' and p.institution<>'' and p.institution in (e.institution_sg,e.institution_eu);
    update public.events set institution_sg='SP', institution_sg_domain='sp.edu.sg', institution_eu='TUAS', institution_eu_domain='turkuamk.fi' where slug='global-impact-hackathon';
  end if;
end $$;

-- The partner institution an email address belongs to, or null.
create or replace function private.institution_for(addr text) returns text
language sql stable security definer set search_path = '' as $$
  select i.name from public.events e
    cross join lateral (values (e.institution_sg,e.institution_sg_domain),(e.institution_eu,e.institution_eu_domain)) i(name,domain)
    where e.id=private.current_event() and i.name<>'' and i.domain<>''
      and right('.'||substring(lower(btrim(addr)) from '[^@]+$'), char_length(i.domain)+1)='.'||i.domain and addr like '%_@_%'
    order by char_length(i.domain) desc limit 1;
$$;

create or replace function private.join_event_impl() returns text
language plpgsql security definer set search_path = '' as $$
declare ev public.events; mem public.event_members; addr text; is_org boolean;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select * into ev from public.events where id=private.current_event();
  select * into mem from public.event_members where event_id=ev.id and user_id=auth.uid();
  if mem.status='active' then return mem.role; end if;
  if mem.status='removed' then return 'removed'; end if;
  select lower(email) into addr from auth.users where id=auth.uid() and email_confirmed_at is not null;
  is_org := exists(select 1 from public.event_invites where event_id=ev.id and email=addr and role='organiser');
  if not is_org then
    if ev.status<>'open' then return 'closed'; end if;
    if addr is null or private.institution_for(addr) is null then return 'not_invited'; end if;
  end if;
  insert into public.event_members(event_id,user_id,role) values(ev.id,auth.uid(),case when is_org then 'organiser' else 'participant' end) on conflict do nothing;
  return case when is_org then 'organiser' else 'participant' end;
end $$;

-- A participant's institution always follows their email address.
create or replace function private.set_institution() returns trigger
language plpgsql security definer set search_path = '' as $$
declare found_name text;
begin
  if exists(select 1 from public.event_members where event_id=private.current_event() and user_id=new.id and role='organiser') then return new; end if;
  select private.institution_for(email) into found_name from auth.users where id=new.id;
  new.institution := coalesce(found_name,new.institution);
  return new;
end $$;
drop trigger if exists set_institution on public.profiles;
create trigger set_institution before insert or update on public.profiles for each row execute function private.set_institution();

create or replace function private.organiser_update_event_impl(settings jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.require_organiser(); s public.events; old public.events;
begin
  select * into s from public.events where id=ev for update;
  old := s;
  s := jsonb_populate_record(s, (select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(settings)
    where key in ('name','status','team_capacity','starts_at','team_deadline','submission_deadline','institution_sg','institution_eu','institution_sg_domain','institution_eu_domain')));
  s.institution_sg := btrim(coalesce(s.institution_sg,'')); s.institution_eu := btrim(coalesce(s.institution_eu,''));
  s.institution_sg_domain := ltrim(lower(btrim(coalesce(s.institution_sg_domain,''))),'@'); s.institution_eu_domain := ltrim(lower(btrim(coalesce(s.institution_eu_domain,''))),'@');
  if s.institution_sg='' or s.institution_eu='' or s.institution_sg_domain='' or s.institution_eu_domain='' then raise exception 'Enter a name and email domain for both institutions'; end if;
  if lower(s.institution_sg)=lower(s.institution_eu) or s.institution_sg_domain=s.institution_eu_domain then raise exception 'The two institutions must be different'; end if;
  if s.institution_sg_domain !~ '^([a-z0-9-]+\.)+[a-z]{2,}$' or s.institution_eu_domain !~ '^([a-z0-9-]+\.)+[a-z]{2,}$' then raise exception 'Enter email domains like sp.edu.sg'; end if;
  if char_length(btrim(coalesce(s.name,''))) not between 2 and 100 then raise exception 'Event name must be 2 to 100 characters'; end if;
  if s.starts_at>s.submission_deadline or s.team_deadline>s.submission_deadline then raise exception 'The submission deadline must come last'; end if;
  update public.events set name=btrim(s.name), status=s.status, team_capacity=s.team_capacity,
    starts_at=s.starts_at, team_deadline=s.team_deadline, submission_deadline=s.submission_deadline,
    institution_sg=s.institution_sg, institution_eu=s.institution_eu, institution_sg_domain=s.institution_sg_domain, institution_eu_domain=s.institution_eu_domain where id=ev;
  -- Correcting an institution's name carries over to people already registered under it.
  update public.profiles set institution=case when institution=old.institution_sg then s.institution_sg else s.institution_eu end
    where (institution=old.institution_sg and old.institution_sg not in ('',s.institution_sg))
       or (institution=old.institution_eu and old.institution_eu not in ('',s.institution_eu));
  perform private.audit('Updated event settings',settings);
end $$;

-- What the registration form needs before anyone signs in. Nothing personal.
create or replace function public.registration_options() returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('institutions', to_jsonb(array_remove(array[institution_sg,institution_eu],'')),
    'domains', jsonb_build_array(jsonb_build_object('name',institution_sg,'domain',institution_sg_domain),jsonb_build_object('name',institution_eu,'domain',institution_eu_domain)))
  from public.events where slug='global-impact-hackathon';
$$;

revoke all on function private.institution_for(text), private.set_institution() from public, anon, authenticated;

commit;
