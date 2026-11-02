# OpenClaw slice 4 — plugins / integrations / auth boundaries

## 범위와 근거 규칙

대상은 사용자가 지정한 OpenClaw 공식 저장소의 고정 커밋 `aee313609a4d3d01185905f60089daa744fec7c2`이다. 로컬 clone의 HEAD가 해당 SHA와 일치했고 작업 트리는 clean이었다. `pnpm-workspace.yaml`은 루트, `ui`, `packages/*`, `extensions/*`, `examples/*`, `tools/solid-lint`를 workspace로 포함한다. 이 파일은 프로젝트 경계/패키지 관리 구성을 보여줄 뿐 통합 기능의 런타임 활성화나 격리를 증명하지 않는다. [workspace declaration](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/pnpm-workspace.yaml#L1-L4)

이 노트는 소스·문서·테스트를 읽은 정적 조사다. 코드를 실행하거나 테스트를 돌리지 않았다. 테스트 설명은 “테스트가 검증하도록 작성된 것”이지 실행 결과가 아니다. 아래는 실제 구현 호출 흐름이 확인된 범위만 기술하며, 일부 테스트 경로를 읽지 않은 경우 별도 표기한다.

## 책임 지도

- `pnpm-workspace.yaml`은 여러 workspace 경로를 선언한다. Plugin 런타임의 주 책임은 `src/plugins/`에 분산되어 있다. `gateway-startup-plugin-loader.ts`는 plugin metadata snapshot과 registry에서 Gateway startup plan을 해석하며, `registry.ts`는 registry state·domain registrar·scoped runtime·API를 조립한다. [startup planning](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L33-L70) [registry composition](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L30-L49)
- `registry-registrars.ts`는 제공 기능별 검증·등록·소유권 연결을 한다. 예를 들어 Decision Provider 등록은 ID/version/function 및 manifest contract 소유 여부를 검사하고, host를 생성해 registry에 넣으며 PluginInstance dispose와 gateway service stop에 연결한다. [decision registration](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry-registrars.ts#L20-L59)
- API facade와 `PluginInstance`/cache는 plugin-scoped 호출 및 리소스 수명에 관여한다. registry 조립 코드가 각 API를 `instrumentPluginInstanceApi`로 감싸고, instance 정보가 없으면 registry를 소유한 새 `PluginInstance`를 만든다. [scoped API construction](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L34-L49)
- Plugin config, activation, gateway integration, provider auth, 각 채널/확장 구현은 모두 같은 것으로 취급하면 안 된다. workspace 구성은 경계만 정의하며, 개별 runtime 경로는 별도 모듈에서 확인해야 한다. 본 조사는 요청의 starting path에서 시작해 plugin startup/registry까지 제한적으로 따라갔으며 모든 extension/channel 구현을 감사하지 않았다.

## 호출 흐름

### 1) Gateway 시작 시 plugin plan 구성

`loadGatewayStartupPluginPlanWithMetadata`는 `activationSourceConfig ?? config`를 metadata snapshot의 설정으로 삼는다. snapshot을 전달받지 않았다면 metadata/index/discovery를 해석하고, 이때 plugin ID scope 입력으로 config, activation source, env, worker provider IDs, platform 등을 전달한다. 이후 `resolveGatewayStartupPluginPlanFromRegistry`에 config와 snapshot에서 얻은 index/manifestRegistry/discovery/normalizer 등을 넘겨 plan을 만든다. 반환값에는 plan, metadata snapshot, plan 계산 시간값이 포함된다. 이 경로는 **계획 해석**이며 이 함수 본문은 plugin 코드 실행을 하지 않는다. [metadata and plan resolution](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L33-L70)

### 2) Plugin API가 contribution을 등록

`createPluginRegistry`는 registry state와 registrars/runtime resolver/API factory를 조립한다. `createApi`는 record snapshot을 보관한 뒤 factory에서 API를 만들고 instance-scoped instrumentation을 적용한다. registrar의 Decision Provider 경로에서는 입력 형태와 manifest의 `contracts.decisionProviders` ownership, ID 중복을 검사한 뒤 `DecisionProviderHost`를 생성해 registry에 삽입한다. Plugin instance의 dispose 시 `host.stop()`을 호출하게 하고, registry service에도 stop 함수를 노출한다. 따라서 등록/실행 수명은 단일 object가 아니라 plugin record, host, instance lifecycle, gateway services 사이에 묶여 있다. [API assembly](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L34-L49) [validation and ownership](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry-registrars.ts#L20-L59)

### 3) 실패한 등록의 rollback

`rollbackPluginGlobalSideEffects`는 runtime record를 revoke하고 registry contribution을 다시 projection한 다음, API 생성 시 보관한 record snapshot으로 mutable record를 되돌린다. plugin instance가 있으면 cache retirement를 준비한다. inspection resource owner가 존재하면 rollback을 위임하는데, 주석은 invalid async registration이 같은 inspection의 sibling resources를 계속 사용할 수 있기 때문이라고 설명한다. inspection owner가 없으면 retire 비동기 실패를 diagnostic warning으로 기록한다. 즉 실패 정리는 “무조건 즉시 모든 리소스를 닫는다”로 단순화되지 않는다. [rollback ordering and cleanup](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L51-L79)

## 증거 기반 발견

1. **Workspace에 선언됐다는 사실은 통합 런타임을 증명하지 않는다.** Root와 extensions 등이 workspace로 묶이지만, 해당 선언만으로 extension이 설치/활성화됐거나 gateway에서 연결됐다고 말할 수 없다. [workspace paths](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/pnpm-workspace.yaml#L1-L4)
2. **Startup inventory와 활성 plan은 서로 다른 입력/단계가 있다.** metadata snapshot은 activation source config로 생성할 수 있지만 최종 plan은 현재 config와 activation source config 모두에 접근한다. 그러므로 계획을 단순한 manifest scan이나 현재 설정 하나의 결과로 환원하면 정보가 빠진다. [snapshot/plan inputs](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L33-L69)
3. **Registry는 plugin contribution을 강타입 ownership gate와 연결한다.** Decision Provider의 정상 형태만으로는 등록이 충분하지 않고 record의 계약 ownership 선언과 전역 중복 여부도 확인한다. 이후 registry/service 수명에 연결한다. 이는 선언적 ownership과 실제 등록을 분리하는 예다. [registrar checks and mutation](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry-registrars.ts#L24-L59)
4. **Plugin API는 scoped instance boundary를 갖는다.** 등록 API를 instrument하고 instance를 찾아 연결하거나 생성한다. 다만 해당 코드만으로 모든 API 호출의 격리·보안 속성이나 plugin별 계정 분리를 주장할 수 없다. [instance API wrapping](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L40-L49)
5. **Rollback은 mutation, projection, runtime revoke, resource retire를 함께 다룬다.** 실패 시 record snapshot 복구뿐 아니라 이미 수행된 전역 side effect와 cache resource 정리를 시도한다. 정리 오류는 warning diagnostic이고, 호출부 밖의 재시도 여부는 이 경로에서 확인되지 않았다. [rollback path](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L51-L79)
6. **Resource cleanup에는 동시성/inspection 경계가 고려되어 있다.** 주석상 invalid async registration rollback 때 sibling resource가 여전히 사용될 수 있으므로 inspection resource manager가 rollback 처리에 참여한다. 실제 race가 어떤 스케줄에서 발생하는지 런타임 실험은 하지 않았다. [inspection rollback caveat](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L60-L69)
7. **Service stop과 instance dispose 양쪽에 stop 연결이 보인다.** Decision host는 instance dispose callback과 registry service의 stop 경로 양쪽에 연결된다. 이 코드만으로 중복 stop의 idempotency나 모든 종료 순서를 보장한다고 볼 수 없다. [dual lifecycle hookup](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry-registrars.ts#L47-L59)

## 테스트, 한계 및 검색 범위

시작 경로 `pnpm-workspace.yaml`은 설정 파일이며 직접 동작 테스트가 아니다. `src/plugins/`에서 registry 및 관련 테스트 파일 경로를 확인했으나 이 짧은 조사에서는 각 테스트 본문을 읽거나 실행하지 않았다. 따라서 위 흐름에 대응하는 테스트 assertion을 제시하지 않으며, 테스트 커버리지를 확인했다고 표현하지 않는다. 테스트를 읽지 않은 만큼 registrar validation, rollback 실패, lifecycle stop에 대한 커버리지는 미확정이다.

읽은 범위: pinned commit의 `pnpm-workspace.yaml`, `src/plugins/gateway-startup-plugin-loader.ts`, `src/plugins/registry.ts`, `src/plugins/registry-registrars.ts`, `src/plugins/registry-state.ts` 일부. 추가로 plugin 및 test 파일 경로 목록을 검색했다. 깊게 추적하지 않은 범위: 실제 Gateway에서 startup plan을 소비해 plugin module을 import/evaluate하는 전 구간, extension별 browser/mail/calendar 구현과 인증 저장소, provider credential resolution의 end-to-end call site, config schema 전체, plugin installation/distribution, Gateway RPC auth 적용, 각 테스트 본문 및 CI 실행 결과. 따라서 “auth가 없다”, “plugin이 안전하다”, “integration이 연결된다”는 결론은 낼 수 없다. 확정 가능한 부정 진술은 위에 인용한 개별 함수 본문이 다루지 않는 범위에만 한정한다.

## Ragna 비교 렌즈 — 채택 제안 아님

비교 후보는 startup inventory/plan과 plugin execution을 구분하는 seam, 명시적 registry ownership validation, 그리고 실패 시 snapshot 복구와 resource lifecycle을 묶는 구조다. counterexample도 있다. 큰 registry가 lifecycle/registration/resource 책임을 여러 domain helper로 분산하면 작은 Pi-package gateway에는 과도한 표면이 될 수 있으며, 두 개의 stop 경로가 존재한다는 것만으로 쉬운 재시작/취소 모델이 증명되지 않는다. 이를 Ragna에 채택할 근거로 보지 말고, Ragna가 plugin 활성화·등록·cleanup 각각의 owner와 실패 의미를 명시하는지 비교할 체크 질문으로만 둔다. 근거는 startup planning, registry assembly, rollback, provider lifecycle 코드다. [plan](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L33-L70) [registry and rollback](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L30-L79) [registrar lifecycle](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry-registrars.ts#L43-L59)
