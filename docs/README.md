# 시야체크 문서 목차

실제 구현 범위와 실행 방법은 [프로젝트 README](../README.md)를 기준으로 확인하세요. 이 폴더의 문서는 "지금 유효한 문서", "설계 검토 기록", "공모전 당시 기록"으로 나뉩니다. 기록 문서는 당시 판단을 남긴 것이며 현재 구현과 다를 수 있습니다.

## 지금 유효한 문서

| 문서 | 내용 | 기준 |
| --- | --- | --- |
| [입력 자료와 변환 API](technical/input-conversion-api.md) | 변환에 필요한 입력, API 계약, 오류 응답 | 2026-10-26 코드와 대조 |
| [시연 순서](technical/demo-walkthrough.md) | 운영자 게시 절차와 3분 시연 | 표본 수치는 2026-10-01 확인 |
| [검증 기록](technical/verification-log.md) | 날짜별 테스트·빌드·화면 확인 기록 | 최신 기록 2026-11-28 |
| [좌석 배치도 판독 실험 보고서](../experiments/seatmap-pdf/experiment-report.md) | 실험 과정, 결과, 한계 | 2026-11-27 |
| [좌석 배치도 판독 실험 가이드](../experiments/seatmap-pdf/experiment-guide.md) | 실험 명령과 도구 동작(영문) | 2026-11-27 |
| [VLM 연결 실험 보고서](../experiments/vlm-spike/experiment-report.md) | 저장된 VLM 결과를 변환 API에 연결한 실험 | 2026-10-01 실행 |

좌석 배치도 판독 실험은 이 폴더가 아니라 `experiments/seatmap-pdf/`에 있습니다. 실제 공연장 배치도에서 좌석의 구역·행·번호를 뽑는 실험이며 제품에는 연결하지 않았습니다. 이 실험의 모델 판독 단계는 배치도 이미지를 Anthropic API로 보냅니다.

## 설계 검토 기록

구현 전후의 설계 판단입니다. 성능 실적이 아닙니다.

| 문서 | 내용 | 작성 |
| --- | --- | --- |
| [기술 선택과 실증 계획](technical/technology-validation-plan.md) | 오픈소스 후보 비교, 검수 파이프라인, 실증 계획 | 2026-10-01, 일부 2026-10-26 코드 기준 |
| [권장 3D 구성](technical/recommended-3d-architecture.md) | 공유 모델, 좌석별 카메라, 화질·정확도·운영비·모바일 설계 | 2026-09-30 |

## 공모전 당시 기록

공모전 제출 기획안과 그 준비 자료입니다(접수 마감 2026.10.02). **제출안은 2026.10.01 개정본**입니다. 이후 개발과는 별개의 기록이며 내용을 고치지 않습니다.

| 자료 | 내용 |
| --- | --- |
| [기획안 개정본](proposals/proposal-revised.md) / [Word](proposals/proposal-revised.docx) / [PDF](proposals/proposal-revised.pdf) | 2026.10.01 개정 제출안 |
| [제출용 기획안 Markdown](proposals/proposal-submission.md) / [PDF](proposals/proposal-submission.pdf) / [Word](proposals/proposal-submission.docx) | 개요, 차별성, 실현 가능성, BM, 기대 효과, 윤리·안전 |
| [기술·UX·BM 검토 노트](technical/technology-ux-business-review.md) | 기술 비교와 타깃·사업모델 검토, 심사 관점 점검 |
| [참고 URL 메모](research/reference-links.md) | 문제·정책 근거와 기술 게시글 확인 기록 |
| [초기 아이디어 기획](research/initial-idea.md) | 아이디어 발전 과정의 초기 기록 |
| [예약 UX 개념도](images/booking-ux-concept.png) | 예약 전 좌석 비교 흐름의 가상 데이터 시안 |

개정 제출안: 출처와 AI 활용 표시를 포함해 A4 3쪽. 본문 12pt, 줄 간격은 12pt 기준 160%(고정 19.2pt)입니다. Word에서 PDF로 출력하고 세 페이지의 잘림·그림·본문을 확인했습니다. 권장 서식의 '160%'와 Word의 글꼴 메트릭 배수 간 차이를 피하기 위해 고정 간격을 사용했습니다.

기획안에는 PaddleOCR·SAM 2, AI 문의 답변, 서버 이미지 캐시 등 후속 기능도 포함됩니다. 제품의 AI 기능은 **Tesseract.js 기반 영문·숫자 OCR**입니다. 변환 API는 검토한 축척 도면 좌표와 실측 높이·구조물로 1~300석 모델을 구성합니다. 원근 사진 복원은 구현 범위가 아닙니다. 기획상의 기능을 모두 구현했다는 의미는 아닙니다.

공연장·예매 플랫폼과의 협업은 제안 단계입니다. 실제 제휴, 현장 시야 정확도, 매출·문의 감소 효과를 검증한 자료는 아닙니다.

디자인 작업 링크: [Figma](https://www.figma.com/design/Z9Q0pOhlydm2IBQnzg1sJw/26-%EC%96%B4%EB%8F%84-ai-%EA%B3%B5%EB%AA%A8%EC%A0%84?node-id=1-10).

## 문서 작성 규칙

- **숫자의 원본은 한 곳입니다.** 실험 숫자는 실험 보고서에, 앱의 검증 결과는 검증 기록에 적습니다. README에는 요약과 링크만 둡니다.
- **날짜가 붙은 확인 결과와 변경 이력은 검증 기록에 추가합니다.** README에는 지금 상태만 적고 "언제 무엇을 바꿨다" 같은 문장은 쓰지 않습니다. 날짜는 마지막 검토 날짜 하나만 둡니다.
- **기록 문서는 고쳐 쓰지 않습니다.** 설계 검토 기록과 공모전 당시 기록은 당시 내용을 유지하고, 달라진 사실은 지금 유효한 문서에 적습니다.
- **측정하지 않은 것은 "측정하지 않음"이라고 적습니다.** 계획·구현·테스트·실제 운영을 구분합니다.
- **약어는 처음 나올 때 한 번 괄호로 풀어 씁니다.** 이 프로젝트에서만 쓰는 말(공연 배치, 현장 대조, 블라인드 등)은 처음 나올 때 뜻을 적습니다.
- 새 문서는 위 세 분류 중 하나에 넣고 이 목차에 한 줄을 추가합니다.

## 폴더와 파일 이름

문서는 `docs/proposals/`(기획안), `docs/technical/`(기술·UX), `docs/research/`(아이디어·참고 자료), `docs/images/`(문서용 이미지)로 분류합니다. 영상 프로젝트는 `media/promo-video/`와 `media/hyperframes-video/`에 있습니다. 파일명은 영어 소문자 `kebab-case`를 기본으로 하되, 도구가 인식하는 문서·설정 이름과 외부 자산명은 유지합니다. 이전 경로와 파일 해시는 [이동 기록](file-migration.json)에 남겼습니다.
