export const FEEDBACK_KINDS = ['improvement', 'bug', 'question'] as const;
export type FeedbackKind = typeof FEEDBACK_KINDS[number];
export const FEEDBACK_KIND_LABELS: Record<FeedbackKind, string> = { improvement: '改善案', bug: '不具合', question: '質問' };
export const FEEDBACK_STATUSES = ['open', 'working', 'checking', 'done'] as const;
export type FeedbackStatus = typeof FEEDBACK_STATUSES[number];
export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = { open: '未対応', working: '対応中', checking: '確認待ち', done: '完了' };
export type FeedbackItem = {
  id: number; title: string; body: string; screen: string; kind: FeedbackKind; status: FeedbackStatus;
  author_id: number; author_email: string; revision: number; created_at: string; updated_at: string; comment_count: number;
};
export type FeedbackActivity = {
  id: number; item_id: number; author_id: number; author_email: string; kind: 'comment' | 'status';
  body: string; from_status: FeedbackStatus | null; to_status: FeedbackStatus | null; created_at: string;
};
export type FeedbackList = { items: FeedbackItem[]; total: number; next_cursor: number | null };
export type FeedbackDetail = { item: FeedbackItem; activity: FeedbackActivity[]; next_activity_cursor: number | null };
