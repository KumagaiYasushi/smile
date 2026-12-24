import { FeedbackError } from './feedback';
import { privateJson } from './auth-server';

export async function feedbackBody(request: Request): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new FeedbackError('入力形式を確認してください。');
  const limit = 16384;
  if (Number(request.headers.get('content-length') ?? 0) > limit) throw new FeedbackError('入力が長すぎます。', 413);
  const reader = request.body?.getReader(); if (!reader) throw new FeedbackError('入力内容を確認してください。');
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) { const part = await reader.read(); if (part.done) break; length += part.value.length; if (length > limit) throw new FeedbackError('入力が長すぎます。', 413); chunks.push(part.value); }
  } finally { await reader.cancel(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new FeedbackError('入力内容を確認してください。'); }
}
export function feedbackFailure(error: unknown) {
  return error instanceof FeedbackError ? privateJson({ error: error.message }, error.status) : privateJson({ error: '改善リストの処理を完了できませんでした。もう一度お試しください。' }, 500);
}
