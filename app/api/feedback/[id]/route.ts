import { NextRequest } from 'next/server';
import { currentUser, privateJson, requireMember } from '@/lib/auth-server';
import { getDb } from '@/lib/db';
import { createFeedbackStore, feedbackCursor, FeedbackError } from '@/lib/feedback';
import { feedbackBody, feedbackFailure } from '@/lib/feedback-request';

export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id: string }> };
async function idOf(context: Context) { const id = feedbackCursor((await context.params).id); if (!id) throw new FeedbackError('投稿番号を確認してください。'); return id; }
export async function GET(request: NextRequest, context: Context) {
  const denied = await requireMember(request); if (denied) return denied;
  try { return privateJson(createFeedbackStore(getDb()).detail(await idOf(context), feedbackCursor(request.nextUrl.searchParams.get('before')))); }
  catch (error) { return feedbackFailure(error); }
}
export async function PATCH(request: NextRequest, context: Context) {
  const denied = await requireMember(request); if (denied) return denied;
  try {
    const user = await currentUser(); if (!user) return privateJson({ error: 'ログインが必要です' }, 401);
    return privateJson(createFeedbackStore(getDb()).changeStatus(await idOf(context), user.id, await feedbackBody(request)));
  } catch (error) { return feedbackFailure(error); }
}
