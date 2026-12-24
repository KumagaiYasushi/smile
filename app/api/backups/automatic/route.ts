import type { NextRequest } from 'next/server';
import { join } from 'node:path';
import { privateJson, requireMember } from '@/lib/auth-server';
import { createAutomaticBackup } from '@/lib/automatic-backup';
import { TaskError } from '@/types/task';
export const runtime = 'nodejs';
const manager = () => createAutomaticBackup(process.env.SMILE_DATA_DIR ?? join(process.cwd(), 'data'), {
  enabled: process.env.SMILE_VERIFICATION_MODE === '1' && process.env.SMILE_AUTOMATIC_BACKUP === '1' && process.env.SMILE_VERIFICATION_EPHEMERAL !== '1',
    backupRoot: process.env.SMILE_REVIEW_BACKUP_ROOT, projectRoot: process.env.SMILE_BACKUP_PROJECT_DIR,
    storage: process.env.SMILE_PERSISTENT_MOUNT_PATH ? 'server' : 'local',
});
function failure(error: unknown) {
  return privateJson({ error: error instanceof TaskError ? error.message : '自動保存先を確認できませんでした。空き容量・権限と設定を確認してください。' }, error instanceof TaskError ? error.status : 500);
}
export async function GET(request: NextRequest) {
  const denied = await requireMember(request); if (denied) return denied;
  try { return privateJson(manager().status()); } catch (error) { return failure(error); }
}
export async function POST(request: NextRequest) {
  const denied = await requireMember(request); if (denied) return denied;
  try {
    const text = await request.text();
    if (text.length > 1024) return privateJson({ error: '指定が大きすぎます。' }, 400);
    let body: Record<string, unknown>;
    try { body = JSON.parse(text); if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error(); }
    catch { return privateJson({ error: '操作の指定が不正です。' }, 400); }
    if (body.action === 'save' && Object.keys(body).length === 1) return privateJson(await manager().save('manual'));
    if (body.action === 'verify' && Object.keys(body).every(key => ['action', 'id', 'version'].includes(key))) return privateJson(await manager().verify({ id: body.id, version: body.version }));
    return privateJson({ error: '操作の指定が不正です。' }, 400);
  } catch (error) { return failure(error); }
}
