-- Serendine: scheduled Instagram posts, posted automatically.
--  • The Serendine admin adds a picture, a caption and a date and time on /admin/social.
--  • Every day at 7pm Dubai time (see vercel.json) the site posts whatever is due to the Instagram account.
--  • Pictures sit in a public 'social' folder, because Instagram has to be able to fetch them.
-- Paste into Supabase › SQL Editor › New query, then Run. Safe to run more than once.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('social', 'social', true, 8388608, array['image/jpeg'])
on conflict (id) do nothing;

drop policy if exists social_admin_write on storage.objects;
create policy social_admin_write on storage.objects for insert to authenticated
  with check (bucket_id = 'social' and is_platform_admin());

drop policy if exists social_admin_update on storage.objects;
create policy social_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'social' and is_platform_admin());

drop policy if exists social_admin_delete on storage.objects;
create policy social_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'social' and is_platform_admin());

create table if not exists social_posts (
  id            uuid primary key default gen_random_uuid(),
  platform      text not null default 'instagram' check (platform in ('instagram')),
  caption       text not null default '' check (char_length(caption) <= 2200),
  image_path    text not null,
  scheduled_at  timestamptz not null,
  status        text not null default 'scheduled' check (status in ('scheduled', 'posting', 'posted', 'failed', 'cancelled')),
  attempts      integer not null default 0,
  error         text,
  media_id      text,
  permalink     text,
  posted_at     timestamptz,
  claimed_at    timestamptz,
  created_by    uuid references auth.users(id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now()
);
create index if not exists social_posts_due on social_posts (status, scheduled_at);
alter table social_posts enable row level security;

drop policy if exists social_posts_admin on social_posts;
create policy social_posts_admin on social_posts for all to authenticated
  using (is_platform_admin()) with check (is_platform_admin());

-- For the daily run (server only): takes the posts that are due, so two runs never post the same one.
-- A post stuck half-way for over 30 minutes is tried again, up to 3 times.
alter table social_posts add column if not exists claimed_at timestamptz;

create or replace function claim_social_posts(p_id uuid default null)
returns setof social_posts language sql security definer set search_path = public as $$
  update social_posts set status = 'posting', attempts = attempts + 1, error = null, claimed_at = now()
  where id in (
    select id from social_posts
    where case
      when p_id is not null then id = p_id and status in ('scheduled', 'failed')              -- "Post now" or "Try again"
      else (status = 'scheduled' and scheduled_at <= now())
           or (status = 'posting' and claimed_at < now() - interval '30 minutes' and attempts < 3)
    end
    order by scheduled_at
    limit 10
    for update skip locked
  )
  returning *;
$$;
revoke execute on function claim_social_posts(uuid) from public, anon, authenticated;
grant execute on function claim_social_posts(uuid) to service_role;
