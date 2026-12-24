import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { requireMember, privateJson } from '@/lib/auth-server';
import { saveEventCapacity } from '@/lib/event-capacity';
import { parseId, TaskError } from '@/types/task';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireMember(request); if (denied) return denied;
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'capacity')) {
      throw new TaskError('定員だけを指定してください');
    }
    const { id } = await params;
    return privateJson(saveEventCapacity(getDb(), parseId(id), body.capacity));
  } catch (error) {
    if (error instanceof TaskError) return privateJson({ error: error.message }, error.status);
    if (error instanceof SyntaxError) return privateJson({ error: '入力形式が不正です' }, 400);
    return privateJson({ error: '定員を保存できませんでした' }, 500);
  }
}
