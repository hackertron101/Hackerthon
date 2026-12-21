-- Close an account by masking the person's display name and email address.
-- Run after organiser.sql. Safe to run more than once.
--
-- The account row stays, so ideas.author_id and every other link are unchanged and
-- each closed account's ideas can still be told apart. The reason is organiser-only.
-- Masked data is pseudonymous, not anonymous: it is still personal data under GDPR.
begin;

do $$ begin
  if not (has_table_privilege('auth.users','update') and has_table_privilege('auth.identities','delete')
      and has_table_privilege('auth.sessions','delete') and has_table_privilege('auth.one_time_tokens','delete')) then
    raise exception 'This role cannot change Supabase accounts. Run this in the Supabase SQL editor.';
  end if;
end $$;

create table if not exists public.closed_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  event_id uuid not null references public.events(id) on delete cascade,
  number integer not null,
  reason text not null check (reason in ('requested','conduct')),
  closed_by uuid references auth.users(id) on delete set null,
  closed_at timestamptz not null default now(),
  unique (event_id,number)
);
alter table public.closed_accounts enable row level security;
revoke all on public.closed_accounts from public, anon, authenticated;

create or replace function private.organiser_mask_account_impl(target uuid, close_reason text) returns text
language plpgsql security definer set search_path = '' as $$
declare ev uuid := private.require_organiser(); mem public.event_members; n integer; label text; old_name text; old_email text;
begin
  if close_reason is null or close_reason not in ('requested','conduct') then raise exception 'Choose why the account is being closed'; end if;
  perform 1 from public.events where id=ev for update; -- one at a time, so numbers stay unique
  select * into mem from public.event_members where event_id=ev and user_id=target for update;
  if mem.user_id is null then raise exception 'Participant not found'; end if;
  if mem.role='organiser' then raise exception 'Organisers cannot be masked here'; end if;
  if mem.status<>'removed' then raise exception 'Remove this person from the event first'; end if;
  if exists(select 1 from public.closed_accounts where user_id=target) then raise exception 'This account is already masked'; end if;

  select coalesce(max(number),0)+1 into n from public.closed_accounts where event_id=ev;
  label := 'Former participant '||n;
  select display_name into old_name from public.profiles where id=target;
  select lower(email) into old_email from auth.users where id=target;
  insert into public.closed_accounts(user_id,event_id,number,reason,closed_by) values(target,ev,n,close_reason,auth.uid());

  update public.profiles set display_name=label where id=target;
  delete from public.event_invites where event_id=ev and email=old_email;
  -- The log stores names, not ids. If someone else has the same name, drop it instead.
  update public.audit_log set details = case when exists(select 1 from public.profiles where display_name=old_name) then details-'name' else jsonb_set(details,'{name}',to_jsonb(label)) end
    where event_id=ev and old_name<>'' and details->>'name'=old_name;

  -- Supabase keeps its own copies of the email and the registration details.
  delete from auth.one_time_tokens where user_id=target;
  delete from auth.sessions where user_id=target;
  delete from auth.identities where user_id=target;
  update auth.users set email='closed-'||target||'@masked.invalid', raw_user_meta_data='{}', email_change='',
    confirmation_token='', recovery_token='', email_change_token_new='', email_change_token_current='' where id=target;

  perform private.audit('Masked an account',jsonb_build_object('name',label));
  return label;
end $$;

-- A masked account has no usable sign-in, so it cannot be restored.
create or replace function private.keep_closed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status='active' and exists(select 1 from public.closed_accounts where user_id=new.user_id) then raise exception 'This account has been masked and cannot be restored'; end if;
  return new;
end $$;
drop trigger if exists keep_closed on public.event_members;
create trigger keep_closed before insert or update on public.event_members for each row execute function private.keep_closed();

-- Which ideas came from which closed account, for organisers only.
create or replace function private.organiser_closed_accounts_impl() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare ev uuid := private.require_organiser();
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('user_id',c.user_id,'reason',c.reason,'closed_at',c.closed_at,
    'ideas',(select coalesce(jsonb_agg(jsonb_build_object('title',i.title,'team',t.name) order by i.created_at,i.id),'[]') from public.ideas i join public.teams t on t.id=i.team_id where i.author_id=c.user_id)) order by c.number),'[]')
    from public.closed_accounts c where c.event_id=ev);
end $$;

create or replace function public.organiser_mask_account(target uuid, close_reason text) returns text language sql security invoker set search_path='' as $$ select private.organiser_mask_account_impl($1,$2); $$;
create or replace function public.organiser_closed_accounts() returns jsonb language sql security invoker set search_path='' as $$ select private.organiser_closed_accounts_impl(); $$;

revoke all on function private.keep_closed() from public, anon, authenticated;
revoke all on function private.organiser_mask_account_impl(uuid,text), public.organiser_mask_account(uuid,text), private.organiser_closed_accounts_impl(), public.organiser_closed_accounts() from public, anon;
grant execute on function private.organiser_mask_account_impl(uuid,text), public.organiser_mask_account(uuid,text), private.organiser_closed_accounts_impl(), public.organiser_closed_accounts() to authenticated;

commit;
