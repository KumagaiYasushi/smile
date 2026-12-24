import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { authStore, CHALLENGE_COOKIE, SESSION_COOKIE } from '@/lib/auth-server';

const errors: Record<string, string> = {
  credentials: 'メールアドレスまたはパスワードを確認してください',
  mfa: '確認コードが不正、期限切れ、または使用済みです。期限切れの場合はログインからやり直してください',
  retry: '試行回数が上限に達しました。しばらく待って再試行してください',
  unavailable: 'ログイン処理を完了できませんでした。しばらく待って再試行してください',
  format: '入力内容を確認してください',
};
const input = 'mt-1 block w-full rounded-lg border border-slate-300 p-3';

export default async function BasicLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; restart?: string }> }) {
  const query = await searchParams;
  const jar = await cookies();
  const store = authStore();
  if (store.getUser(jar.get(SESSION_COOKIE)?.value)) redirect('/');
  const challenge = query.restart === '1' ? null : store.getChallenge(jar.get(CHALLENGE_COOKIE)?.value);
  const error = query.error && Object.hasOwn(errors, query.error) ? errors[query.error] : '';
  return <section className="max-w-md mx-auto bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
    <h1 className="text-2xl font-bold text-slate-800">{challenge?.stage === 'setup' ? '認証アプリの登録' : challenge ? '本人確認' : 'ログイン'}</h1>
    <p className="text-sm text-slate-600">運営メンバー専用です。</p>
    {error && <p role="alert" className="text-sm text-red-700 bg-red-50 p-3 rounded-lg">{error}</p>}
    {challenge?.stage === 'setup' && <div className="space-y-3 text-sm text-slate-700">
      <p>認証アプリへ以下のセットアップキーを登録し、6桁コードを入力してください。このキーは第三者に共有しないでください。</p>
      <code className="block break-all bg-slate-100 p-3 rounded-lg select-all">{challenge.secret}</code>
    </div>}
    <form action="/api/auth/form" method="post" className="space-y-4">
      <input type="hidden" name="stage" value={challenge ? 'mfa' : 'password'} />
      {challenge ? <label className="block text-sm font-medium">認証アプリの確認コード
        <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required maxLength={6} className={input} />
      </label> : <>
        <label className="block text-sm font-medium">メールアドレス<input name="email" type="email" autoComplete="username" required maxLength={254} className={input} /></label>
        <label className="block text-sm font-medium">パスワード<input name="password" type="password" autoComplete="current-password" required maxLength={128} className={input} /></label>
      </>}
      <button className="w-full rounded-lg bg-sky-800 text-white p-3 font-bold">{challenge ? '確認する' : 'ログイン'}</button>
    </form>
    {challenge && <a href="/login/basic?restart=1" className="text-sm text-sky-700 underline">ログインからやり直す</a>}
  </section>;
}
