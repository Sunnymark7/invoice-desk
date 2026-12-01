export const mileageRates = Object.freeze({fuel: 100, electric: 50}); // cents per kilometre

export function parseKilometres(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,5}(?:\.\d{1,3})?$/.test(text) || Number(text) <= 0) return null;
  return Math.round(Number(text) * 1000);
}

export function mileageCents(metres, vehicle) {
  const rate = mileageRates[vehicle];
  return Number.isInteger(metres) && metres > 0 && (vehicle === 'fuel' || vehicle === 'electric')
    ? Math.floor((metres * rate + 500) / 1000) : null;
}

const number = '(?<![\\d.,-])(\\d{1,5}(?:\\.\\d{1,3})?)';
const tripNumber = '(?<!\\d )' + number;
const unit = '(?:km(?![a-z]|\\s*/)|公里|千米)(?!每小时)';
const actual = '(?:导航里程|行驶里程|实际(?:行驶|导航)?里程|驾驶里程)';
const distance = new RegExp(tripNumber + '\\s*' + unit, 'gi');
const navigationPlan = /开始导航|发送车机|安排出发时间|路线规划/;

export function parseMileageText(source, mileageLabelRead = false) {
  const text = String(source || '').normalize('NFKC').replace(/[ \t]+/g, ' ').replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '').replace(/(?<=\d)[·。](?=\d)/g, '.');
  const metresOf = matches => [...new Set(matches.map(match => parseKilometres(match[1])).filter(Boolean))];
  const distances = metresOf([...text.matchAll(distance)]);
  const compact = text.replace(/\s+/g, '');
  if (!mileageLabelRead && /电子发票|发票号码|铁路电子客票|航空运输电子客票/.test(compact)) return {kind:'review', metres:null};
  if (navigationPlan.test(compact) && !/再次导航|驾驶时长/.test(compact)) {
    const routeDistances = new RegExp(number + '\\s*' + unit, 'gi');
    const estimates = metresOf([...text.matchAll(routeDistances)]);
    return {kind: 'planned', metres: estimates.length === 1 ? estimates[0] : null, estimates};
  }

  // Prefer mileage explicitly attached to its label, including labels printed below values.
  const direct = new RegExp(actual + '[:：]?\\s*' + tripNumber + '\\s*' + unit + '|' + tripNumber + '\\s*' + unit + '\\s*' + actual, 'gi');
  const statsRow = new RegExp('^[ \\t]*' + tripNumber + '\\s*' + unit + '[ \\t]+\\d{1,2}:\\d{2}:\\d{2}[^\\n]*\\n[ \\t]*' + actual, 'gim');
  const labelled = metresOf([...text.matchAll(direct)].map(match => [match[0], match[1] ?? match[2]]).concat([...text.matchAll(statsRow)]));
  const actualContext = mileageLabelRead || hasMileageLabel(compact) || (/驾驶时长/.test(compact) && /再次导航/.test(compact));
  const candidates = labelled.length ? labelled : actualContext ? distances : [];
  const metres = candidates.length === 1 ? candidates[0] : null;
  return {kind: metres ? 'actual' : 'review', metres};
}

export function hasMileageLabel(source) {
  return new RegExp(actual).test(source.replace(/\s+/g, ''));
}

export const isMileageRecord = record => record?.category === '因公驾车' && Boolean(record.mileage);

export function mileageFields(mileage, reviewed) {
  const cents = mileageCents(mileage.metres, mileage.vehicle);
  const included = cents !== null && (mileage.kind !== 'planned' || reviewed);
  let reviewReason = '';
  if (!reviewed && mileage.kind === 'planned') reviewReason = '路线规划 · 请核对采用的里程后确认计入';
  else if (!mileage.metres) reviewReason = '请对照原图填写行程里程';
  else if (cents === null) reviewReason = '请选择车型计算补贴';
  return {mileage, amount: included ? cents / 100 : null, included, status: included ? 'ready' : 'review', confirmed: included && reviewed, reviewReason};
}
