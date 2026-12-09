# 인수인계 안내

> 이 저장소를 처음 넘겨받는 사람이 무엇이 되고 무엇이 안 되는지, 어디서부터 보면 되는지 정리한 안내.
>
> 안내 문서 · 2026-12-09 기준 · [문서 목차](README.md)

자세한 내용은 링크한 문서에 있습니다. 이 문서는 길을 알려 주는 용도이며, 숫자의 원본은 [검증 기록](technical/verification-log.md)과 [실험 보고서](../experiments/seatmap-pdf/experiment-report.md)입니다.

## 1. 한눈에 보기

지금 동작하는 것:

- **운영 스튜디오**(`/operator.html`): 공연장과 공연을 01 공간 → 02 배치 → 03 대조 → 04 게시 네 단계로 다루고 서버에 저장합니다. 두 사람이 같은 공연을 고치면 나중 저장을 거절합니다.
- **관객 위젯**(`/viewer.html`): 게시한 공연에서 좌석을 고르면 그 자리의 3D 시야와 가리지 않은 비율을 보여 주고, 두 좌석을 A·B로 비교합니다.
- **예매 화면에 넣기**: 게시하면 iframe 코드가 나옵니다. 가상 예매 화면(`/integration.html`)이 그 코드를 넣은 예시입니다.
- **서버**: Node 서버 하나가 화면 파일, 계산 API, 운영 데이터를 맡습니다. 데이터는 폴더 하나(`data/`)의 파일로 저장합니다.
- **초기 시제품**(`/index.html`): 20석 가상 공연장에서 좌석 비교, 도면 변환(1~300석), 브라우저 안 OCR을 해 봅니다.
- **좌석 배치도 판독 실험**(`experiments/seatmap-pdf/`): 공연장 좌석 배치도에서 구역·행·번호를 뽑는 실험입니다. 앱과 연결하지 않았습니다.

이것은 아닙니다:

- 가상 예시 데이터로 돌리는 시제품입니다. 배포하지 않았고, 실제 공연장·공연·예매 재고는 없습니다.
- 실제 공연장 도면, 사람이 적은 정답, 판독 결과는 Git에 없습니다.
- 로그인은 관리자 토큰 하나뿐입니다. 사용자 계정, 권한 구분, 고객사별 데이터 분리는 없습니다.
- 데이터베이스가 아니라 서버 PC의 파일 저장소입니다.

## 2. 처음 실행하기

