// Audience-facing copy for the seat-view widget (해요체), plus its seat-pick
// rules. Pure functions so both can be tested without a browser.

// A booking-map pick. While comparing, A (selected) stays and the pick
// becomes B; picking A itself clears B, back to waiting for a B.
export function pickSeat({selected, comparison, comparing}, index) {
  if (comparing && selected !== null) return {selected, comparison: index === selected ? null : index};
  return {selected: index, comparison};
}

// "비교 끝내기" keeps the booking map's current seat: the last published seat
// the host picked (a pick without seat data leaves it unchanged).
export const seatAfterCompare = ({selected, comparison}, hostSeat) => hostSeat ?? comparison ?? selected;

const DIGITS_WITH_FINAL = '013678'; // 영, 일, 삼, 육, 칠, 팔

// Korean particles depend on whether the last syllable ends in a consonant.
export function hasFinalConsonant(word) {
  const last = String(word).trim().at(-1) ?? '';
  const offset = last.charCodeAt(0) - 0xac00;
  if (offset >= 0 && offset <= 11171) return offset % 28 !== 0;
  if (/[0-9]/.test(last)) return DIGITS_WITH_FINAL.includes(last);
  if (/[a-z]/i.test(last)) return 'lmnr'.includes(last.toLowerCase());
  return false;
}

export const withParticle = (word, afterConsonant, afterVowel) =>
  `${word}${hasFinalConsonant(word) ? afterConsonant : afterVowel}`;

export function seatTitle(seat) {
  if (!seat) return '';
  return seat.label.includes(seat.section) ? seat.label : `${seat.section} ${seat.label}`;
}

// One sentence about what blocks the view, from analyzeSightline() output.
// Thresholds are copy choices, not measured comfort levels.
export function describeView(analysis) {
  const ranked = Object.entries(analysis.causes || {}).sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return '가리는 구조물이 없어요.';
  const subject = ranked.length > 1 ? `${ranked[0][0]} 등` : ranked[0][0];
  const blocked = 100 - analysis.visible;
  const amount = blocked <= 20 ? '조금 ' : blocked > 50 ? '많이 ' : '';
  const part = 100 - analysis.lowerVisible > blocked ? '아래쪽' : '일부';
  return `${withParticle(subject, '이', '가')} ${analysis.targetName} ${withParticle(part, '을', '를')} ${amount}가려요.`;
}

// The shown seats as {title, visible, description}: one seat, or A then B.
// resultAnnouncement() is the line a screen reader hears when the result
// changes; sceneLabel() is the 3D view's text alternative.
export function resultAnnouncement(views) {
  if (views.length === 1) return `${views[0].title}, ${views[0].visible}%가 보여요. ${views[0].description}`;
  const [a, b] = views;
  return `A · ${withParticle(a.title, '은', '는')} ${a.visible}%, B · ${withParticle(b.title, '은', '는')} ${b.visible}%가 보여요.`;
}

export function sceneLabel(views) {
  if (views.length === 1) return `${views[0].title} 좌석에서 본 3D 예상 시야. ${views[0].visible}%가 보여요. ${views[0].description} 방향키로 둘러볼 수 있어요.`;
  return `3D 예상 시야. 왼쪽은 A · ${views[0].title}, 오른쪽은 B · ${views[1].title} 좌석에서 본 모습이에요. 방향키로 둘러볼 수 있어요.`;
}

// The audience widget shows the year; the operator studio leaves it out.
export function formatDate(isoDate, {year = true} = {}) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate || '');
  if (!match) return '';
  return `${year ? `${match[1]}년 ` : ''}${Number(match[2])}월 ${Number(match[3])}일`;
}

export function photoMeta(evidence, options) {
  const parts = [`${formatDate(evidence.capturedAt, options)} 촬영`, `눈높이 ${Number(evidence.eyeHeightM.toFixed(2))}m`];
  if (evidence.lens) parts.push(evidence.lens);
  return parts.join(' · ');
}
