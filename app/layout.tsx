import type { Metadata } from 'next';
import './globals.css';
import FormValidationFeedback from '@/components/FormValidationFeedback';
import Link from 'next/link';

export const metadata: Metadata = {
  title: '歯周基本治療研究会 セミナー管理',
  description: '歯周基本治療研究会のセミナー企画・運営管理システム',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body className="min-h-screen">
        <FormValidationFeedback/>
        <header data-app-chrome className="app-header">
          <div className="max-w-[1440px] min-w-0 mx-auto px-3 sm:px-6 py-4 flex items-center justify-between">
            <Link href="/" className="flex min-w-0 items-center gap-3 rounded-xl">
              <span aria-hidden="true" className="app-brand-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-7 w-7"><rect x="4" y="5" width="16" height="16" rx="4"/><path d="M8 3v4m8-4v4M4 11h16m-11 5 2 2 4-4"/></svg></span>
              <div>
                <div className="text-xs text-sky-800 font-medium tracking-wider">歯周基本治療研究会</div>
                <div className="text-base font-bold text-slate-900 sm:text-xl">セミナー管理システム</div>
              </div>
            </Link>
          </div>
        </header>
        <main data-app-main className="w-full min-w-0 max-w-[1440px] mx-auto px-3 py-5 sm:px-6 sm:py-6">
          {children}
        </main>
        <footer data-app-chrome className="border-t border-sky-100 mt-12">
          <div className="max-w-[1440px] min-w-0 mx-auto px-3 sm:px-6 py-4 text-center text-xs text-slate-600">
            歯周基本治療研究会 セミナー管理システム
          </div>
        </footer>
      </body>
    </html>
  );
}
