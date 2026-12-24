import { notFound, redirect } from 'next/navigation';
import { currentUser } from '@/lib/auth-server';
import { getDb } from '@/lib/db';
import { createFeedbackStore, FeedbackError } from '@/lib/feedback';
import type { FeedbackDetail } from '@/types/feedback';
import FeedbackThread from '@/components/FeedbackThread';

export const dynamic = 'force-dynamic';
export default async function FeedbackDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser(); if (!user) redirect('/login');
  const value = (await params).id;
  if (!/^[1-9]\d{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) notFound();
  let detail: FeedbackDetail;
  try { detail = createFeedbackStore(getDb()).detail(Number(value)); }
  catch (error) { if (error instanceof FeedbackError && error.status === 404) notFound(); throw error; }
  return <FeedbackThread initial={detail} email={user.email} />;
}
