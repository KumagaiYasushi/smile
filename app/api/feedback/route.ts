import { NextRequest } from 'next/server';
import { currentUser, privateJson, requireMember } from '@/lib/auth-server';
import { getDb } from '@/lib/db';
import { createFeedbackStore, feedbackCursor } from '@/lib/feedback';
import { feedbackBody, feedbackFailure } from '@/lib/feedback-request';

export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const denied = await requireMember(request); if (denied) return denied;
  try {
    const query = request.nextUrl.searchParams;
    return privateJson(createFeedbackStore(getDb()).list({ kind: query.get('kind') ?? undefined, status: query.get('status') ?? undefined, before: feedbackCursor(query.get('before')) }));
  } catch (error) { return feedbackFailure(error); }
}
export async function POST(request: NextRequest) {
  const denied = await requireMember(request); if (denied) return denied;
  try {
    const user = await currentUser(); if (!user) return privateJson({ error: 'ログインが必要です' }, 401);
    return privateJson(createFeedbackStore(getDb()).create(user.id, await feedbackBody(request)), 201);
  } catch (error) { return feedbackFailure(error); }
}
