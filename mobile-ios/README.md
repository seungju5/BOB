# 밥뭇나 (Warming Up) 아이폰 상시 걸음수 앱 설치 가이드

Capacitor 기반 iOS 앱(`mobile-ios`)을 Mac의 Xcode로 실기기 iPhone에 설치하는 단계별 체크리스트입니다.  
걸음수 플러그인(`@bapmunna/phone-steps`)은 **HealthKit 우선 + CoreMotion(`CMPedometer`) 자동 폴백**을 지원합니다.

---

## Step 0 — 왜 웹(Safari)이 아니라 아이폰 앱 설치가 필요한가?

- iOS 보안 정책상 **웹(Safari)**은 화면을 잠그면 모션 센서가 즉시 멈춰 백그라운드 걸음수 측정이 불가능합니다.
- **설치형 아이폰 앱**은 Apple 건강(HealthKit) 또는 iPhone 내장 **CoreMotion(`CMPedometer`) 만보기**와 직접 연동되어 화면을 꺼도 24시간 자동 기록됩니다.

---

## Step 1 — Mac App Store에서 Xcode 설치 및 경로 연결

- [ ] **Mac App Store**에서 **Xcode** 검색 후 설치 (설치 후 Xcode를 1회 실행해 기본 구성 요소 설치 완료)
- [ ] 터미널에서 Xcode 경로 연결 및 라이선스 동의:

```bash
sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
sudo xcodebuild -license accept
xcodebuild -version
```

---

## Step 2 — Xcode 프로젝트 열기

작업 폴더(프로젝트 상위 디렉터리)에서 원하는 버전의 `.xcodeproj`를 엽니다.

- [ ] **최신 `dc074cd` (`워밍이의 산책` UI) 실행 시**:
  ```bash
  open warming-up-latest/mobile-ios/ios/App/App.xcodeproj
  ```
- [ ] **기본 저장소(`warming-up`) 실행 시**:
  ```bash
  open warming-up/mobile-ios/ios/App/App.xcodeproj
  ```

---

## Step 3 — Apple ID 서명 선택 (유료 vs 무료)

| 서명 계정 유형 | Entitlements 파일 | 걸음수 측정 방식 |
| --- | --- | --- |
| **유료 Apple Developer 계정** (기본값) | `App/App.entitlements` | Apple HealthKit + Background Delivery (24시간 상시) |
| **무료 개인 Apple ID (Personal Team)** | `App/App.personal-team.entitlements` | CoreMotion `CMPedometer` 하드웨어 만보기 (24시간 상시) |

### 공통 서명 설정
- [ ] Xcode 좌측 프로젝트 네비게이터 최상단 **App** 클릭 → **TARGETS → App** 선택
- [ ] **Signing & Capabilities** 탭:
  - **Automatically manage signing** 체크
  - **Team**에서 본인 Apple ID 선택 *(미등록 시 `Add an Account…`로 로그인)*
  - **Bundle Identifier**를 고유 값으로 변경 *(예: `com.yourname.bapmunna.dev`)*

### A. 유료 Apple Developer 계정
- [ ] 기본값(`App/App.entitlements`)을 그대로 유지합니다. *(HealthKit + Background Delivery 자동 활성화)*

### B. 무료 개인 Apple ID (Personal Team) — 1줄만 변경
무료 개인 계정은 HealthKit 프로비저닝을 지원하지 않으므로 아래 1줄만 변경하면 **CoreMotion `CMPedometer` 24시간 하드웨어 상시 만보기**가 즉시 동작합니다.

- [ ] **TARGETS → App → Build Settings** 탭 → 검색창에 `Code Signing Entitlements` 입력
- [ ] `Code Signing Entitlements`(`CODE_SIGN_ENTITLEMENTS`) 값을 아래로 변경:
  ```text
  App/App.personal-team.entitlements
  ```
- *(유료 계정으로 전환 시 `App/App.entitlements`로 되돌리면 HealthKit 모드로 즉시 복귀합니다.)*

---

## Step 4 — 아이폰 연결 후 ▶ Run & 신뢰 허용

- [ ] iPhone을 USB로 Mac에 연결하고 iPhone 팝업에서 **이 컴퓨터 신뢰** 탭
- [ ] *(iOS 16 이상 최초 1회)* iPhone **설정 → 개인정보 보호 및 보안 → 개발자 모드** 활성화 후 재시동
- [ ] Xcode 상단 실행 대상에서 연결된 **본인 iPhone** 선택 후 **▶ (Run, `⌘R`)** 클릭
- [ ] 설치 후 앱 실행이 차단되면 iPhone에서 개발자 앱 신뢰 허용:
  - **아이폰 설정 → 일반 → VPN 및 기기 관리 → 개발자 앱 → 본인 Apple ID 선택 → 신뢰**
- [ ] 홈 화면에서 **밥뭇나** 앱 실행 → 최초 1회 **동작 및 피트니스**(또는 **건강**) 권한 허용
- [ ] 완료! 이후 별도 버튼 없이 화면을 꺼도 24시간 걸음수가 자동 측정·반영됩니다.

---

## 런타임 동작 및 데이터 원칙

- **자동 폴백**: HealthKit 엔타이틀먼트 누락 또는 미지원 시 자동으로 CoreMotion `CMPedometer`로 전환되어 오늘 자정부터 현재까지의 실제 하드웨어 걸음수를 조회합니다.
- **임의 값 생성 금지**: 권한 거부(`permission-denied`), 기기 제한(`permission-restricted`), 데이터 없음(`no-data`) 시 가짜 걸음수나 임의의 `0`걸음을 생성하지 않습니다.
