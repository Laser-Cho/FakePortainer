# 🐳 DockWatch (FakePortainer)

**DockWatch**는 여러 대의 원격 서버에 분산된 Docker 컨테이너, 이미지, 볼륨, 그리고 호스트 머신의 실시간 프로세스/자원(`htop`)을 단일 웹 대시보드에서 통합 관제·제어할 수 있는 **경량 멀티 서버 Docker Control Plane**입니다.

엔터프라이즈 보안성 검토 기준을 반영하여 **3단계 RBAC(admin / user / monitor)**, **단일 활성 세션(동시 접속 차단)**, **TOTP 2단계 인증(M-OTP)**, **IP/CIDR 화이트리스트**, **10분 무활동 자동 잠금**, **AES-256-GCM 암호화 저장**, **HMAC-SHA256 이중 해시 체인 감사 로그**, **Google Distroless 무쉘(No-Shell) 이미지**까지 완벽히 갖추고 있습니다.

---

## 📐 1. 시스템 아키텍처

```mermaid
flowchart LR
    Browser["웹 브라우저 (관리자 / 사용자 / 모니터링)"] -->|"HTTP/HTTPS :3000 (세션 쿠키)"| Host["Host Control Plane (Next.js)"]
    Host -->|"POST /api/proxy (SSRF 검증 + 토큰 주입)"| Agent1["Agent Node 1 (Express :9000)"]
    Host -->|"POST /api/proxy (SSRF 검증 + 토큰 주입)"| Agent2["Agent Node N (Express :9000)"]
    Host -->|"POST /api/ws-token (5분 단기 JWT 발급)"| Browser
    Browser -.->|"WS /api/containers/:id/logs (단기 JWT)"| Agent1
    Host -->|"AES-256-GCM 암호화 저장"| Data["영구 볼륨 (/app/data/*.bin, .master.key)"]
    Agent1 -->|"/var/run/docker.sock + pid: host"| Docker1["Docker Engine & Host OS 1"]
    Agent2 -->|"/var/run/docker.sock + pid: host"| Docker2["Docker Engine & Host OS N"]
```

### 공식 Docker Hub 이미지 (4종)

모든 공식 이미지는 `/example/docker-compose.yml` 예시 설정 파일을 내장하고 있습니다.

| 이미지 (`lasercho/*:latest`) | 베이스 이미지 | 역할 | 특징 |
| :--- | :--- | :--- | :--- |
| `lasercho/dockwatch-host:latest` | `node:20-alpine` | 중앙 관제 웹 UI & BFF 프록시 (`:3000`) | 표준 Alpine 런타임 |
| `lasercho/dockwatch-host-distroless:latest` | `gcr.io/distroless/nodejs20-debian11` | 중앙 관제 웹 UI & BFF 프록시 (`:3000`) | Next.js standalone, 쉘/패키지매니저 미포함 보안 경량화 |
| `lasercho/dockwatch-agent:latest` | `node:20-alpine` | 원격 서버 Docker/호스트 에이전트 (`:9000`) | 표준 Alpine 런타임 |
| `lasercho/dockwatch-agent-distroless:latest` | `gcr.io/distroless/nodejs20-debian11` | 원격 서버 Docker/호스트 에이전트 (`:9000`) | 쉘/패키지매니저 미포함 보안 경량화 |

---

## 🚀 2. 핵심 기능

