import type { NextRequest } from 'next/server';
import { requireMember, privateJson } from '@/lib/auth-server';
import { getDb } from '@/lib/db';
import { createEventMaterialFolderStore } from '@/lib/event-material-folder';
import { parseId, TaskError } from '@/types/task';

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (process.env.SMILE_VERIFICATION_MODE !== '1') return privateJson({ error: '検証環境でのみ利用できます' }, 404);
  const denied = await requireMember(request);
  if (denied) return denied;
  try {
    const id = parseId((await params).id);
    const input = await request.json();
    return privateJson(createEventMaterialFolderStore(getDb()).bind(id, input));
  } catch (error) {
    if (error instanceof TaskError) return privateJson({ error: error.message }, error.status);
    if (error instanceof SyntaxError) return privateJson({ error: '入力形式を確認してください' }, 400);
    return privateJson({ error: '資料フォルダを保存できませんでした' }, 500);
  }
}
