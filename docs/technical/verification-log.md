# 검증 기록

> 무엇을 어떤 명령이나 방법으로 확인했고 결과가 어땠는지 정리한 기록.
>
> 지금 유효한 문서 · 2026-12-09 기준 · [문서 목차](../README.md)

모든 확인은 직접 만든 예시 입력과 가상 공간의 검사입니다. 실제 공연장의 시야 정확도를 검증한 것은 없습니다. 새로 확인하면 "지금 상태"를 고치고, 설계 판단의 근거가 된 측정이나 중요한 변경만 "중요한 기록"에 날짜와 함께 남깁니다.

## 지금 상태

2026-12-09의 `main`(인수인계 시점 코드)을 Windows 11, Node 24.20, npm 11.19, Python 3.13.15에서 확인했습니다.

| 명령 | 결과 | 확인하는 것 |
| --- | --- | --- |
| `npm install --package-lock=false` | 설치됨. npm 11은 `tesseract.js` 설치 스크립트 경고를 냅니다 | Vite 8.3.3이 설치됩니다. `package-lock.json`은 생기지 않습니다 |
| `npm run build` | `✓ built in …` 두 번. 빌드 뒤 `git status --short`가 비어 있음 | 앱·서버 번들. `public/licenses/`가 바뀌지 않습니다 |
| `npm test` | `ℹ pass 73`, `ℹ fail 0` | 모델 검증과 가림 계산, 도면 변환, 3D 장면 구성, API·인증·파일 저장소, 서버 실행, 원본 도면 그림, 위젯 문구와 좌석 선택, VLM 연결 어댑터 |
| `npm run test:ui` | `결과: 통과 62 · 실패 0 · 건너뜀 0` (Playwright Chromium) | 묶음별 단계 수: 관객 위젯 6, WebGL 없음 2(320px 휴대폰 포함), 휴대폰 360×800 터치 8, 삽입 스크립트 3, 운영 스튜디오 1280×720 14, 1440×900 26, 오류 안내 3 |
| Python `unittest discover` | `Ran 176 tests`, `OK` | 좌석 배치도 실험 코드. 합성 입력만 씁니다 |
| `npm run demo` 두 번(임시 데이터 폴더) | 처음 "가상 뮤지컬·영화관·경기장 예시를 서버 저장소에 추가했습니다.", 두 번째 "가상 도입 시연 공간이 이미 있습니다. 기존 자료를 유지합니다." | 공연 세 개(20석 극장, 32석 영화관, 40석 경기장)와 뮤지컬의 `demo` 게시 |
| `npm start`(임시 포트) | `시야체크: http://127.0.0.1:<포트>/operator.html`, `/api/health`와 `/operator.html` 200 | health는 `engineVersion` 0.3.0, `maxSeats` 300, `maxVenueSeats` 5000, `authMode` `local` |
| `npm run dev -- --port <포트>` | `/experiments/vlm-spike/viewer.html` 200 | VLM 연결 실험 화면 |
| `npm run test:vlm` | 통과. 결과는 Git이 무시하는 `experiments/vlm-spike/output/`에 쓰고 `git status --short`는 비어 있음 | 저장된 VLM JSON → 변환 API → 20석·20개 카메라·가림 계산 |

- 시연 순서의 표본 비율은 `src/model.js`의 기본 모델로 다시 계산해 같았습니다. C3 69%(하단 20%), D3 100%, A2는 뮤지컬 100%·라이브 84%, 난간을 0.4m로 낮춘 C3는 100%입니다. `node scripts/check-ocr.mjs`는 예시 PNG(`public/sample-seatmap.png`)에서 A1~D5 20개를 찾았습니다.
- 20석 예시(`public/engine-demo.json`)를 변환한 모델 JSON은 2,411바이트입니다.
- 코드로만 확인한 것: v3 모델의 무대 크기 값(`stageWidth`·`stageDepth`·`stageHeight`·`targetHeight`)은 가림 계산에도 관객 위젯의 3D 화면(`rebuildVenue`)에도 쓰이지 않고 `geometryHash`에도 들어가지 않습니다. 그래서 바꿔도 게시가 멈추지 않습니다. `/index.html` 공간 전체 보기의 이름표 문장("선택 좌석은 빨간색", 비교 중 "A 좌석은 청록색, B 좌석은 빨간색")도 코드와 빌드 결과만 확인했습니다.
- 자동 테스트가 없는 것: 원본 도면 그림을 읽는 동안 공연을 바꾸면 그림을 올리지 않는 동작. 수정할 때 Chromium에서 재현해 확인했습니다. 점검을 추가하는 방법은 [인수인계 안내](../handoff.md)의 다음 할 일에 있습니다.

