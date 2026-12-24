'use client';
import {usePathname} from 'next/navigation';
import {useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';

function MenuIcon({kind}:{kind:'work'|'plan'|'people'|'settings'|'feedback'}) {
  if(kind==='feedback')return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-5 w-5 shrink-0"><path d="M7 18l-4 3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7Z"/><path d="M7 8h10M7 12h7"/></svg>;
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-5 w-5 shrink-0">{kind==='work'?<><rect x="4" y="5" width="16" height="16" rx="3"/><path d="M8 3v4m8-4v4M4 11h16m-11 5h2m3 0h2"/></>:kind==='plan'?<><path d="M9 5H5v16h14V5h-4"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="m8 14 2 2 5-5"/></>:kind==='people'?<><circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3m1-16a3 3 0 0 1 0 6m3 10v-3a6 6 0 0 0-3-5"/></>:<><circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/></>}</svg>;
}

export default function AuthControls({role,verification=false}:{role:'member'|'admin';verification?:boolean}){
  const pathname=usePathname(),root=useRef<HTMLElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const [menu,setMenu]=useState({path:pathname,open:false}),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const open=menu.path===pathname&&menu.open;
  const measureMenu=useCallback(()=>{const node=root.current;if(!node)return;const rect=node.getBoundingClientRect(),viewport=window.visualViewport,height=viewport?viewport.height+viewport.offsetTop:window.innerHeight;const below=height-rect.bottom-16,above=rect.top-16,useAbove=below<180&&above>below;node.dataset.menuSide=useAbove?'above':'below';node.style.setProperty('--system-menu-space',`${Math.max(60,useAbove?above:below)}px`);},[]);
  useEffect(()=>{
    if(!open)return;measureMenu();window.addEventListener('resize',measureMenu);window.visualViewport?.addEventListener('resize',measureMenu);return()=>{window.removeEventListener('resize',measureMenu);window.visualViewport?.removeEventListener('resize',measureMenu);};
  },[open,measureMenu]);
  useEffect(()=>{
    function outside(e:PointerEvent){if(e.target instanceof Node&&!root.current?.contains(e.target))setMenu(value=>value.open?{...value,open:false}:value);}
    function escape(e:KeyboardEvent){if(e.key==='Escape'&&open){setMenu(value=>value.open?{...value,open:false}:value);trigger.current?.focus({preventScroll:true});}}
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[open]);
  async function logout(){setBusy(true);try{const response=await fetch('/api/auth/logout',{method:'POST'});if(!response.ok)throw new Error();window.location.assign('/login');}catch{setError('ログアウトに失敗しました。もう一度お試しください。');setBusy(false);}}
  const groups:{label:string;kind:'work'|'plan'|'people'|'settings';links:string[][]}[]=[
    {label:'日々の運営',kind:'work',links:[['/home','HOME'],['/','イベント一覧'],['/event-status','イベント状況'],['/dashboard','ダッシュボード'],['/my-page','メンバー個人ページ'],['/feedback','改善リスト']]},
    {label:'企画・準備',kind:'plan',links:[['/seminars/new','＋ 新規イベント']]},
    {label:'名簿・会場',kind:'people',links:[['/society-members','講師・サポート名簿'],['/external-lecturers','外部講師リスト'],['/venues','会場台帳']]},
    {label:'連携・管理',kind:'settings',links:[['/mail-history','メール送信履歴'],['/gmail','Gmail連携'],['/calendar','Googleカレンダー連携'],['/settings','システム設定'],['/backups','バックアップの確認'],...(role==='admin'?[['/admin/users','アカウント一覧']]:[]),...(verification?[['/verification','検証ページ']]:[])]},
  ];
  return <aside ref={root} data-app-chrome aria-label="ナビゲーションエリア" className="app-menu group relative min-w-0 self-start rounded-3xl border border-sky-100 bg-white p-3 text-slate-800 lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:overflow-y-auto lg:overscroll-contain">
    <button ref={trigger} type="button" aria-label={open?'システムメニューを閉じる':'システムメニューを開く'} aria-expanded={open} aria-controls="system-menu-panel" onClick={()=>{if(!open)measureMenu();setMenu({path:pathname,open:!open});}} className="flex min-h-12 w-full items-center justify-between gap-3 rounded-2xl bg-sky-50 px-3 py-2 text-left lg:hidden"><span><span className="block font-bold text-sky-950">システムメニュー</span><span className="text-xs text-sky-800">ページの移動はこちら</span></span><span className="shrink-0 rounded-xl border border-sky-200 bg-white px-3 py-2 text-sm font-bold text-sky-800">{open?'閉じる':'開く ☰'}</span></button>
    <div className="hidden px-3 pb-4 pt-2 lg:block"><h2 className="text-lg font-bold text-sky-950">システムメニュー</h2><p className="mt-2 inline-flex rounded-full bg-teal-50 px-3 py-1 text-xs font-bold text-teal-800">{role==='admin'?'管理者':'運営メンバー'}</p></div>
    <div id="system-menu-panel" className={`${open?'block':'hidden'} absolute inset-x-0 top-[calc(100%_+_0.5rem)] z-50 max-h-[min(75dvh,var(--system-menu-space,75dvh))] group-data-[menu-side=above]:bottom-[calc(100%_+_0.5rem)] group-data-[menu-side=above]:top-auto overflow-y-auto overscroll-contain rounded-3xl border border-sky-200 bg-white p-3 shadow-xl lg:static lg:block lg:max-h-none lg:overflow-visible lg:rounded-none lg:border-0 lg:p-0 lg:shadow-none`}>
      <nav aria-label="システムメニュー" className="min-w-0 space-y-4">{groups.map(group=><div key={group.label}>
        <p className="mb-1 px-3 text-xs font-bold tracking-wide text-slate-500">{group.label}</p>
        <div className="grid min-w-0 grid-cols-1 gap-1">{group.links.map(([href,label])=><Link key={href} href={href} aria-current={pathname===href?'page':undefined} onClick={()=>setMenu({path:pathname,open:false})} className={`app-menu-link flex min-h-12 min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-sm [overflow-wrap:anywhere] ${href==='/feedback'?'app-menu-link-feedback':href==='/seminars/new'?'border border-orange-200 bg-orange-50 font-bold text-orange-900 hover:bg-orange-100':pathname===href?'bg-cyan-50 font-bold text-sky-900':'text-slate-700 hover:bg-sky-50'}`}><MenuIcon kind={href==='/feedback'?'feedback':group.kind}/><span>{label}</span></Link>)}</div>
      </div>)}
        <button type="button" onClick={logout} disabled={busy} className="min-h-12 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-left text-sm text-slate-700 hover:bg-slate-100 disabled:opacity-60">ログアウト</button>
      </nav>{error&&<p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    </div>
  </aside>;
}
