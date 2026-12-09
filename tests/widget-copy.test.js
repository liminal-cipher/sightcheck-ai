import test from 'node:test';
import assert from 'node:assert/strict';
import {hasFinalConsonant, seatTitle, describeView, formatDate, photoMeta, resultAnnouncement, sceneLabel} from '../src/widget-copy.js';

test('particle choice follows the final consonant of Hangul, digits and letters', () => {
  assert.equal(hasFinalConsonant('난간'), true);
  assert.equal(hasFinalConsonant('타워'), false);
  assert.equal(hasFinalConsonant('C3'), true);   // 삼
  assert.equal(hasFinalConsonant('D2'), false);  // 이
  assert.equal(hasFinalConsonant('B'), false);
});

test('seat title adds the section unless the label already contains it', () => {
  assert.equal(seatTitle({section: '1층', label: 'C3'}), '1층 C3');
  assert.equal(seatTitle({section: '1구역', label: '1구역-3'}), '1구역-3');
});

test('view description names the main cause, region and amount', () => {
  const base = {targetName: '무대', visible: 82, lowerVisible: 50};
  assert.equal(describeView({...base, causes: {'2층 난간': 58}}), '2층 난간이 무대 아래쪽을 조금 가려요.');
  assert.equal(describeView({...base, visible: 60, lowerVisible: 60, causes: {'조명 타워': 130}}), '조명 타워가 무대 일부를 가려요.');
  assert.equal(describeView({...base, visible: 30, lowerVisible: 30, causes: {'기둥': 9, '2층 난간': 200}}), '2층 난간 등이 무대 일부를 많이 가려요.');
  assert.equal(describeView({...base, visible: 100, lowerVisible: 100, causes: {}}), '가리는 구조물이 없어요.');
});

test('photo metadata reads as one short line', () => {
  assert.equal(formatDate('2026-11-20'), '2026년 11월 20일');
  assert.equal(photoMeta({capturedAt: '2026-11-20', eyeHeightM: 1.2, lens: '휴대폰 기본 렌즈'}), '2026년 11월 20일 촬영 · 눈높이 1.2m · 휴대폰 기본 렌즈');
  assert.equal(photoMeta({capturedAt: '2026-11-20', eyeHeightM: 1.2, lens: '휴대폰 기본 렌즈'}, {year: false}), '11월 20일 촬영 · 눈높이 1.2m · 휴대폰 기본 렌즈');
});

test('screen-reader line and 3D text alternative name the seats, the share seen and what blocks it', () => {
  const a = {title: '1층 C3', visible: 82, description: '2층 난간이 무대 아래쪽을 조금 가려요.'};
  const b = {title: '2층 D5', visible: 100, description: '가리는 구조물이 없어요.'};
  assert.equal(resultAnnouncement([a]), '1층 C3, 82%가 보여요. 2층 난간이 무대 아래쪽을 조금 가려요.');
  assert.equal(resultAnnouncement([a, b]), 'A · 1층 C3은 82%, B · 2층 D5는 100%가 보여요.');
  assert.equal(sceneLabel([a]), '1층 C3 좌석에서 본 3D 예상 시야. 82%가 보여요. 2층 난간이 무대 아래쪽을 조금 가려요. 방향키로 둘러볼 수 있어요.');
  assert.equal(sceneLabel([a, b]), '3D 예상 시야. 왼쪽은 A · 1층 C3, 오른쪽은 B · 2층 D5 좌석에서 본 모습이에요. 방향키로 둘러볼 수 있어요.');
});
