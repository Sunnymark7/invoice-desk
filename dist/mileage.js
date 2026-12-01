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

const number = '(?<![\\d.,-])(?<!\\d )(\\d{1,5}(?:\\.\\d{1,3})?)';
const unit = '(?:km(?![a-z]|\\s*/)|公里|千米)(?!每小时)';
const actual = '(?:导航里程|行驶里程|实际(?:行驶|导航)?里程|驾驶里程)';
const distance = new RegExp(number + '\\s*' + unit, 'gi');
const plannedMarkers = /开始导航|发送车机|预计\d{1,2}:\d{2}到达|安排出发时间/;

export function parseMileageText(source, mileageLabelRead = false) {
  const text = String(source || '').normalize('NFKC').replace(/[ \t]+/g, ' ').replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '').replace(/(?<=\d)[·。](?=\d)/g, '.');
  const metresOf = matches => [...new Set(matches.map(match => parseKilometres(match[1])).filter(Boolean))];
  const distances = metresOf([...text.matchAll(distance)]);
  const compact = text.replace(/\s+/g, '');
  if (plannedMarkers.test(compact) && !/再次导航|驾驶时长/.test(compact)) {
    return {kind: 'planned', metres: null};
  }

  // Prefer mileage explicitly attached to its label, including labels printed below values.
  const direct = new RegExp(actual + '[:：]?\\s*' + number + '\\s*' + unit + '|' + number + '\\s*' + unit + '\\s*' + actual, 'gi');
  const statsRow = new RegExp('^[ \\t]*' + number + '\\s*' + unit + '[ \\t]+\\d{1,2}:\\d{2}:\\d{2}[^\\n]*\\n[ \\t]*' + actual, 'gim');
  const labelled = metresOf([...text.matchAll(direct)].map(match => [match[0], match[1] ?? match[2]]).concat([...text.matchAll(statsRow)]));
  const actualContext = mileageLabelRead || hasMileageLabel(compact) || (/驾驶时长/.test(compact) && /再次导航/.test(compact));
  const candidates = labelled.length ? labelled : actualContext ? distances : [];
  const metres = candidates.length === 1 ? candidates[0] : null;
  return {kind: metres ? 'actual' : 'review', metres};
}

export function hasMileageLabel(source) {
  return new RegExp(actual).test(source.replace(/\s+/g, ''));
}
