export function getDefaultPrices(dateStr: string): { stagPrice: number, couplePrice: number } | null {
  if (!dateStr) return null;
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (isNaN(d.getTime())) return null;
  const day = d.getDay(); // 0 = Sun, 1 = Mon ... 6 = Sat
  if (day === 6) {
    return { stagPrice: 1499, couplePrice: 1999 };
  }
  if (day === 5 || day === 0) {
    return { stagPrice: 999, couplePrice: 1499 };
  }
  return { stagPrice: 500, couplePrice: 999 };
}

export type PriceState = {
  stagPrice: number | null;
  couplePrice: number | null;
  stagTouched?: boolean;
  coupleTouched?: boolean;
  date: string;
};

export function applyDateEditToPrices<T extends PriceState>(state: T, newDate: string): T {
  const next = { ...state, date: newDate };
  const defaults = getDefaultPrices(newDate);
  if (defaults) {
    if (!next.stagTouched) next.stagPrice = defaults.stagPrice;
    if (!next.coupleTouched) next.couplePrice = defaults.couplePrice;
  }
  return next;
}