### 1) 멀티 노드 통합 관제 (`All Nodes Cluster Overview`) & 독립 스크롤 · 컬럼 필터
- 좌측 사이드바([`Sidebar.tsx`](./Host/src/components/Sidebar.tsx))와 우측 메인 대시보드가 **독립적으로 스크롤**되어, 대시보드 목록이 길어져도 좌측 노드 선택 패널이 항상 제자리에 유지됩니다.
- 좌측 사이드바와 상단 네비게이션에서 등록된 모든 에이전트 머신의 실시간 온라인/오프라인 상태 및 **이미지 빌드 시각 기반 버전(`vYYYY.MM.DD-HHmm`)**을 확인하고 1-클릭으로 노드를 전환합니다(로그인된 상단 바와 관리자 페이지에서는 Host 이미지 빌드 버전도 함께 표시되며, 관리자는 `/history`에서 버전 표기를 ON/OFF 토글할 수 있습니다).
- 컨테이너·이미지·볼륨·프로세스(`htop`)·작업/보안 로그·사용자 테이블 헤더에 **엑셀 스타일 컬럼 필터(`ColumnFilterHeader.tsx`)**를 제공해 대상 노드, 접속 IP, 사용자, 상태, 이미지, 네트워크, 작업 유형 등을 클릭만으로 손쉽게 다중 선택·단독 필터링할 수 있습니다.
- `All Nodes Cluster` 모드에서 온라인 상태인 모든 에이전트의 컨테이너·이미지·볼륨 정보를 병렬(`Promise.all`)로 수집해 한 화면에서 통합 조회 및 제어합니다.
- Host 백엔드 프록시(`POST /api/proxy`)를 경유하므로 외부망·모바일·사설 IP 대역 등 네트워크 환경과 무관하게 안전하게 에이전트와 통신합니다.

### 2) 상세 컨테이너·이미지·볼륨 관제 및 안전 제어
- **컨테이너 상세 메타데이터 표출**:
  - **Docker Compose 출처**: `com.docker.compose.project.config_files` / 프로젝트명 / 서비스명 배지 표출
  - **네트워크 정보**: 연결된 Docker 네트워크명, 내부 IP, 게이트웨이, MAC 주소 표출
  - **포트 및 소속 노드**: 포트 포워딩 매핑 및 통합 뷰 시 동작 노드 표출
- **실수 방지 안전 확인 모달 (`ConfirmModal.tsx`)**:
  - 컨테이너 시작/정지/재시작 시 재확인 팝업 제공
  - **컨테이너 삭제, 볼륨 삭제, Dangling 이미지 일괄 정리(`prune`)** 시 대상 이름을 정확히 타이핑해야만 실행 버튼이 활성화됩니다.
- **컨테이너-볼륨 연계 동시 삭제 & 볼륨 전용 페이지 (`/volumes`)**:
  - 컨테이너 삭제 시 마운트된 도커 볼륨 목록을 자동 파싱해 선택적 동시 삭제(`DELETE /api/containers/:id?v=true&force=true`)를 지원합니다.
  - `/volumes` 페이지에서 클러스터 전체·개별 노드의 볼륨, 드라이버, 마운트 경로, 연결된 컨테이너 상태를 조회·삭제할 수 있습니다.
- **이미지 관리**: 로컬 Docker 이미지 목록 조회 및 미사용(Dangling) 이미지 Prune 지원(단일 노드 및 `All Nodes` 전체 노드 일괄 정리 지원).

### 3) 실시간 컨테이너 로그 & 서버 데몬 이벤트 로그
- **컨테이너 실시간 로그 스트리밍**: WebSocket(`WS /api/containers/:id/logs`)을 통해 stdout/stderr 로그를 실시간 터미널 모달로 스트리밍합니다. Docker 멀티플렉스 프레임 헤더를 정확히 파싱하며 `Auto Scroll`/`Pause` 및 로그 지우기를 지원합니다.
- **서버 Docker 엔진 로그**: 각 노드의 Docker 시스템 정보(버전, OS, CPU 코어, 컨테이너/이미지 현황)와 최근 24시간 Docker 데몬 이벤트를 모달로 조회합니다.

### 4) 호스트 머신 실시간 상황 조회 (`Server Status (htop)` 탭)
- 좌측 `Agent Nodes`에서 노드를 선택한 뒤 메인 대시보드 중간 탭 바(`Containers` / `Images` / `Volumes` / `Server Status (htop)` / `Agent Nodes`)에서 바로 호스트 상태를 조회합니다(`/htop` 경로 직접 접속도 동일 지원).
- Agent가 외부 `ps` 명령 대신 Linux `/proc`를 직접 파싱하므로 **Alpine과 Distroless(무쉘) 이미지 모두**에서 실제 호스트 서버의 CPU 전체·코어·Load Avg, 메모리 사용량, 전체 호스트 프로세스(PID, User, Command, CPU%, MEM%, State)를 5초 주기로 동일하게 수집합니다.
- 기본 **CPU 점유율 순** 정렬 및 **메모리 점유율 순** 전환 정렬(오름/내림차순 토글)을 지원하며, `pid: "host"`(또는 `/proc:/host/proc:ro`) 누락 시 대시보드에서 안내 배너를 표시합니다.

