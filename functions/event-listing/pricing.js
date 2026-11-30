'use strict';
const DAYS = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
function defaults() {
  return Object.fromEntries(DAYS.map(d => [d, d === 'saturday' ? {stag:1499,couple:1999}
    : ['friday','sunday'].includes(d) ? {stag:999,couple:1499} : {stag:500,couple:999}]));
}
function settings(raw = {}) {
  const result = defaults();
  for (const day of DAYS) {
    const group = day === 'saturday' ? 'sat' : ['friday','sunday'].includes(day) ? 'friSun' : 'monThu';
    const row = raw.dayPrices?.[day] || raw.bmsPrices?.[group];
    if (row && ['stag','couple'].every(k => Number.isInteger(row[k]) && row[k] >= 0 && row[k] <= 100000))
      result[day] = {stag:row.stag,couple:row.couple};
  }
  return result;
}
function forDate(raw, date) {
  const d = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10) !== date) throw new Error('Invalid event date');
  return settings(raw)[DAYS[d.getUTCDay()]];
}
function validate(input) {
  if (!input?.dayPrices) throw new Error('Seven day prices are required');
  for (const day of DAYS) for (const kind of ['stag','couple']) {
    const v = input.dayPrices[day]?.[kind];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100000) throw new Error('Invalid price for ' + day);
  }
  return {dayPrices:settings(input)};
}
module.exports = {DAYS,defaults,settings,forDate,validate};