### 확인하지 않은 것

- 실제 휴대폰, iOS Safari, Firefox, 실제 화면 낭독기. 휴대폰 대응은 Chrome의 휴대폰 흉내 내기(터치, 배율 3)와 접근성 트리로만 확인했습니다.
- 사람이 화면을 보고 디자인 파일(Figma)과 대조하는 검토.
- 실제 GPU와 모바일 기기의 프레임 시간, HTTPS 프록시 뒤의 토큰 모드 운영.
- `pnpm install --frozen-lockfile`(확인한 PC에 pnpm이 없었습니다).

### 가끔 실패하는 테스트

시간에 민감한 테스트 두 개가 한 번씩 실패한 적이 있고, 둘 다 다시 돌리면 통과했습니다.

- `tests/workflow.test.js`의 "audience metrics are counted in memory and written in batches".
- 화면 점검의 `embed.two`. 전체 실행 세 번 중 한 번 5분 동안 멈췄습니다. 앞에 있지 않은 탭에 보낸 브라우저 입력이 답하지 않은 것으로 보지만 원인은 확인하지 않았습니다.

한 번 실패하면 다시 돌립니다. 다시 돌려도 실패하면 실제 문제입니다.

## 중요한 기록

### 2026-12-09 새 clone 점검

깨끗한 clone에서 README의 실행 방법을 Windows PowerShell로 따라 했습니다. 이때 나온 문제와 고친 내용입니다.

- `start.ps1`이 Windows PowerShell 5.1에서 늘 실패했습니다. BOM 없는 UTF-8이라 한글 문구가 깨졌고, `Invoke-WebRequest`가 `-UseBasicParsing` 없이 오류를 냈으며, 실패한 뒤에도 서버가 창 없이 남았습니다. 고친 뒤 빈 포트 고르기, 이미 켜진 서버 열기, 포트가 막혔을 때 알리고 서버를 남기지 않는 것을 확인했습니다.
- `core.autocrlf`가 켜진 Windows에서 빌드 뒤 `public/licenses/`가 바뀐 것으로 나왔습니다. `scripts/prepare-ocr.mjs`가 LF로 다시 쓰는데 작업 폴더에는 CRLF로 꺼내져 있었기 때문입니다. `.gitattributes`에 `public/licenses/*.txt text eol=lf`를 넣었습니다. `core.autocrlf` true와 false로 새 clone을 하나씩 만들어 두 번씩 빌드했을 때 `git status --short`가 비어 있었습니다.
- `npm run test:vlm`이 추적 중인 JSON을 다시 썼습니다. 지금은 `experiments/vlm-spike/output/`에 씁니다. 새 결과는 기록과 실행 시각, 모델의 `updatedAt`, 옮긴 입력 파일 경로만 달랐습니다.
- 토큰 모드: 32자 토큰으로 켠 서버가 로그인 전 401 `AUTH_REQUIRED`, 틀린 토큰에 401 `AUTH_FAILED`로 답했고, 운영 스튜디오에서 로그인하자 공연이 열렸습니다. 24자보다 짧은 토큰으로는 서버가 시작하지 않았습니다.
- 보조 스크립트: `scripts/make-sample.py`(Pillow 13)는 저장소의 `public/sample-seatmap.png`와 바이트까지 같은 그림을 만들었습니다. `scripts/package-demo.py`로 만든 ZIP(약 40MB)을 풀어 `node scripts/serve.mjs`를 켜자 `/api/health`와 `/operator.html`이 200으로 답했습니다.

