-- Serendine: a daily Instagram post about one feature, and an Instagram connection that renews itself.
--  • On any day with nothing else posted or scheduled, the 7pm run posts the next feature post in turn.
--  • The Instagram token is renewed every week by the same run, so the connection never runs out.
-- Needs update 0037 first.
-- Paste into Supabase › SQL Editor › New query, then Run. Safe to run more than once.

create table if not exists social_settings (
  id                  integer primary key default 1 check (id = 1),
  daily_enabled       boolean not null default true,
  library_next        integer not null default 0,
  token               text,              -- the renewed Instagram token (server only)
  token_seed          text,              -- fingerprint of the token set in Vercel, to notice a new one
  token_refreshed_at  timestamptz,
  last_error          text,
  updated_at          timestamptz not null default now()
);
insert into social_settings (id) values (1) on conflict (id) do nothing;
alter table social_settings enable row level security;          -- no policies: only the server reads the token

alter table social_posts add column if not exists library_index integer;

-- Admin: the daily settings, without the token itself.
create or replace function social_daily_settings()
returns table (daily_enabled boolean, library_next integer, token_refreshed_at timestamptz, last_error text)
language sql stable security definer set search_path = public as $$
  select s.daily_enabled, s.library_next, s.token_refreshed_at, s.last_error
  from social_settings s where s.id = 1 and is_platform_admin();
$$;
grant execute on function social_daily_settings() to authenticated;

create or replace function set_social_daily(p_on boolean default null, p_next integer default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Admins only'; end if;
  update social_settings
     set daily_enabled = coalesce(p_on, daily_enabled),
         library_next = coalesce(greatest(p_next, 0), library_next),
         updated_at = now()
   where id = 1;
end;
$$;
grant execute on function set_social_daily(boolean, integer) to authenticated;
