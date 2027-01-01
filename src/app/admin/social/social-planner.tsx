'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { DAILY_POSTS } from '@/lib/social-library';

type Daily = { daily_enabled: boolean; library_next: number; token_refreshed_at: string | null; last_error: string | null };

type Post = {
  id: string;
  caption: string;
  image_path: string;
  scheduled_at: string;
  status: 'scheduled' | 'posting' | 'posted' | 'failed' | 'cancelled';
  error: string | null;
  permalink: string | null;
  posted_at: string | null;
};

// The launch countdown from the Instagram posts canvas: pick one to fill in the caption and date.
const LAUNCH: { label: string; date: string; caption: string }[] = [
  { label: '13 · This year, say hello', date: '2027-01-05', caption: 'New year, new hello. Serendine is coming to Dubai restaurants this month: scan the code on your table to say hello to another table, order, and collect rewards. 👋 #Dubai #DubaiRestaurants #DubaiNightlife #NewYear' },
  { label: '14 · Loyalty pass', date: '2027-01-08', caption: 'Lost your coffee card again? Your Serendine pass lives on your phone. Show it at the counter, collect stamps and rewards at every Serendine venue. #DubaiCoffee #DubaiCafe #LoyaltyRewards' },
  { label: '15 · For venues', date: '2027-01-12', caption: "Restaurant, bar or café in Dubai? We're choosing our first venues now. First month free, we set it all up: loyalty, table ordering and your own guest list. WhatsApp +971 55 336 4111 or DM us. #DubaiRestaurants #DubaiHospitality #DubaiBusiness" },
  { label: '16 · Group nights out', date: '2027-01-15', caption: "Planning a birthday in 12 WhatsApp groups? Send one link instead. Friends tap I'm in, the venue confirms your table, and bigger groups unlock offers. #DubaiBirthday #DubaiNightsOut #DubaiDining" },
  { label: '17 · Now live', date: '2027-01-19', caption: "We're live at [VENUE NAME]! Look for the Serendine code on your table tonight. #Dubai #[AREA]" },
  { label: '18 · Safety', date: '2027-01-22', caption: "Your night, your rules. Nobody sees you until you switch on, tables stay private until you both agree, and there's a discreet help button that only the manager sees. #DubaiSafe #DubaiNightlife" },
  { label: '19 · 6 days', date: '2027-01-26', caption: '6 days. 1 February, Dubai. Your table is about to get more interesting. #Dubai #ComingSoon' },
  { label: "20 · We're live", date: '2027-02-01', caption: "We're live, Dubai! Scan the Serendine code on your table to meet people, order, collect rewards and plan your next night out. Tag the friends you're bringing. #Dubai #DubaiRestaurants #DubaiNightlife #Serendine" },
];

