'use client';
import {KANA_LABELS} from '@/types/participant-kana';
import type {KanaGroup} from '@/types/participant-kana';
export default function ParticipantKanaFilter({value,onChange}:{value:KanaGroup;onChange:(value:KanaGroup)=>void}){
  return <section aria-label="読み方の先頭で絞り込み" className="space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3"><h2 className="text-sm font-bold text-sky-950">読み方の先頭で絞り込み</h2><div className="flex flex-wrap gap-2">{Object.entries(KANA_LABELS).map(([key,label])=><button key={key} type="button" aria-pressed={value===key} onClick={()=>onChange(key as KanaGroup)} className={`min-h-11 min-w-11 rounded-lg border px-3 py-2 text-sm font-bold ${value===key?'border-sky-700 bg-sky-700 text-white':'border-sky-200 bg-white text-sky-900'}`}>{label}</button>)}</div><p className="text-xs text-slate-600">登録した読み方で絞ります。濁音・半濁音は同じ行です。既存の方は「読み未登録」から登録できます。</p></section>;
}
