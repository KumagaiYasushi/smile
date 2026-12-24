'use client';

import { useRouter } from 'next/navigation';
import SeminarForm from '@/components/SeminarForm';
import { apiJson } from '@/lib/client-api';
import { SeminarSubmission } from '@/types/seminar';

export default function NewSeminarPage() {
  const router = useRouter();

  const handleSubmit = async (data: SeminarSubmission) => {
    const created = await apiJson('/api/seminars', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
    });
    router.push(`/seminars/${created.id}`);
  };

  return (
    <div>
      <div className="mb-6 rounded-2xl border border-teal-200 bg-teal-50 p-5 sm:p-6">
        <h1 className="text-2xl font-bold text-slate-800">新規セミナー登録</h1>
        <p className="text-slate-500 text-sm mt-1">基本情報を入力し、必要な項目を順に設定してください</p>
      </div>
      <div className="min-w-0">
        <SeminarForm onSubmit={handleSubmit} submitLabel="登録する" />
      </div>
    </div>
  );
}
