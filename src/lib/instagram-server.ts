import { createHash } from 'node:crypto';
import { createClient as createAdminClient, type SupabaseClient } from '@supabase/supabase-js';
import { DAILY_POSTS } from '@/lib/social-library';

// Posts scheduled pictures to Serendine's Instagram account through Meta's publishing API.
// Settings (Vercel › Environment Variables, Production, as Secrets):
//   INSTAGRAM_USER_ID       the Instagram account's numeric id
//   INSTAGRAM_ACCESS_TOKEN  a long-lived token that may publish to it (renewed weekly by the daily run and kept in the database)
//   INSTAGRAM_GRAPH_HOST    optional: graph.instagram.com (Instagram login, the default) or graph.facebook.com (via a Facebook Page)
//   INSTAGRAM_GRAPH_VERSION optional, default v21.0

export type SocialPost = {
  id: string;
  caption: string;
  image_path: string;
  scheduled_at: string;
  status: string;
};

type Settings = {
  daily_enabled: boolean;
  library_next: number;
  token: string | null;
  token_seed: string | null;
  token_refreshed_at: string | null;
};

const HOST = () => process.env.INSTAGRAM_GRAPH_HOST || 'graph.instagram.com';
const VERSION = () => process.env.INSTAGRAM_GRAPH_VERSION || 'v21.0';
const SITE = () => (process.env.NEXT_PUBLIC_SITE_URL || 'https://serendine.com').replace(/\/$/, '');

export function instagramReady() {
  return Boolean(process.env.INSTAGRAM_USER_ID && process.env.INSTAGRAM_ACCESS_TOKEN);
}

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createAdminClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

async function loadSettings(admin: SupabaseClient): Promise<Settings | null> {
  const { data } = await admin.from('social_settings').select('daily_enabled, library_next, token, token_seed, token_refreshed_at').eq('id', 1).maybeSingle();
  return (data as Settings | null) ?? null;
}

// The token to use: the renewed one in the database, unless a new one has been put in Vercel since.
async function currentToken(admin: SupabaseClient, s: Settings | null) {
  const envToken = process.env.INSTAGRAM_ACCESS_TOKEN ?? '';
  const seed = createHash('sha256').update(envToken).digest('hex');
  if (!s) return envToken; // update 0038 not run yet
  if (s.token_seed !== seed) {
    await admin.from('social_settings').update({ token: null, token_seed: seed, token_refreshed_at: null, updated_at: new Date().toISOString() }).eq('id', 1);
    s.token = null;
    s.token_seed = seed;
    s.token_refreshed_at = null;
    return envToken;
  }
  return s.token || envToken;
}

// Instagram-login tokens last 60 days; renewing once a week keeps them alive indefinitely.
async function renewToken(admin: SupabaseClient, s: Settings | null, token: string) {
  if (!s || HOST() !== 'graph.instagram.com') return token;
  const last = s.token_refreshed_at ? new Date(s.token_refreshed_at).getTime() : 0;
  if (Date.now() - last < 7 * 86400000) return token;
  try {
    const res = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`, { cache: 'no-store' });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; error?: { message?: string } };
    if (!res.ok || !json.access_token) throw new Error(json.error?.message || `Renewal answered ${res.status}`);
    await admin.from('social_settings').update({ token: json.access_token, token_refreshed_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString() }).eq('id', 1);
    return json.access_token;
  } catch (e) {
    await admin.from('social_settings').update({ last_error: `Token renewal: ${e instanceof Error ? e.message : 'failed'}`.slice(0, 500) }).eq('id', 1);
    return token;
  }
}

async function graph(token: string, path: string, params: Record<string, string>, method: 'GET' | 'POST' = 'POST') {
  const body = new URLSearchParams({ ...params, access_token: token });
  const url = `https://${HOST()}/${VERSION()}/${path}`;
  const res = method === 'GET' ? await fetch(`${url}?${body}`, { cache: 'no-store' }) : await fetch(url, { method, body, cache: 'no-store' });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string } };
  if (!res.ok || json.error) throw new Error(json.error?.message || `Instagram answered ${res.status}`);
  return json;
}

