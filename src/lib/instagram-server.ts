import { createClient as createAdminClient } from '@supabase/supabase-js';

// Posts scheduled pictures to Serendine's Instagram account through Meta's publishing API.
// Settings (Vercel › Environment Variables, Production, as Secrets):
//   INSTAGRAM_USER_ID       the Instagram account's numeric id
//   INSTAGRAM_ACCESS_TOKEN  a long-lived token that may publish to it
//   INSTAGRAM_GRAPH_HOST    optional: graph.instagram.com (Instagram login, the default) or graph.facebook.com (via a Facebook Page)
//   INSTAGRAM_GRAPH_VERSION optional, default v21.0

export type SocialPost = {
  id: string;
  caption: string;
  image_path: string;
  scheduled_at: string;
  status: string;
};

export function instagramReady() {
  return Boolean(process.env.INSTAGRAM_USER_ID && process.env.INSTAGRAM_ACCESS_TOKEN);
}

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createAdminClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

async function graph(path: string, params: Record<string, string>, method: 'GET' | 'POST' = 'POST') {
  const host = process.env.INSTAGRAM_GRAPH_HOST || 'graph.instagram.com';
  const version = process.env.INSTAGRAM_GRAPH_VERSION || 'v21.0';
  const body = new URLSearchParams({ ...params, access_token: process.env.INSTAGRAM_ACCESS_TOKEN ?? '' });
  const url = `https://${host}/${version}/${path}`;
  const res = method === 'GET' ? await fetch(`${url}?${body}`, { cache: 'no-store' }) : await fetch(url, { method, body, cache: 'no-store' });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string } };
  if (!res.ok || json.error) throw new Error(json.error?.message || `Instagram answered ${res.status}`);
  return json;
}

async function publishOne(imageUrl: string, caption: string) {
  const user = process.env.INSTAGRAM_USER_ID as string;
  const container = await graph(`${user}/media`, { image_url: imageUrl, caption });
  const creationId = String(container.id);
  // Instagram fetches the picture first; wait until it's ready (usually a few seconds).
  for (let i = 0; i < 10; i++) {
    const st = await graph(creationId, { fields: 'status_code' }, 'GET');
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new Error('Instagram could not read the picture');
    await new Promise((r) => setTimeout(r, 2000));
  }
  const published = await graph(`${user}/media_publish`, { creation_id: creationId });
  const mediaId = String(published.id);
  let permalink: string | null = null;
  try {
    const info = await graph(mediaId, { fields: 'permalink' }, 'GET');
    permalink = typeof info.permalink === 'string' ? info.permalink : null;
  } catch {
    // the post is up; the link is a nice-to-have
  }
  return { mediaId, permalink };
}

// Posts what is due (or one post, for "Post now"). Returns a short summary.
export async function publishDuePosts(onlyId?: string) {
  if (!instagramReady()) return { ok: false, problem: 'Instagram is not connected yet' };
  const admin = serviceClient();
  if (!admin) return { ok: false, problem: 'Supabase service key missing' };

  const { data, error } = await admin.rpc('claim_social_posts', { p_id: onlyId ?? null });
  if (error) return { ok: false, problem: error.message };
  const posts = (data as SocialPost[] | null) ?? [];

  const results: { id: string; ok: boolean; problem?: string }[] = [];
  for (const p of posts) {
    const imageUrl = admin.storage.from('social').getPublicUrl(p.image_path).data.publicUrl;
    try {
      const { mediaId, permalink } = await publishOne(imageUrl, p.caption);
      await admin.from('social_posts').update({ status: 'posted', media_id: mediaId, permalink, posted_at: new Date().toISOString() }).eq('id', p.id);
      results.push({ id: p.id, ok: true });
    } catch (e) {
      const problem = e instanceof Error ? e.message : 'Posting failed';
      await admin.from('social_posts').update({ status: 'failed', error: problem.slice(0, 500) }).eq('id', p.id);
      results.push({ id: p.id, ok: false, problem });
    }
  }
  return { ok: true, posted: results.filter((r) => r.ok).length, results };
}