const STATUS: Record<Post['status'], string> = {
  scheduled: 'Scheduled',
  posting: 'Posting…',
  posted: 'Posted',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function when(iso: string) {
  return new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function tomorrow() {
  const d = new Date(Date.now() + 4 * 3600000 + 86400000);
  return d.toISOString().slice(0, 10);
}

// Instagram takes JPEG only, between 4:5 portrait and 1.91:1 landscape. Converts on this device before upload.
async function toJpeg(file: File): Promise<{ blob: Blob; ratio: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That picture could not be opened'));
      i.src = url;
    });
    const scale = Math.min(1, 1440 / img.naturalWidth);
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser cannot convert pictures');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('The picture could not be converted');
    return { blob, ratio: w / h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function SocialPlanner({ connected }: { connected: boolean }) {
  const [supabase] = useState(() => createClient());
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [date, setDate] = useState(tomorrow);
  const [time, setTime] = useState('19:00');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [daily, setDaily] = useState<Daily | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('social_posts')
      .select('id, caption, image_path, scheduled_at, status, error, permalink, posted_at')
      .order('scheduled_at', { ascending: true });
    if (error) setNote(error.message.includes('social_posts') ? 'Run database update 0037 first.' : error.message);
    setPosts((data as Post[] | null) ?? []);
    const { data: d } = await supabase.rpc('social_daily_settings');
    setDaily(((d as Daily[] | null) ?? [])[0] ?? null);
  }, [supabase]);

  async function setDailyOption(on: boolean | null, next: number | null) {
    const { error } = await supabase.rpc('set_social_daily', { p_on: on, p_next: next });
    if (error) setNote(error.message);
    await load();
  }

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!file) return setPreview(null);
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const imageUrl = (path: string) => supabase.storage.from('social').getPublicUrl(path).data.publicUrl;

  function pickLaunch(label: string) {
    const l = LAUNCH.find((x) => x.label === label);
    if (!l) return;
    setCaption(l.caption);
    setDate(l.date);
    setTime('19:00');
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setNote(null);
    if (!file) return setNote('Choose a picture first.');
    const at = new Date(`${date}T${time}:00+04:00`);
    if (Number.isNaN(at.getTime())) return setNote('Check the date and time.');
    setBusy(true);
    try {
      const { blob, ratio } = await toJpeg(file);
      if (ratio < 0.79 || ratio > 1.92) throw new Error('Instagram needs a picture between 4:5 (portrait) and 1.91:1 (landscape). Square and 1080 × 1350 both work.');
      const path = `${crypto.randomUUID()}.jpg`;
      const up = await supabase.storage.from('social').upload(path, blob, { contentType: 'image/jpeg' });
      if (up.error) throw new Error(up.error.message);
      const ins = await supabase.from('social_posts').insert({ caption: caption.trim(), image_path: path, scheduled_at: at.toISOString() });
      if (ins.error) throw new Error(ins.error.message);
      setFile(null);
      setCaption('');
      setNote(`Scheduled for ${when(at.toISOString())}.`);
      await load();
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Saving did not work.');
    } finally {
      setBusy(false);
    }
  }

  async function postNow(p: Post) {
    setNote(null);
    setBusy(true);
    try {
      const res = await fetch('/api/social', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: p.id }) });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; problem?: string; results?: { ok: boolean; problem?: string }[] };
      const r = json.results?.[0];
      if (!json.ok) setNote(json.problem ?? 'Posting did not work.');
      else if (!r) setNote('That post was already posted or is posting.');
      else setNote(r.ok ? 'Posted to Instagram.' : `Instagram said: ${r.problem}`);
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function cancel(p: Post) {
    await supabase.from('social_posts').update({ status: 'cancelled' }).eq('id', p.id);
    await load();
  }

  async function reschedule(p: Post) {
    await supabase.from('social_posts').update({ status: 'scheduled', error: null, attempts: 0 }).eq('id', p.id);
    await load();
  }

  async function remove(p: Post) {
    if (!window.confirm('Delete this post and its picture?')) return;
    await supabase.from('social_posts').delete().eq('id', p.id);
    await supabase.storage.from('social').remove([p.image_path]);
    await load();
  }

  const upcoming = (posts ?? []).filter((p) => p.status !== 'posted');
  const done = (posts ?? []).filter((p) => p.status === 'posted').reverse();

  return (
    <main className="admin">
      <header className="admin-head">
        <Link href="/admin" className="small">← Admin</Link>
        <h1 className="display grow" style={{ fontSize: 30, margin: 0 }}>Instagram posts</h1>
      </header>

      <div className="card small" role="status">
        {connected
          ? 'Connected. Posts go out automatically at their time, at the daily run at 7pm Dubai time. Post now sends one straight away.'
          : 'Instagram is not connected yet, so nothing will post. You can still schedule posts now; they go out once it is connected.'}
      </div>

      {daily ? (
        <section className="card row" style={{ gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }} aria-label="Daily feature posts">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={DAILY_POSTS[daily.library_next % DAILY_POSTS.length].image} alt="" width={96} height={120} style={{ objectFit: 'cover', borderRadius: 8, flex: 'none' }} />
          <div className="col grow" style={{ gap: 6, minWidth: 220 }}>
            <strong>Daily feature posts: {daily.daily_enabled ? 'on' : 'off'}</strong>
            <span className="small">
              On any day with nothing else posted or scheduled, the 7pm run posts the next of {DAILY_POSTS.length} feature posts, then starts again from the first.
              Next up: number {(daily.library_next % DAILY_POSTS.length) + 1}.
            </span>
            <span className="small">
              {daily.token_refreshed_at ? `Instagram connection last renewed ${when(daily.token_refreshed_at)}; it renews itself every week.` : 'The Instagram connection renews itself every week once it is connected.'}
            </span>
            {daily.last_error && <span className="error small">{daily.last_error}</span>}
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-ghost btn-sm" onClick={() => setDailyOption(!daily.daily_enabled, null)}>{daily.daily_enabled ? 'Turn off' : 'Turn on'}</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setDailyOption(null, (daily.library_next + 1) % DAILY_POSTS.length)}>Skip this one</button>
            </div>
          </div>
        </section>
      ) : (
        posts !== null && <p className="small">Run database update 0038 to switch on the daily feature posts.</p>
      )}

      <div className="admin-two">
        <section className="col" style={{ gap: 12 }} aria-label="Scheduled posts">
          <h2 style={{ margin: 0, fontSize: 18 }}>Coming up</h2>
          {posts === null && <p className="small">Loading…</p>}
          {posts && upcoming.length === 0 && <p className="small">Nothing scheduled yet.</p>}
          {upcoming.map((p) => (
            <div key={p.id} className="card row" style={{ alignItems: 'flex-start', gap: 14 }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={imageUrl(p.image_path)} alt="" width={96} height={120} style={{ objectFit: 'cover', borderRadius: 8, flex: 'none' }} />
              <div className="col grow" style={{ gap: 6, minWidth: 0 }}>
                <strong>{when(p.scheduled_at)} · {STATUS[p.status]}</strong>
                <span className="small" style={{ whiteSpace: 'pre-wrap' }}>{p.caption.length > 160 ? `${p.caption.slice(0, 160)}…` : p.caption || '(no caption)'}</span>
                {p.status === 'failed' && p.error && <span className="error small">{p.error}</span>}
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {(p.status === 'scheduled' || p.status === 'failed') && (
                    <button className="btn btn-ghost btn-sm" disabled={busy || !connected} onClick={() => postNow(p)}>{p.status === 'failed' ? 'Try again now' : 'Post now'}</button>
                  )}
                  {p.status === 'scheduled' && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => cancel(p)}>Cancel</button>}
                  {(p.status === 'cancelled' || p.status === 'failed') && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => reschedule(p)}>Schedule again</button>}
                  {p.status !== 'posting' && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => remove(p)}>Delete</button>}
                </div>
              </div>
            </div>
          ))}

          {done.length > 0 && <h2 style={{ margin: '12px 0 0', fontSize: 18 }}>Posted</h2>}
          {done.map((p) => (
            <div key={p.id} className="card row" style={{ gap: 14 }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={imageUrl(p.image_path)} alt="" width={64} height={80} style={{ objectFit: 'cover', borderRadius: 8, flex: 'none' }} />
              <div className="col grow" style={{ gap: 4, minWidth: 0 }}>
                <strong>{when(p.posted_at ?? p.scheduled_at)}</strong>
                <span className="small">{p.caption.slice(0, 90)}{p.caption.length > 90 ? '…' : ''}</span>
              </div>
              {p.permalink && <a className="btn btn-ghost btn-sm" href={p.permalink} target="_blank" rel="noopener noreferrer">View</a>}
            </div>
          ))}
        </section>

        <form className="card col" style={{ gap: 12 }} onSubmit={save} aria-label="Schedule a post">
          <h2 style={{ margin: 0, fontSize: 18 }}>Schedule a post</h2>
          <label className="col" style={{ gap: 6 }}>
            <span className="label">Start from a launch post (optional)</span>
            <select className="input" defaultValue="" onChange={(e) => pickLaunch(e.target.value)}>
              <option value="">Choose…</option>
              {LAUNCH.map((l) => <option key={l.label} value={l.label}>{l.label}</option>)}
            </select>
          </label>
          <label className="col" style={{ gap: 6 }}>
            <span className="label">Picture (PNG or JPEG, 1080 × 1350 is best)</span>
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {preview && <img src={preview} alt="Preview of the picture" style={{ width: 160, borderRadius: 8 }} />}
          <label className="col" style={{ gap: 6 }}>
            <span className="label">Caption ({caption.length}/2200)</span>
            <textarea className="input" rows={7} maxLength={2200} value={caption} onChange={(e) => setCaption(e.target.value)} style={{ height: 'auto', padding: 12 }} />
          </label>
          <div className="row" style={{ gap: 10 }}>
            <label className="col grow" style={{ gap: 6 }}>
              <span className="label">Date</span>
              <input className="input" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="col grow" style={{ gap: 6 }}>
              <span className="label">Time (Dubai)</span>
              <input className="input" type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
            </label>
          </div>
          <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Schedule'}</button>
          {note && <p className="small" role="status" style={{ margin: 0 }}>{note}</p>}
        </form>
      </div>
    </main>
  );
}