### 5) 전 서버 컨테이너 상태 통합 API (`GET /api/cluster/containers`)
- 관제 대상 모든 서버의 온라인/오프라인 현황, 실행 중/중지된 컨테이너 수 요약 통계 및 전체 컨테이너 목록을 JSON으로 반환합니다.
- 로그인된 세션 또는 외부 모니터링 연동을 위한 전용 `x-api-key`(`CLUSTER_API_KEY` 환경변수) 인증을 지원합니다.

---

## 🛡️ 3. 보안 아키텍처 및 권한 체계

### 1) 3단계 RBAC + 노드별 세부 권한 제어 (Per-Node RBAC)

| 기능 / 권한 | `admin` (관리자) | `user` (일반 사용자) | `monitor` (모니터링) |
| :--- | :---: | :---: | :---: |
| 컨테이너 · 이미지 · 볼륨 · htop · 작업 내역 조회 | ✅ (전체 노드) | 🔘 노드별 설정 (`뷰어`/`변경`, `접근 불가` 시 숨김) | 🔘 노드별 설정 (`뷰어` 기본, `접근 불가` 시 숨김) |
| 실시간 컨테이너 로그 · 서버 Docker 로그 열람 | ✅ (전체 노드) | 🔘 허용된 노드(`뷰어`/`변경`) | 🔘 허용된 노드(`뷰어`) |
| 컨테이너 시작/정지/재시작/삭제 · 이미지 Prune · 볼륨 삭제 | ✅ (전체 노드) | 🔘 `변경(modify)` 지정 노드만 | ❌ (변경 권한 부여 불가) |
| 에이전트 노드 등록 (`Add Agent`) · 삭제 (`Remove Agent`) | ✅ | ❌ | ❌ |
| 시스템 보안 로그 열람 · 무결성 검증 · 정기점검 리포트 | ✅ | ❌ | ❌ |
| 암호화 전체 백업 다운로드 (`.dwbackup`) | ✅ (재인증 필요) | ❌ | ❌ |
| 사용자 계정 CRUD · 역할 승격 · 노드별 권한(`접근 불가`/`뷰어`/`변경`) 설정 | ✅ (재인증 필요) | ❌ | ❌ |

> - **신규 회원가입 정책**: 공개 회원가입(`/api/auth/register`) 시 모든 신규 계정은 최소 권한 원칙에 따라 읽기 전용 `monitor` 역할로 생성됩니다.
> - **관리자 승격 및 노드별 권한**: 일반 사용자(`user`)로의 역할 전환과 등록 노드별 `접근 불가(none)` · `뷰어(view)` · `변경(modify)` 권한 지정은 관리자만 `/history` → **사용자 계정 관리** 탭에서 수행할 수 있습니다. `user`로 승격된 직후나 새 노드 추가 시 기본 권한은 `뷰어(view)`로 동작하며, 관리자가 명시적으로 `변경(modify)`을 지정한 노드에서만 제어 작업이 허용됩니다.

### 2) 계정 · 인증 · 세션 통제
- **1인 1계정 & 예약 기본 계정명 차단**: 아이디·이메일 중복 가입을 차단하며 `admin`, `root`, `administrator`, `system`, `guest` 등 예약 기본 계정명의 신규 가입을 금지합니다. 초기 관리자 기본 계정은 `dw_sec_mgr`입니다(`ADMIN_USER` 환경변수로 변경 가능).
- **비밀번호 보안 정책**:
  - 영대문자·영소문자·숫자·특수문자 중 **3가지 이상 조합 8자 이상**, 아이디 포함 금지, 동일 문자 4회 이상 연속 금지.
  - 최근 3회 사용한 비밀번호 재사용 금지 및 **90일 만료 시 로그인 단계에서 강제 재설정**.
  - 비밀번호 변경 시 현재 비밀번호 재확인이 필수이며, 비인증 재설정 시에도 TOTP 2FA·IP 화이트리스트·5회 실패 잠금이 동일하게 적용됩니다.
