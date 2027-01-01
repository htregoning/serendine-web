import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { instagramReady } from '@/lib/instagram-server';
import StaffSignIn from '../../staff/sign-in';
import SocialPlanner from './social-planner';

export const metadata = { title: 'Instagram posts · Serendine admin' };

export default async function SocialPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return <StaffSignIn />;
  const { data: isAdmin } = await supabase.rpc('is_platform_admin');
  if (!isAdmin) redirect('/admin');
  return <SocialPlanner connected={instagramReady()} />;
}
