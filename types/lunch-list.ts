import { lunchTargets } from './lunch.ts';
import type { LunchPlan, LunchStatus, LunchTarget } from './lunch.ts';

export type LunchListFilter = { target: LunchTarget | 'ALL'; date: string; status: LunchStatus | 'ALL'; search: string };
export const emptyLunchListFilter = (): LunchListFilter => ({ target: 'ALL', date: 'ALL', status: 'ALL', search: '' });
const searchText = (text: string) => text.normalize('NFKC').toLocaleLowerCase('ja-JP');
export function lunchListDates(plans: LunchPlan[], dates: string[]) {
  return [...new Set([...dates, ...plans.flatMap(plan => plan.date ? [plan.date] : [])])].sort();
}
export function filterLunchList(plans: LunchPlan[], filter: LunchListFilter) {
  const terms = searchText(filter.search).trim().split(/\s+/).filter(Boolean);
  return plans.filter(plan => {
    const text = searchText(`${plan.shop_name} ${plan.menu}`);
    return (filter.target === 'ALL' || lunchTargets(plan).includes(filter.target))
      && (filter.date === 'ALL' || (filter.date === 'UNSET' ? plan.date === null : plan.date === filter.date))
      && (filter.status === 'ALL' || plan.status === filter.status)
      && terms.every(term => text.includes(term));
  }).sort((a, b) => {
    if (a.date !== b.date) {
      if (a.date === null) return 1;
      if (b.date === null) return -1;
      return a.date.localeCompare(b.date);
    }
    return a.id - b.id;
  });
}