- **TOTP 2단계 인증(M-OTP, RFC 6238)** 및 **Step-up 재인증**: 사용자별 Google/Microsoft Authenticator 호환 OTP 활성화를 지원하며, 사용자 목록/권한/삭제/백업 등 민감 작업 접근 시 비밀번호 재확인(5분 유효)을 요구합니다.
- **IP / CIDR 화이트리스트 & Rate Limiting**: 전역(`ALLOWED_IPS`) 및 계정별 허용 IP/CIDR 대역을 검증하며 로그인·회원가입·비밀번호 변경 API에 IP별 Rate Limit을 적용합니다.
- **단일 활성 세션 & 자동 잠금/로그아웃**:
  - 동일 계정 ID로 다른 브라우저/기기에서 로그인 시 **기존 활성 세션을 즉시 종료**(`CONCURRENT_SESSION_TERMINATED`)하고 안내 배너를 표시합니다.
  - **10분 무활동(Idle) 자동 로그아웃**(`SESSION_IDLE_TIMEOUT_MINUTES`, 백그라운드 폴링 제외).
  - 로그인/OTP **5회 연속 실패 시 즉시 잠금** 및 **90일 미접속 자동 잠금**(`INACTIVE_ACCOUNT_DAYS`, 최소 1명의 활성 관리자는 보호).
  - **관리자 로그인 알림**: 관리자 접속 시 대시보드 보안 배너, 감사 로그, 선택적 Webhook(`ADMIN_ALERT_WEBHOOK_URL`) 알림 발송.

### 3) 통신 보호 · 암호화 · 감사 무결성 (`/history`)
- **SSRF 방지 & Agent 시크릿 비노출**: 프록시는 `watch_list.bin`에 등록된 Agent URL 및 허용된 엔드포인트 화이트리스트만 중계하며 `AGENT_SECRET_TOKEN`은 서버 측에서만 주입합니다. WebSocket 연결 시에는 대상 컨테이너와 `scope: 'ws-logs'`로 제한된 **5분 단기 JWT**를 발급해 Agent HTTP 제어 API 오용을 차단합니다.
- **암호화 저장 & 키 관리**:
  - 비밀번호는 **PBKDF2-SHA256(100,000회 반복 + 16바이트 랜덤 Salt)** + `timingSafeEqual` 검증으로 저장.
  - `users.bin`, `watch_list.bin`, `history_log.bin`, `system_logs.bin` 및 세션 토큰은 매 암호화마다 랜덤 12바이트 IV를 생성하는 **AES-256-GCM**으로 보호되며, 키는 `DATA_ENCRYPTION_KEY` 환경변수 또는 `/app/data/.master.key`(`0600`)로 관리됩니다(기존 AES-256-CBC 파일 자동 하위 호환).
- **이중 해시 체인 무결성 & 장기 보관/백업**:
  - 모든 사용자 작업과 보안 이벤트에 접속 IP·사용자·실명·시간을 병기해 기록합니다.
  - 시스템 보안 로그는 **AUTH 체인(5년 보관)**과 **GENERAL 체인(1년 보관)**으로 분리된 **HMAC-SHA256 해시 체인**을 구성해 기간 만료 정리 시에도 위·변조 검증 무결성이 유지됩니다.
  - `/history` 페이지에서 해시 체인 무결성 검증, **접속기록 정기점검 리포트 생성**, CSV 내보내기, 전체 설정/계정/로그 **AES-256-GCM 암호화 백업(`.dwbackup`)** 다운로드를 제공합니다.

---

## ⚡ 4. 빠른 시작 (Quick Start)

> [!IMPORTANT]
> Host 컨테이너의 데이터 볼륨은 반드시 개별 파일이 아닌 **디렉터리 단위(`- ./data:/app/data`)**로 마운트해야 암호화 마스터 키(`.master.key`)와 `*.bin` 데이터 파일이 컨테이너 재시작/업그레이드 후에도 영구 보존됩니다.

### 방법 1) 단일 서버 통합 실행 (Docker Compose)
루트 [`docker-compose.yml`](./docker-compose.yml)을 사용해 Host(`:3000`)와 Agent(`:9000`)를 한 번에 실행합니다.