async function publishOne(token: string, imageUrl: string, caption: string) {
  const user = process.env.INSTAGRAM_USER_ID as string;
  const container = await graph(token, `${user}/media`, { image_url: imageUrl, caption });
  const creationId = String(container.id);
  // Instagram fetches the picture first; wait until it's ready (usually a few seconds).
  for (let i = 0; i < 10; i++) {
    const st = await graph(token, creationId, { fields: 'status_code' }, 'GET');
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new Error('Instagram could not read the picture');
    await new Promise((r) => setTimeout(r, 2000));
  }
  const published = await graph(token, `${user}/media_publish`, { creation_id: creationId });
  const mediaId = String(published.id);
  let permalink: string | null = null;
  try {
    const info = await graph(token, mediaId, { fields: 'permalink' }, 'GET');
    permalink = typeof info.permalink === 'string' ? info.permalink : null;
  } catch {
    // the post is up; the link is a nice-to-have
  }
  return { mediaId, permalink };
}

function imageUrlFor(admin: SupabaseClient, path: string) {
  if (path.startsWith('/')) return `${SITE()}${path}`; // a picture shipped with the site (daily posts)
  return admin.storage.from('social').getPublicUrl(path).data.publicUrl;
}

async function publishClaimed(admin: SupabaseClient, token: string, onlyId?: string) {
  const { data, error } = await admin.rpc('claim_social_posts', { p_id: onlyId ?? null });
  if (error) throw new Error(error.message);
  const posts = (data as SocialPost[] | null) ?? [];
  const results: { id: string; ok: boolean; problem?: string }[] = [];
  for (const p of posts) {
    try {
      const { mediaId, permalink } = await publishOne(token, imageUrlFor(admin, p.image_path), p.caption);
      await admin.from('social_posts').update({ status: 'posted', media_id: mediaId, permalink, posted_at: new Date().toISOString() }).eq('id', p.id);
      results.push({ id: p.id, ok: true });
    } catch (e) {
      const problem = e instanceof Error ? e.message : 'Posting failed';
      await admin.from('social_posts').update({ status: 'failed', error: problem.slice(0, 500) }).eq('id', p.id);
      results.push({ id: p.id, ok: false, problem });
    }
  }
  return results;
}

function dubaiDay(d: Date) {
  return new Date(d.getTime() + 4 * 3600000).toISOString().slice(0, 10);
}

// On a day with nothing else posted or scheduled, posts the next daily feature post.
async function postDaily(admin: SupabaseClient, s: Settings | null, token: string) {
  if (!s || !s.daily_enabled || DAILY_POSTS.length === 0) return null;
  const today = dubaiDay(new Date());
  const from = new Date(`${today}T00:00:00+04:00`).toISOString();
  const to = new Date(`${today}T23:59:59+04:00`).toISOString();
  const { count: postedToday } = await admin.from('social_posts').select('id', { count: 'exact', head: true }).eq('status', 'posted').gte('posted_at', from).lte('posted_at', to);
  const { count: dueToday } = await admin.from('social_posts').select('id', { count: 'exact', head: true }).in('status', ['scheduled', 'posting']).gte('scheduled_at', from).lte('scheduled_at', to);
  if ((postedToday ?? 0) > 0 || (dueToday ?? 0) > 0) return null;

  const index = ((s.library_next % DAILY_POSTS.length) + DAILY_POSTS.length) % DAILY_POSTS.length;
  const pick = DAILY_POSTS[index];
  const { data: row, error } = await admin
    .from('social_posts')
    .insert({ caption: pick.caption, image_path: pick.image, scheduled_at: new Date().toISOString(), library_index: index, created_by: null })
    .select('id')
    .single();
  if (error || !row) throw new Error(error?.message || 'Could not queue the daily post');
  await admin.from('social_settings').update({ library_next: (index + 1) % DAILY_POSTS.length, updated_at: new Date().toISOString() }).eq('id', 1);
  const results = await publishClaimed(admin, token, (row as { id: string }).id);
  return results[0] ?? null;
}

// The daily run (cron) or one post ("Post now"). Returns a short summary.
export async function publishDuePosts(onlyId?: string) {
  if (!instagramReady()) return { ok: false, problem: 'Instagram is not connected yet' };
  const admin = serviceClient();
  if (!admin) return { ok: false, problem: 'Supabase service key missing' };
  try {
    const s = await loadSettings(admin);
    let token = await currentToken(admin, s);
    if (!onlyId) token = await renewToken(admin, s, token);
    const results = await publishClaimed(admin, token, onlyId);
    const daily = onlyId ? null : await postDaily(admin, s, token);
    if (daily) results.push(daily);
    return { ok: true, posted: results.filter((r) => r.ok).length, results };
  } catch (e) {
    return { ok: false, problem: e instanceof Error ? e.message : 'Posting failed' };
  }
}
