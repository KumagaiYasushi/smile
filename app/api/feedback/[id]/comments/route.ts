import { NextRequest } from 'next/server';
import { currentUser, privateJson, requireMember } from '@/lib/auth-server';
import { getDb } from '@/lib/db';
import { createFeedbackStore, feedbackCursor, FeedbackError } from '@/lib/feedback';
import { feedbackBody, feedbackFailure } from '@/lib/feedback-request';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireMember(request); if (denied) return denied;
  try {
    const user = await currentUser(); if (!user) return privateJson({ error: 'ログインが必要です' }, 401);
    const id = feedbackCursor((await params).id); if (!id) throw new FeedbackError('投稿番号を確認してください。');
    return privateJson(createFeedbackStore(getDb()).comment(id, user.id, await feedbackBody(request)), 201);
  } catch (error) { return feedbackFailure(error); }
}