```bash
docker compose up -d
```

접속 후 브라우저에서 `http://<서버IP>:3000`으로 이동해 초기 관리자 계정(`dw_sec_mgr` / `Admin123!@#`)으로 로그인한 뒤, 운영 환경에 맞게 비밀번호를 변경하고 Agent 노드를 등록하세요.

### 방법 2) 멀티 서버 분리 배포

1. **관제 대상 각 서버에 Agent 배포** ([`Agent/docker-compose.yml`](./Agent/docker-compose.yml) 또는 [`Agent-distroless/docker-compose.yml`](./Agent-distroless/docker-compose.yml))
   ```bash
   cd Agent-distroless   # 또는 cd Agent
   # docker-compose.yml에서 AGENT_SECRET_TOKEN을 고유한 비밀 키로 변경 권장
   docker compose up -d
   ```
   - 호스트 `htop` 조회를 위해 `pid: "host"`(또는 `/proc:/host/proc:ro`, `/etc/passwd:/host/etc/passwd:ro`)와 Docker 제어를 위한 `/var/run/docker.sock:/var/run/docker.sock` 마운트가 필요합니다.

2. **중앙 제어 서버에 Host 배포** ([`Host/docker-compose.yml`](./Host/docker-compose.yml) 또는 [`Host-distroless/docker-compose.yml`](./Host-distroless/docker-compose.yml))
   ```bash
   cd Host-distroless    # 또는 cd Host
   docker compose up -d
   ```

### 방법 3) 소스 코드에서 4종 이미지 직접 빌드

```bash
docker build -t lasercho/dockwatch-host:latest ./Host
docker build -t lasercho/dockwatch-host-distroless:latest ./Host-distroless
docker build -t lasercho/dockwatch-agent:latest ./Agent
docker build -t lasercho/dockwatch-agent-distroless:latest ./Agent-distroless
```

세부 `docker run` CLI 예시 및 트러블슈팅은 [`USAGE.md`](./USAGE.md)를 참고하세요.

---

## ⚙️ 5. 환경변수 레퍼런스

### Host Control Plane 환경변수

| 변수명 | 기본값 | 설명 |
| :--- | :--- | :--- |
| `PORT` | `3000` | Next.js 서버 리슨 포트 |
| `APP_TITLE` | `DockWatch` | 대시보드 상단 및 브라우저 타이틀 브랜드명 (`NEXT_PUBLIC_APP_TITLE` 대체 지원) |
| `ADMIN_USER` | `dw_sec_mgr` | 초기 관리자 계정이 없을 때 생성되는 기본 관리자 아이디 |
| `ADMIN_PASSWORD` | `Admin123!@#` | 초기 관리자 비밀번호 (`ADMIN_PASSWD` 대체 지원) |
| `DATA_ENCRYPTION_KEY` | *(자동 생성)* | AES-256-GCM 마스터 암호화 키 시드 (미설정 시 `.master.key` 파일 자동 생성) |
| `MASTER_KEY_PATH` | `/app/data/.master.key` | 자동 생성 마스터 키 파일 경로 |
| `SESSION_SECRET` | *(미설정)* | `DATA_ENCRYPTION_KEY` 미지정 시 마스터 키 시드로 사용 가능 |
| `SESSION_IDLE_TIMEOUT_MINUTES` | `10` | 무활동 자동 로그아웃 시간 (분) |
| `INACTIVE_ACCOUNT_DAYS` | `90` | 장기 미접속 자동 계정 잠금 일수 |
| `LOG_RETENTION_DAYS` | `365` | 일반 운영/이벤트 로그 최소 보관 일수 (최소 365일) |
| `AUTH_LOG_RETENTION_DAYS` | `1825` | 인증·권한·보안 감사 로그 최소 보관 일수 (최소 1,825일 / 5년) |
| `COOKIE_SECURE` | `false` | `true` 설정 시 HTTPS에서만 세션 쿠키 전송 (**HTTP 접속 환경에서는 미설정 유지**) |
| `ALLOWED_IPS` | *(제한 없음)* | 전역 접속 허용 IP/CIDR 목록 (쉼표 구분, 예: `192.168.1.0/24,10.0.0.5`) |
| `ADMIN_ALERT_WEBHOOK_URL` | *(미설정)* | 관리자 로그인 발생 시 POST JSON 알림을 전송할 Webhook URL |
| `CLUSTER_API_KEY` | *(미설정)* | `GET /api/cluster/containers` 호출 시 `x-api-key` 헤더 인증에 사용할 키 |
| `DEFAULT_AGENT_TOKEN` | `1` | `watch_list` 파일에 토큰이 생략된 줄에 적용되는 기본 에이전트 토큰 |
| `WATCH_LIST_PATH` | `/app/data/watch_list.bin` | 등록된 에이전트 목록 저장 경로 (Compose 예시 기준) |
| `USERS_PATH` | `/app/data/users.bin` | 사용자 계정 저장 경로 |
| `HISTORY_LOG_PATH` | `/app/data/history_log.bin` | 사용자 작업 이력 저장 경로 |
| `SYSTEM_LOG_PATH` | `/app/data/system_logs.bin` | 시스템 보안 로그 저장 경로 |

