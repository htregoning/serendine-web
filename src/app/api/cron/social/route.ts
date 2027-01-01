import { NextResponse } from 'next/server';
import { publishDuePosts } from '@/lib/instagram-server';

export const maxDuration = 60;

// Every day at 7pm Dubai time (see vercel.json) Vercel calls this to post what is due on Instagram.
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  return NextResponse.json(await publishDuePosts());
}