### 2026-12-09 Vite 8.3.3

npm이 알린 Vite 보안 권고(GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw, GHSA-587h-7wmj-h5pm, GHSA-9jrq-w75r-8gcw, GHSA-rq7h-c2jc-7f22, GHSA-vfpm-58rq-9qcg)는 8.3.0~8.3.2에 해당해 8.3.3으로 올렸습니다. 8.3.3에서 `npm audit`은 "found 0 vulnerabilities"였습니다. `pnpm-lock.yaml`은 pnpm 11.29로 다시 만들었고 Vite 항목만 바뀌었습니다. Vite 기본 `server.fs.deny` 목록이 그대로라 `vite.config.js`는 고치지 않았습니다.

### 2026-12-09 위젯 높이와 3D 선명도

위젯 수정 작업에서 잰 값이며 다시 재지 않았습니다.

- 삽입 코드를 다른 출처의 빈 페이지에 넣었을 때 iframe 높이: 1280×720에서 한 좌석 555px·두 좌석 비교 567px, 휴대폰 360×800에서 575px·615px. 지금은 스크립트가 위젯 높이에 맞추므로 고정 높이가 필요 없습니다. 안쪽 스크롤이 없는 것은 화면 점검의 `operator-1280.embed-code`가 매번 확인합니다.
- `src/scene.js`의 픽셀 비율 상한 1.6: 휴대폰 프로필(360×800, 배율 3)의 소프트웨어 렌더링에서 2로 올리면 데모 모델은 차이가 없고, 500석부터 한 프레임이 약 10~20% 느려졌습니다(5,000석: 248~253ms → 274~282ms). 그래서 1.6을 유지했습니다.

### 2026-12-09 좌석 받침 상자 인스턴싱

좌석 아래 받침 상자를 5m 바닥 칸마다 `InstancedMesh` 하나로 바꿀 때 잰 값입니다. 5,000석에서 draw call이 공간 전체 보기 4,906 → 114, 뒷줄 좌석 시점 3,757 → 102로 줄었고, 소프트웨어 렌더링의 프레임 시간은 거의 그대로였습니다. 다시 재지 않았습니다.

### 2026-12-05 운영 스튜디오 입력 영역 폭

입력 영역이 디자인대로 360px일 때 숫자 칸이 69px이었고, 9글자 값(`-0.123456`)에는 약 73px가 필요했습니다(헤드리스 측정). 그래서 앱은 380px를 씁니다. 화면 점검의 `measure-fit` 단계가 1280×720·1440×900에서 이 값이 잘리지 않는지 확인합니다.

### 2026-10-01 도면 변환 API

- 가상 도면의 20석 좌표·층 높이·뮤지컬/라이브 가림 계산이 기존 실측 예시와 같았습니다.
- 축척 예시 `public/engine-plan.png`의 로컬 OCR은 20개 중 16개 후보를 찾았습니다. 높이·구역·행은 추정하지 않고 비워 둡니다.
- 변환 모델 화면에서 390px·320px 폭의 가로 넘침이 없었습니다(데스크톱 Chrome의 뷰포트 검사).

### 2026-09-30 초기 버전

- 예시 PNG의 처음 글꼴로는 OCR이 20개 중 18개만 찾아 더 선명한 예시로 바꿨습니다. 실제 도면의 인식률을 보장하지 않습니다.
- 자동 접근성 검사 axe 4.12.1: 390px 기본 화면 위반 0개. 캔버스 위 안내 문구의 배경 대비는 자동 검사로 정하지 못해 사람 검토가 필요합니다.
- 시야 이미지 PNG 다운로드(`sightcheck-C3.png`)를 별도 Chrome 컨텍스트에서 확인했습니다.
- 이때 찍은 화면: `screenshots/desktop.png`, `overview.png`, `mobile.png`, `export.png`(1440×1000, 390×844, 320×800 데스크톱 Chrome).