### Agent Node 환경변수

| 변수명 | 기본값 | 설명 |
| :--- | :--- | :--- |
| `PORT` | `9000` | Agent HTTP/WebSocket 리슨 포트 |
| `AGENT_SECRET_TOKEN` | `1` | Host 프록시/JWT 검증용 비밀 토큰 (운영 환경에서는 반드시 변경) |
| `CORS_ORIGINS` | *(제한 없음)* | 허용할 CORS Origin 쉼표 구분 목록 |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | 호스트 Docker 데몬 유닉스 소켓 경로 |

---

## 🔌 6. 주요 API 요약

### Host Control Plane API (`/api/*`)

| 구분 | 메서드 & 경로 | 설명 |
| :--- | :--- | :--- |
| **인증/세션** | `POST /api/auth/login`<br>`POST /api/auth/logout`<br>`POST /api/auth/register`<br>`GET /api/auth/me` | 로그인(OTP/90일 만료/동시세션 제어 포함), 로그아웃, 회원가입, 세션/유휴시간 확인 |
| **비밀번호/보안** | `POST /api/auth/change-password`<br>`POST /api/auth/verify-password`<br>`GET/POST /api/auth/2fa`<br>`POST /api/auth/activity` | 비밀번호 변경(IP·2FA·5회 잠금 적용), Step-up 재확인, TOTP 2FA 설정, 활동 갱신 |
| **프록시/WS** | `POST /api/proxy`<br>`POST /api/ws-token` | 등록 Agent 중계 프록시, 컨테이너별 5분 단기 WebSocket JWT 발급 |
| **노드/클러스터** | `GET/POST/DELETE /api/agents`<br>`GET /api/cluster/containers` | 에이전트 노드 목록 관리(등록·삭제는 `admin` 전용, 조회는 노드별 권한 반영), 전 서버 컨테이너 상태 통합 API |
| **감사/백업** | `GET/POST /api/history`<br>`GET/POST /api/system-logs`<br>`POST /api/system-logs/review`<br>`GET /api/backup` | 작업 이력 조회/CSV/무결성 검증, 보안 로그 조회/검증, 정기점검 리포트, `.dwbackup` 다운로드 |
| **사용자/설정** | `GET/PATCH/DELETE /api/users`<br>`GET/PATCH /api/config` | 관리자 전용 계정 관리(역할·노드별 권한·잠금해제·허용IP·2FA초기화·삭제), 타이틀/유휴시간/Host 빌드 버전 조회 및 버전 표기 ON/OFF 설정(`/app/data/settings.json`) |

### Agent Node API (`:9000`)

