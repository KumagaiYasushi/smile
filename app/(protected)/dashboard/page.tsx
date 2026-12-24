import Link from 'next/link';
import StudyCalendar from '@/components/StudyCalendar';
export default function DashboardPage(){return <div className="space-y-6">
  <div className="rounded-2xl border border-teal-200 bg-teal-50 p-5"><h1 className="text-2xl font-bold text-slate-900">ダッシュボード</h1><p className="mt-2 text-sm text-teal-900">イベント・打ち合わせ・懇親会の予定を確認できます。</p></div>
  <Link href="/" className="inline-flex min-h-11 items-center text-sm text-sky-800 underline">イベント一覧へ</Link>
  <StudyCalendar/>
</div>;}
