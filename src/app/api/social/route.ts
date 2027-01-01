import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { publishDuePosts } from '@/lib/instagram-server';

export const maxDuration = 60;

// The admin's "Post now" / "Try again" button: posts one scheduled post straight away.
export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: isAdmin } = await supabase.rpc('is_platform_admin');
  if (isAdmin !== true) return NextResponse.json({ ok: false, problem: 'Admins only' }, { status: 403 });
  const { id } = (await request.json().catch(() => ({}))) as { id?: string };
  if (!id) return NextResponse.json({ ok: false, problem: 'Which post?' }, { status: 400 });
  return NextResponse.json(await publishDuePosts(id));
}
