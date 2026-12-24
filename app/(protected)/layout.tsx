import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/auth-server';
import AuthControls from '@/components/AuthControls';

export default async function ProtectedLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  if (!user) redirect('/login');
  const verification = process.env.SMILE_VERIFICATION_MODE === '1';
  const ephemeral = process.env.SMILE_VERIFICATION_EPHEMERAL === '1';
  return <>{verification && <p data-app-chrome className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-950">検証用環境です。架空データで操作をお試しください。
    {ephemeral && '一時保存のため、再起動・再配置で編集内容が失われる場合があります。'}</p>}
    <div className="app-shell grid min-w-0 grid-cols-1 items-start gap-5 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-6">
      <AuthControls role={user.role} verification={verification} />
      <div role="region" aria-label="運営ワークスペース" className="app-workspace min-w-0 max-w-full rounded-3xl border border-sky-100 bg-white">
        <div className="app-workspace-content min-w-0 p-4 sm:p-6 lg:p-7">{children}</div>
      </div>
    </div></>;
}
