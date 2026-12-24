import { persistentReviewSettings, verifyPersistentReviewStore } from '@/lib/persistent-review';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export function GET() {
  try {
    if (process.env.SMILE_PERSISTENT_MOUNT_PATH) verifyPersistentReviewStore(persistentReviewSettings(process.env));
    return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ status: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
