import type { NextRequest } from 'next/server';
import { join } from 'node:path';
import { privateJson, requireMember } from '@/lib/auth-server';
import { createAutomaticBackup } from '@/lib/automatic-backup';
import { createDropboxBackup } from '@/lib/dropbox-backup';
import { TaskError } from '@/types/task';
export const runtime = 'nodejs';
function service() {
  const directory = process.env.SMILE_DATA_DIR ?? join(process.cwd(), 'data');
  const manager = createAutomaticBackup(directory, { enabled: process.env.SMILE_VERIFICATION_MODE === '1' && process.env.SMILE_AUTOMATIC_BACKUP === '1' && process.env.SMILE_VERIFICATION_EPHEMERAL !== '1', backupRoot: process.env.SMILE_REVIEW_BACKUP_ROOT, projectRoot: process.env.SMILE_BACKUP_PROJECT_DIR });
  return createDropboxBackup(directory, { manager, backupRoot: process.env.SMILE_REVIEW_BACKUP_ROOT });
}
function failed(error: unknown) { return privateJson({ error: error instanceof TaskError ? error.message : 'Dropboxの保存状況を確認できませんでした。接続設定を確認してください。' }, error instanceof TaskError ? error.status : 500); }
export async function GET(request: NextRequest) {
  const denied = await requireMember(request); if (denied) return denied;
  try { return privateJson(service().status()); } catch (error) { return failed(error); }
}
export async function POST(request: NextRequest) {
  const denied = await requireMember(request); if (denied) return denied;
  try {
    const text = await request.text(); if (text.length > 256) return privateJson({ error: '指定が大きすぎます。' }, 400);
    let body: Record<string, unknown>; try { body = JSON.parse(text); } catch { return privateJson({ error: '操作の指定が不正です。' }, 400); }
    if (!body || Array.isArray(body) || body.action !== 'save' || Object.keys(body).length !== 1) return privateJson({ error: '操作の指定が不正です。' }, 400);
    if (!service().status().configured) return privateJson({ error: 'Dropboxは未設定です。担当者が接続設定を行ってください。' }, 409);
    return privateJson(await service().sync(true));
  } catch (error) { return failed(error); }
}
