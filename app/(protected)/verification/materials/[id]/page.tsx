import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getDb, getSeminarById } from '@/lib/db';
import { createEventMaterialFolderStore } from '@/lib/event-material-folder';
import VerificationMaterialFolder from '@/components/VerificationMaterialFolder';

export default async function VerificationMaterials({ params }: { params: Promise<{ id: string }> }) {
  if (process.env.SMILE_VERIFICATION_MODE !== '1') notFound();
  const { id } = await params;
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) notFound();
  const event = getSeminarById(Number(id));
  if (!event) notFound();
  const folder = createEventMaterialFolderStore(getDb()).read(event.id);
  return <main className="mx-auto max-w-xl space-y-5 p-2">
    <Link href="/verification" className="text-sm text-sky-800 underline">操作検証ページに戻る</Link>
    <div>
      <p className="text-xs font-bold text-sky-700">検証用・講座と資料の連携</p>
      <h1 className="mt-2 text-2xl font-bold">{event.name}</h1>
      <p className="mt-1 text-sm text-slate-600">{event.dates.join('、') || '開催日未定'}</p>
    </div>
    <VerificationMaterialFolder eventId={event.id} initialFolder={folder} />
  </main>;
}
