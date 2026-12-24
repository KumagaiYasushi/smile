import type { NextRequest } from 'next/server';
import { join } from 'node:path';
import { privateJson, requireMember } from '@/lib/auth-server';
import { createBackupInspector } from '@/lib/backup-status';
import { TaskError } from '@/types/task';
export const runtime = 'nodejs';
const inspector = () => createBackupInspector(process.env.SMILE_DATA_DIR ?? join(process.cwd(), 'data'), process.env.SMILE_VERIFICATION_MODE === '1');
export async function GET(request: NextRequest) {
  const denied = await requireMember(request); if (denied) return denied;
  try { return privateJson(inspector().list()); }
  catch (error) { return privateJson({ error: error instanceof TaskError ? error.message : '保存先を確認できませんでした。' }, error instanceof TaskError ? error.status : 500); }
}
export async function POST(request: NextRequest) {
  const denied = await requireMember(request); if (denied) return denied;
  try {
    const text = await request.text();
    if (text.length > 1024) return privateJson({ error: '確認するコピーの指定が大きすぎます。' }, 400);
    let body: unknown; try { body = JSON.parse(text); } catch { return privateJson({ error: '確認するコピーの指定が不正です。' }, 400); }
    return privateJson(inspector().inspect(body));
  } catch (error) { return privateJson({ error: error instanceof TaskError ? error.message : '読み取り確認を完了できませんでした。' }, error instanceof TaskError ? error.status : 500); }
}