| 메서드 & 경로 | 설명 |
| :--- | :--- |
| `GET /health` | 에이전트 상태 및 이미지 빌드 버전(`version`, `builtAt`, `variant`) 확인 (공개 헬스 체크) |
| `GET /api/containers` | 전체 컨테이너, Compose 출처, 네트워크/IP, 마운트 볼륨 목록 조회 |
| `POST /api/containers/:id/(start\|stop\|restart)` | 컨테이너 시작 · 중지 · 재시작 |
| `DELETE /api/containers/:id?force=true&v=true` | 컨테이너 삭제 및 선택적 연관 볼륨 동시 삭제 |
| `GET /api/images` / `POST /api/images/prune` | 로컬 이미지 목록 조회 및 Dangling 이미지 일괄 정리 |
| `GET /api/volumes` / `DELETE /api/volumes/:name` | 도커 볼륨·연결 컨테이너 조회 및 볼륨 삭제 |
| `GET /api/system/logs` / `GET /api/system/htop` | Docker 데몬 정보·24시간 이벤트 로그, 호스트 CPU·메모리·프로세스 조회 |
| `WS /api/containers/:id/logs?token=<wsToken>` | 컨테이너 실시간 로그 WebSocket 스트리밍 |

---

## 📁 7. 프로젝트 디렉터리 구조 및 문서

```text
.
├── Host/                   # 중앙 관제 Next.js 애플리케이션 (Node 20 Alpine)
├── Host-distroless/        # 중앙 관제 Distroless 경량/보안 버전 (standalone)
├── Agent/                  # 원격 Docker/시스템 에이전트 (Node 20 Alpine)
├── Agent-distroless/       # 원격 에이전트 Distroless 경량/보안 버전
├── docker-compose.yml      # 단일 서버 Host + Agent 통합 실행 Compose
├── USAGE.md                # Dockerfile 빌드, CLI 실행, Compose 배포 상세 가이드
├── HOST.md                 # Host Control Plane 설계 및 API 명세
├── Agent.md                # Agent Node 설계 및 API 명세
├── 보안성검토항목.md         # 사내 기술적 보호조치 기준 점검 항목
├── 보안성적용결과.md         # 보안 점검 항목별 소스코드 구현 매핑 결과서
└── AI_Idea_league/         # 사용자 매뉴얼 및 프로젝트 소개 자료
```

### 관련 문서
- 배포 및 CLI/Compose 실행 가이드: [USAGE.md](./USAGE.md)
- Host 아키텍처 상세: [HOST.md](./HOST.md) / 작업 기록: [Host_work.md](./Host_work.md)
- Agent 아키텍처 상세: [Agent.md](./Agent.md) / 작업 기록: [Agent_work.md](./Agent_work.md)
- 보안성 검토 항목 및 코드 매핑: [보안성검토항목.md](./보안성검토항목.md) · [보안성적용결과.md](./보안성적용결과.md)

---

## 🛠 8. 기술 스택 및 주요 마일스톤

- **Host Control Plane**: Next.js 14 (App Router), React 18, TypeScript, Tailwind CSS, Lucide React
- **Agent Node**: Node.js 20, Express 4, `dockerode`, `systeminformation`, `ws`, `jsonwebtoken`
- **컨테이너 런타임**: `node:20-alpine` 및 `gcr.io/distroless/nodejs20-debian11`

### 주요 개발 마일스톤
- **Phase 1 ~ 7**: Host/Agent 초기 구축, Docker Socket 연동, 컨테이너 제어, WebSocket 실시간 로그, 이미지 Prune, 멀티 노드 헬스 체크
- **Phase 8 ~ 11**: `watch_list` 암호화 영구 저장, Compose 출처/네트워크 정보 표출, 인증 게이트, 사이드바 & `All Nodes Cluster` 통합 뷰, Host 백엔드 프록시 전환
- **Phase 12 ~ 14**: 도커 볼륨 관제(`/volumes`) & 컨테이너 연관 볼륨 선택 삭제, 동적 `APP_TITLE`, 작업 이력/시스템 보안 로그/회원가입(복잡도·90일 만료·5회 잠금), 전 서버 컨테이너 API(`/api/cluster/containers`)
- **Phase 15 ~ 17**: 3단계 RBAC(`admin`/`user`/`monitor`), 호스트 `htop` 관제(`/htop`, `pid: host`), 보안성 검토 전 항목(단일 활성 세션·10분 Idle 타임아웃·TOTP 2FA·IP 화이트리스트·Step-up 재인증·AES-256-GCM·이중 해시 체인 로그·무결성 검증·정기점검·암호화 백업·SSRF/JWT 스코프 방어) 반영 및 Distroless 동기화 완료
