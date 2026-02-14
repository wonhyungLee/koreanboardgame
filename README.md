# koreanboardgame: 가족 윷놀이 (실시간 멀티플레이)

모바일 브라우저에서 가족이 동시에 접속해 즐길 수 있는 실시간 윷놀이(PWA 지향)입니다.

## 구성

- `apps/web`: React + Vite 웹 클라이언트 (모바일 우선 UI)
- `apps/server`: Node.js + WebSocket(`ws`) 게임 서버 (룸/동기화)
- `apps/edge`: Cloudflare Workers + Durable Objects 서버(HTTP 방 생성 + WebSocket 룸)
- `packages/shared`: 윷놀이 룰/보드/엔진(공유 패키지)

## 로컬 실행

1. 의존성 설치

```bash
npm install
```

2. 서버 실행 (터미널 1)

```bash
npm run dev:server
```

3. 웹 실행 (터미널 2)

```bash
npm run dev:web
```

4. 접속

- `http://localhost:5173`
- 같은 네트워크의 다른 폰에서 접속하려면, PC의 IP로 접속한 뒤 방 코드를 공유하면 됩니다.

## 환경 변수

웹은 기본적으로 현재 호스트의 `:8787`로 HTTP(`POST /api/rooms`)와 WebSocket(`GET /ws/:roomCode`)을 붙습니다.

- `VITE_HTTP_URL`: 예) `https://your-api.example`
- `VITE_WS_URL`: 예) `wss://your-api.example`
- `VITE_BACKEND_PORT`: 예) `8787` (로컬용)

## 구현된 규칙(요약)

- 도/개/걸/윷/모: 1/2/3/4/5칸 전진
- 윷/모: 추가 던지기(무제한 연속 가능)
- 잡기: 상대 말 위치에 도착하면 상대 말(업은 말 포함)은 대기로 복귀 + 추가 던지기
  - 단, 윷/모로 잡은 경우 추가 던지기 중복은 1회로 제한
- 업기: 아군 말 위치에 도착하면 합쳐져 함께 이동(잡히기 전 분리 불가)
- 지름길: 모서리/가운데에서 대각선 선택 가능(엔진에서 경로 후보를 모두 제공)
- 뒷도(옵션): 표시된 윷으로 `도`가 나오면 1칸 후퇴
  - 말이 하나도 없을 때 뒷도 처리: `skip`(턴 넘김) 또는 `treat_as_do`(도 처리)

## 백엔드( Supabase 대안 )

현재 구현은 `Node + WebSocket` 서버 1개로도 가족 규모(수 명)에는 충분합니다.
Supabase 대신 아래 중 하나를 선택하면 됩니다.

- **Fly.io / Render / Railway**: Node 웹소켓 서버 배포가 쉬움(가장 단순한 선택)
- **Cloudflare Workers + Durable Objects**: 웹소켓/룸 상태를 엣지에서 관리(운영 부담 낮음)
- **Firebase(Realtime DB/Firestore)**: 서버 없이도 동기화 가능하지만 룰 검증은 별도 설계 필요
- **VPS(예: Lightsail, Hetzner, Linode 등)**: 가장 자유도 높음(운영은 직접)

권장: 먼저 `Fly.io` 또는 `Render`에 `apps/server`를 올리고, `apps/web`는 정적 호스팅(Cloudflare Pages, Vercel, Netlify 등)으로 배포한 뒤 `VITE_WS_URL`만 맞추는 방식이 빠릅니다.

## Cloudflare(권장 아키텍처)

- 프론트: Cloudflare Pages (`apps/web/dist`)
- 백엔드: Cloudflare Workers + Durable Objects (`apps/edge`)
  - 방 생성: `POST /api/rooms`
  - 접속: `GET /ws/:roomCode` (WebSocket)