Node.js 22.12 이상이 필요합니다. 아래는 깨끗한 clone에서 Windows PowerShell로 확인한 순서입니다. 각 명령의 설명은 [README의 실행 방법](../README.md#실행-방법)에 있습니다.

```powershell
git clone https://github.com/liminal-cipher/sightcheck-ai.git
cd sightcheck-ai
npm install --package-lock=false   # added 30 packages
npm run build                      # "✓ built in …"이 두 번
npm test                           # ℹ pass 68, ℹ fail 0
npm run demo                       # "가상 뮤지컬·영화관·경기장 예시를 서버 저장소에 추가했습니다."
npm start                          # 시야체크: http://127.0.0.1:4173/operator.html
```

- 브라우저로 `http://127.0.0.1:4173/operator.html`을 열면 "가상 도입 시연 공간 / 뮤지컬 · 가상 배치"가 열립니다. 04 게시 단계의 **예매 화면 예시 열어 보기**로 예매 화면과 위젯을 봅니다.
- 서버는 Ctrl+C로 끕니다.
- Windows에서 빌드한 뒤 `git status`에 `public/licenses/`의 파일 다섯 개가 바뀐 것으로 나오면 `git restore -- public/licenses`로 되돌립니다(줄 끝 문자만 다릅니다).
- 연습할 때는 `$env:SIGHTCHECK_DATA_DIR`에 임시 폴더를 적으면 저장소의 `data/`를 건드리지 않습니다.

화면을 하나씩 따라가려면 [시연 순서](technical/demo-walkthrough.md)를 보세요.

## 3. 어디에 무엇이 있나

| 폴더 | 내용 |
| --- | --- |
| `src/` | 브라우저 코드. 운영 스튜디오, 관객 위젯, 예매 화면 예시, 초기 시제품, 3D 화면, 계산 |
| `server/` | API(`api.mjs`)와 파일 저장소(`repository.mjs`) |
| `scripts/` | 서버 실행(`serve.mjs`), 가상 예시 만들기(`create-demo.mjs`), 화면 점검(`ui-check.mjs`) |
| `tests/` | `npm test`의 테스트 |
| `public/` | 그대로 내보내는 파일. 위젯을 붙이는 스크립트(`sightcheck-embed.js`), 예시 도면, 라이선스 |
| `docs/` | 문서. 처음에는 `technical/`만 보면 됩니다 |
| `experiments/` | 좌석 배치도 판독 실험(Python), VLM 연결 실험 |
| `media/` | 홍보 영상 프로젝트. 앱과 무관합니다 |

먼저 읽을 파일:

1. [README](../README.md): 무엇을 만들었고 어떻게 실행하는지
2. [시연 순서](technical/demo-walkthrough.md): 화면별로 무엇을 누르면 무엇이 나오는지
3. [입력 자료와 HTTP API](technical/input-conversion-api.md): 모델 형식, API 경로, 인증, 오류 코드, 저장 방식
4. `src/model.js`: 모델 검증과 가림 계산(광선이 설치물 상자에 막히는지)
5. `src/operator.js`와 `server/api.mjs`: 운영 스튜디오와, 그 화면이 부르는 API
6. [실험 보고서](../experiments/seatmap-pdf/experiment-report.md)의 "한눈에 보기"와 "현재 한계와 다음 할 일"

## 4. 확인하는 방법

| 명령 | 2026-12-09에 본 결과 | 확인하는 것 |
| --- | --- | --- |
| `npm test` | 68개 통과 | 모델 검증과 가림 계산, 도면 변환, 3D 장면 구성, API·인증·파일 저장소(동시 수정, 손상 대비), 서버 실행, 원본 도면 그림, 위젯 문구와 좌석 선택, VLM 연결 어댑터 |
| `npm run build` 뒤 `npm run test:ui` | 49단계 통과(위젯 6, WebGL 없음 1, 운영 스튜디오 1280×720 13, 1440×900 26, 오류 안내 3) | 헤드리스 Chrome으로 실제 화면을 누르며 확인. 자기 임시 폴더와 빈 포트를 써서 `data/`를 건드리지 않습니다 |
| Python `unittest discover` | 176개 통과(Python 3.13, 새 가상 환경) | 좌석 배치도 실험 코드. 합성 입력만 쓰므로 원본 도면이 없어도 됩니다 |

Python 테스트의 설치와 명령은 [README의 실험 실행](../README.md#실험-실행)에 있습니다. 사람이 화면을 보고 판단하는 검토는 위 숫자에 들어 있지 않습니다.

## 5. 아직 안 된 것과 알려진 한계

시야 계산:

- 보여 주는 시야와 비율은 도면 치수로 만든 가상 공간의 추정입니다. 앞사람과 공연 중 연출 변화는 넣지 않았고, 구조물은 속이 찬 상자로 단순화합니다. 실제 공연장에서 정확도를 잰 적은 없습니다.
- 현장 대조의 "사진과 일치"는 운영자가 남긴 기록이며 자동으로 정확도를 인증한 것이 아닙니다.
- 운영 스튜디오의 무대 크기 칸(폭·깊이·바닥)은 가림 계산에도 관객 위젯의 3D 화면에도 쓰이지 않고, 바꿔도 게시가 멈추지 않습니다([검증 기록](technical/verification-log.md) 2026-12-09 저녁).
- WebGL이 없는 브라우저에는 3D 대신 계산 결과만 보여 줍니다. 서버에서 만든 정지 이미지로 대신하는 기능은 없습니다.

성능과 운영:

- 5,000석 모델을 실제 GPU나 모바일 기기에서 잰 적이 없습니다. 기록에는 draw call 수와 소프트웨어 렌더링에서 잰 프레임 시간만 있습니다.
- 현장 사진과 원본 도면 그림은 서버 PC의 데이터 폴더(`data/assets/`)에, 나머지는 `data/state.json` 하나에 있습니다. 마지막 정상본(`state.json.bak`) 말고는 백업이 없고, 서버 여러 대로 나눠 운영하는 구조도 아닙니다.
- 토큰 모드를 HTTPS 프록시 뒤에서 운영해 본 적은 없습니다.
- 설치된 Vite 8.3.1에는 개발 서버(`npm run dev`) 관련 보안 권고가 있어 `npm install`이 "1 high severity vulnerability"를 알립니다. 8.4.2 이상으로 올려야 합니다.
- 저장소 자체의 라이선스 파일이 없습니다. 쓴 오픈소스의 라이선스는 `public/licenses/`에 있습니다. 실험에 쓰는 PyMuPDF는 AGPL이라 상용 제품에 넣기 전에 검토가 필요합니다.

디자인 파일(Figma)과 다른 점(구현은 맞게 동작하지만 디자인 파일에 반영하지 않았습니다):

- 운영 스튜디오 오른쪽 입력 영역이 360px가 아니라 380px입니다. 9글자 숫자가 잘리지 않게 넓혔습니다.
- 디자인에 있는 "게시 끝남" 상태는 이를 뒷받침하는 데이터가 없어 구현하지 않았습니다.
- 원본 도면 보기: **크게 보기**는 원본 도면 보기에만 있고, **지우기**는 확인 창을 한 번 거칩니다.
- 03 대조에서 디자인의 확인란(사진을 관객에게 보여 줄지)은 바꿀 수 없는 안내 문장입니다. 사진을 올릴 때 정하며, 나중에 바꾸는 API가 없기 때문입니다.
- 가상 예매 화면은 노트북 화면에 스크롤 없이 들어가도록 결제 상자를 좌석도 아래에 두었습니다.
- 사람이 화면을 보고 디자인과 대조하는 검토는 아직 하지 않았습니다.

좌석 배치도 판독 실험:

- 극장 2·3의 750칸에서 로컬 OCR과 Claude Sonnet의 판독이 모두 같았다는 것은 **일치**이지 **정확도**가 아닙니다. 정확도의 근거는 사람이 답을 보지 않고 적은 블라인드 정답 70개뿐이며, 모두 맞혀도 말할 수 있는 것은 "약 96% 이상"까지입니다. 새 블라인드 표본에 사람이 정답을 적기 전까지는 더 말할 수 없습니다.
- OP석 40칸은 그 칸을 보면서 만든 규칙의 결과입니다. 휠체어 영역 8개는 전체 판독과 검사에서 빠져 있습니다.
- 두 번째 공연장(국립극장 달오름)은 좌석 512개의 위치까지만 찾았고, 좌석 ID는 평가하지 않았습니다. 국립극장 도면을 Claude API로 읽는 실험은 계획만 커밋해 고정했고, 결과는 보고서에 아직 없습니다.

## 6. 다음에 하면 좋은 일

위에서부터 먼저 하면 좋은 순서입니다.

1. Vite를 8.4.2 이상으로 올리고 `npm test`·`npm run test:ui`를 다시 돌리기 (`package.json`, `pnpm-lock.yaml`)
2. 사람이 화면을 보고 검토하고, 위 차이를 디자인 파일에 반영하기 ([시연 순서](technical/demo-walkthrough.md), [문서 목차](README.md)의 Figma 링크)
3. 무대 크기 칸을 계산과 3D에 반영하거나 화면에서 빼기 (`src/operator.js`, `src/model.js`, `src/scene.js`의 `rebuildVenue`)
4. 달오름 글자 묶음 42개에 사람이 이름을 붙이고 블라인드 표본으로 좌석 ID 평가하기 ([실험 가이드](../experiments/seatmap-pdf/experiment-guide.md)의 "Vector plans")
5. 휠체어 영역 8개: 새 블라인드 정답부터 만든 뒤 지시문 고치기 ([실험 보고서](../experiments/seatmap-pdf/experiment-report.md)의 "현재 한계와 다음 할 일")
6. 국립극장 API 판독 실험을 계획대로 마치고 보고서에 적기 ([사전 등록 계획](../experiments/seatmap-pdf/api-experiment-plan-ntok.md))
7. 실제 GPU와 모바일 기기에서 5,000석 프레임 시간 재기 ([검증 기록](technical/verification-log.md))
8. Windows 빌드가 라이선스 파일을 바뀐 것으로 만들지 않게 줄 끝 문자 규칙 정하기 (`scripts/prepare-ocr.mjs` 또는 `.gitattributes`)

## 7. 넘겨받는 사람이 알아야 할 규칙

- **실제 자료는 Git 밖에 둡니다.** 실제 공연장 도면, 사람이 적은 정답, 판독 결과는 Git이 무시하는 `experiments/seatmap-pdf/input/`과 `output/`에만 둡니다. 문서에는 집계와 한계만 적습니다. 운영 데이터(`data/`)와 현장 사진도 커밋하지 않습니다.
- **API 키는 Git이 무시하는 `.env`에만 둡니다.** 코드는 `.env`를 자동으로 읽지 않으므로 쓰기 전에 셸로 불러옵니다(방법은 `.env.example`). 관리자 토큰도 커밋하지 않습니다.
- **사전 등록한 실험 계획은 결과를 본 뒤 고치지 않습니다.** `experiments/seatmap-pdf/api-experiment-plan*.md`는 결과를 보기 전에 커밋해 고정한 것입니다. 계획과 다르게 한 점은 실험 보고서에 이유와 함께 적습니다.
- **문서 규칙은 [문서 목차](README.md)의 "문서 작성 규칙"을 따릅니다.** 숫자의 원본은 한 곳에 두고, 날짜가 붙은 확인 결과는 검증 기록에 추가하며, README에는 변경 이력을 쓰지 않습니다.
- **커밋 메시지**는 [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) 형식으로 영어로 씁니다. 예: `fix(operator): show the whole embed code`. 제목은 접두어까지 50자 이내, 접두어 뒤는 소문자로 시작하고 마침표를 찍지 않습니다. 본문은 한 줄 72자 이내로 무엇을 왜 바꿨는지 적습니다.
- **커밋 전에** `npm test`를 돌리고, 화면을 바꿨다면 `npm run build`와 `npm run test:ui`도 돌립니다. 빌드가 바꾼 `public/licenses/`와 `npm run test:vlm`이 다시 쓴 `experiments/vlm-spike/`의 JSON은 되돌린 뒤 커밋합니다.
