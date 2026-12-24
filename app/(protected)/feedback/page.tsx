import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/auth-server';
import { getDb } from '@/lib/db';
import { createFeedbackStore } from '@/lib/feedback';
import FeedbackBoard from '@/components/FeedbackBoard';

export const dynamic = 'force-dynamic';
export default async function FeedbackPage() {
  const user = await currentUser(); if (!user) redirect('/login');
  return <FeedbackBoard initial={createFeedbackStore(getDb()).list()} email={user.email} />;
}
