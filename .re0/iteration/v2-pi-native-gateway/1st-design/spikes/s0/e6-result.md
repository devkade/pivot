# E6: Pivot plugin을 Chord facet으로 싣고 hot reload

## 질문

ADR 0006은 "plugin은 별도 패키지의 Chord facet이고, registry에 설치해 이름으로 고르며, Pivot을 재시작하지 않고 hot reload한다. Durable extension은 Chord(`durableRegistry`)로 기여한다"고 정했다. 이전 조사(`pi-plugin-structure.md`, round-4 노트)는 chord의 `PluginRef = Facet | string | URL`을 보고 단일 프로세스 Chord host가 값어치가 있는지 의심했다. pi-durable 1.5.0은 `registryReader(value, context)`를 추가했다. 한 Node 프로세스 안에서 다음을 코드로 답한다.

1. Chord host가 로컬 모듈 파일의 plugin facet을 로드해서 (a) host가 정의한 Pivot plugin registry(`이름 -> start()를 가진 객체`)에 항목을, (b) Durable extension(도구)을 기여할 수 있는가. Harness가 registry를 통해 그 도구를 부르는가.
2. Harness가 열려 있는 동안 facet을 v2로 교체하면, 이미 실행 중인 도구 호출은 v1로 끝나고 다음 phase/도구 호출은 v2를 쓰는가.
3. 인프로세스로 안 되는 부분이 있으면 정확한 실패 내용을 적고, 대비책(`createRegistry()`의 `install()`이 이름으로 extension을 교체)으로 같은 v1 -> v2 교체를 보인다.

## 방법

- 파일: `s0/e6.ts`(실행 스크립트), `s0/e6-plugins/tokens.ts`(core facet과 registry token 2개), `e6-plugins/greeter.v1.ts`, `greeter.v2.ts`, `greeter.v3-broken.ts`(setup에서 throw). `e6-plugins/greeter.ts`는 `e6.ts`가 버전 파일을 복사해 만드는 live 파일이다(마지막 복사본은 v2). 실행: `cd s0 && node e6.ts`, 종료 코드 0, 출력은 `/tmp/e6.out`.
- API 확인(타입 정의 기준): `registryReader`는 루트 `@earendil-works/chord`가 아니라 **`@earendil-works/chord/next`**(Chord v2)의 `RegistryValue<RegistrySnapshot>`를 받는다(`pi-durable/dist/harness/registry-reader.d.ts:registryReader`). 그래서 host는 `chord/next`의 `createHost`, token은 `defineRegistry<C, V>(name, { version })`(`chord/dist/next/registries/registry.d.ts:defineRegistry`), plugin은 `defineFacet((host, self) => ...)`와 `self.contribute(R, value)`(`chord/dist/next/host/facet.d.ts:FacetSelf.contribute`), 로드와 교체는 `host.load(facets, ctx)`와 `host.reload(facets, ctx)`(`chord/dist/next/host/host.d.ts:Host.reload`)를 썼다. 루트 API의 `PluginRef`와 `nodeLoader`는 쓰지 않았다.
- host가 정의한 token 2개(`e6-plugins/tokens.ts`):
  - `PivotPlugins`: 기여값 `Record<이름, { start(): string }>`, 합성값 이름 -> `{ plugin, value }` Map(`keyedEntries`로 중복 키를 보고).
  - `DurableExtensions`: 기여값 Durable `Extension`, 합성값 `RegistrySnapshot`. 합성 함수가 table 순서대로 새 `createRegistry()`에 `install`하고 그 `snapshot()`을 낸다. `durableRegistry`는 1.5.0에 없어서 이 합성 함수를 직접 썼다(관찰의 probe 줄).
  - 둘 다 core facet(`@pivot/core`)이 `host.serve(token, { compose })`로 제공한다.
- plugin facet `@pivot/greeter`는 `PivotPlugins`에 `{ greeter: { start } }`를, `DurableExtensions`에 도구 `greet`을 가진 extension `greeter`를 기여한다. 출력 문자열에 버전(`greeter v1: hello ...`)이 들어간다.
- Harness: `Harness.open(MemoryStorage, { models, registry: registryReader(await host.registry(DurableExtensions, ctx), ctx) }, ctx)`. 모델은 faux provider로, 사용자 입력마다 `greet`을 두 라운드 부르고(`round1`, `round2`) 끝낸다.
- 시나리오 세 번(같은 대화에서): run0은 reload 없음. run1은 v1 `greet`의 첫 호출이 실행 중에 멈춘 사이(`gate`) `host.reload`로 v2를 올린 뒤 멈춘 호출을 푼다. run2는 reload 뒤에 시작한다. 같은 시나리오를 대비책(plain `createRegistry()`, `install(v2)`가 같은 이름 extension을 교체)에도 돌렸다.
- 추가로 깨진 v3 reload, plugin 제거, `durableRegistry` 존재 여부, 루트 API registry view를 `registryReader`에 넣기를 확인했다.

## 관찰

### Q1: 로드, 기여, Harness 호출

```
=== Q1/Q2: chord host + registryReader
[host.load] failed=[]
[pivot.plugins] names=greeter from=@pivot/greeter
[pivot.plugins] start() -> greeter v1 started
--- chord registry: v1 -> v2 reload while a v1 tool call is in flight
[registry] tools before: greet@greeter
[tool] greet v1 start (round1)
[model] toolResult seen: greeter v1: hello round1
[tool] greet v1 start (round2)
[model] toolResult seen: greeter v1: hello round2
[run0] status=done
```

### Q2: 실행 중인 호출은 v1, 다음 호출은 v2

```
[tool] greet v1 start (round1)
[reload] v1 tool is in flight; swapping to v2 now
[host.reload] plugins={"added":[],"changed":["@pivot/greeter"],"removed":[]} failed=[] objects=[]
[registry] tools after swap: greet@greeter
[tool] greet v1 finish after hold (round1)
[model] toolResult seen: greeter v1: hello round1
[tool] greet v2 start (round2)
[model] toolResult seen: greeter v2: hello round2
[run1] status=done
[tool] greet v2 start (round1)
[model] toolResult seen: greeter v2: hello round1
[tool] greet v2 start (round2)
[model] toolResult seen: greeter v2: hello round2
[run2] status=done
[reader.subscribe] wake-ups so far: 1
[pivot.plugins] after reload names=greeter start() -> greeter v2 started
[pivot.plugins] start() captured before reload still -> greeter v1 started
```

### reload 실패와 제거

```
[host.reload v3] plugins={"added":[],"changed":[],"removed":[]} failed=@pivot/greeter: plugin "@pivot/greeter": v3 setup exploded
[after broken v3] tools=greet start() -> greeter v2 started
[host.reload remove] plugins={"added":[],"changed":[],"removed":["@pivot/greeter"]}
[after remove] tools=[] plugin names=[]
[chord host] onError calls: 0
```

### Q3: 없거나 맞지 않는 것

```
=== Q3 probe: what does not exist or does not fit
[probe] typeof durableRegistry: chord=undefined chord/next=undefined pi-durable=undefined
[probe] registryReader(root-API view) snapshot(): undefined, tools typeof=undefined
```

### Q3 대비책: plain registry

```
=== Q3 fallback: createRegistry().install() replaces by name
--- plain registry: install(v2) replaces extension 'greeter' by name
[registry] tools before: greet@greeter
[tool] greet v1 start (round1)
[model] toolResult seen: greeter v1: hello round1
[tool] greet v1 start (round2)
[model] toolResult seen: greeter v1: hello round2
[run0] status=done
[tool] greet v1 start (round1)
[reload] v1 tool is in flight; swapping to v2 now
[registry] tools after swap: greet@greeter
[tool] greet v1 finish after hold (round1)
[model] toolResult seen: greeter v1: hello round1
[tool] greet v2 start (round2)
[model] toolResult seen: greeter v2: hello round2
[run1] status=done
[tool] greet v2 start (round1)
[model] toolResult seen: greeter v2: hello round1
[tool] greet v2 start (round2)
[model] toolResult seen: greeter v2: hello round2
[run2] status=done
E6 done
```

## 결론

1. **한 프로세스의 Chord v2 host가 facet 파일을 로드해서 두 registry에 기여할 수 있다.** `[host.load] failed=[]`, `names=greeter from=@pivot/greeter`, `start() -> greeter v1 started`가 (a)를, `[registry] tools before: greet@greeter`가 (b)를 보인다. Harness는 `registryReader`로 받은 registry에서 도구를 찾아 불렀다: `[tool] greet v1 start (round1)` -> `[model] toolResult seen: greeter v1: hello round1`, `[run0] status=done`.
2. **hot reload는 열린 Harness 아래에서 동작하고, phase 경계로 갈린다.** 첫 도구 호출이 v1에서 실행 중일 때 `host.reload`가 `"changed":["@pivot/greeter"]`로 커밋됐고, 그 호출은 `greet v1 finish after hold`와 `toolResult seen: greeter v1: hello round1`로 v1 출력으로 끝났다. 같은 run의 다음 호출은 `[tool] greet v2 start (round2)`, `greeter v2: hello round2`로 v2를 썼고, reload 뒤 새 run은 두 라운드 모두 v2다(`[run2]` 앞 네 줄). 이 관찰은 도구 호출 한 종류에 대한 것이다. hook, 장기 task phase는 확인하지 않았다.
3. **두 registry는 한 번의 reload에 함께 바뀐다.** reload 뒤 `names=greeter start() -> greeter v2 started`이고 도구도 v2였다. `reader.subscribe` 리스너는 이 reload에서 한 번 깨어났다(`wake-ups so far: 1`). reload 전에 잡아 둔 `start` 함수는 계속 v1이다(`captured before reload still -> greeter v1 started`). 즉 table은 불변 snapshot이고 옛 참조가 새 값으로 바뀌지 않는다.
4. **깨진 plugin 코드는 그 plugin만 거부되고 이전 버전이 남는다.** `failed=@pivot/greeter: ... v3 setup exploded`, `plugins={"added":[],"changed":[],"removed":[]}`, 뒤이어 `start() -> greeter v2 started`. host의 `onError`는 한 번도 불리지 않았다(`onError calls: 0`).
5. **plugin 제거는 두 registry에서 함께 빠진다.** `"removed":["@pivot/greeter"]` 뒤 `tools=[] plugin names=[]`.
6. **인프로세스에서 막히는 부분은 없었다. 다만 문서와 코드의 틈이 둘 있다.**
   - 문서의 `durableRegistry(host, Extensions)`(chord `docs/guide.md:764`)는 코드에 없다: `typeof durableRegistry: chord=undefined chord/next=undefined pi-durable=undefined`. 실제 경로는 `registryReader(await host.registry(R, ctx), ctx)`이고, 합성 함수(`RegistrySnapshot`을 만드는 `compose`)를 앱이 쓴다. 이 스파이크는 `createRegistry()`로 만들었다(`tokens.ts:DurableExtensions`).
   - 루트 `@earendil-works/chord`의 registry view를 `registryReader`에 넣으면 던지지 않고 조용히 `undefined` snapshot을 준다(`snapshot(): undefined`). Harness가 이 값을 읽으면 `RegistryReader` 계약(`registry-reader.d.ts`: `RegistrySnapshot` 반환)이 깨진다. 루트 API와 `/next` API를 섞으면 안 된다.
7. **대비책도 같은 의미를 낸다.** plain registry에서 `install(v2)`가 같은 이름의 extension을 교체했고, 실행 중이던 v1 호출은 `greet v1 finish after hold`와 `greeter v1: hello round1`로 끝났으며, 다음 호출은 `greet v2 start (round2)`와 `greeter v2: hello round2`로 v2였다. Durable 쪽의 phase 고정 의미는 registry 구현과 무관하게 같다.

## Pivot에 주는 영향

- **ADR 0006이 가정한 동작은 인프로세스로 재현됐다.** Chord facet이 Durable 도구와 Pivot plugin 항목을 함께 기여하고, 재시작 없이 교체되며, 실행 중인 호출은 안 깨진다. "단일 프로세스 Chord host가 값어치가 있는가"에 대한 답은: Durable 의미(phase 고정)만 필요하면 plain `createRegistry()`로 충분하다(결론 7). Chord가 더 주는 것은 (i) plugin 단위 격리: 깨진 코드는 그 plugin만 거부되고 이전 버전이 남는다(결론 4), (ii) 여러 registry와 제거를 한 커밋으로 갱신(결론 3, 5), (iii) 한 reload 보고서(`ReloadReport`)다. plain registry에서 이 셋은 Pivot이 직접 짜야 한다.
- **S1a 등록 권고.** S1a는 plugin을 Chord v2(`@earendil-works/chord/next`)로 등록한다. 구성은 이 스파이크 그대로다: core facet이 `PivotPlugins`와 `DurableExtensions` 두 token을 `serve`하고, plugin facet이 `self.contribute`로 기여하며, Main Session의 Harness는 `registryReader`로 `DurableExtensions`를 받는다. Pivot 코드는 token 두 개와 `registryReader` 호출에만 닿게 두면, 문제가 생길 때 registry 생성부만 `createRegistry()` + 자체 이름 Map으로 바꿀 수 있다(결론 7이 의미 동등함을 보장한다). ADR 0006을 뒤집을 이유는 이 실험에서 나오지 않았다.
- **S1a가 직접 써야 하는 것:** `DurableExtensions`의 `compose`(문서의 `durableRegistry`는 없다), `PivotPlugins`의 `start` 호출 시점과 중복 이름 정책(`keyedEntries`의 `report`), 그리고 `/next`만 쓰고 루트 API를 섞지 않는 규칙.
- 도구 안에서 plugin의 다른 자원을 쓰려면 facet 클로저 값은 reload마다 새로 만들어진다는 점(결론 3의 captured 줄)을 설계에 넣는다. 오래 사는 상태는 plugin 밖(Pivot core, Durable 문서)에 둔다.

## 한계

- 파일 하나(`greeter.ts`)를 복사해서 `?rev=N` 쿼리로 다시 import하는 방식이다. 실제 디스크 편집, 파일 watcher, 별도 npm 패키지, `createPlugins`(`chord/dist/next-node/plugins`)의 esbuild 빌드 경로는 쓰지 않았다. `esbuild`가 `spikes/node_modules`에 없어서 이 환경에서는 돌릴 수 없다. 이 경로는 S1a 전에 별도 확인이 필요하다.
- `?rev=N`으로 import한 옛 모듈은 Node ESM 캐시에 남는다. reload를 많이 하는 장기 프로세스에서의 메모리 증가는 측정하지 않았다.
- 한 프로세스, 한 host, faux provider, MemoryStorage만 썼다. 다른 프로세스(worker)나 Chord 링크, SQLite 저장소 재시작 뒤 plugin이 정의한 Durable task가 사라지거나 버전이 바뀌는 경우(`blocked`, `missing_task`)는 확인하지 않았다.
- "다음 phase는 v2"는 Durable 도구 호출에서만 관찰했다. hook, 프롬프트 section, plugin이 기여한 task 정의의 phase 고정은 README만 읽었고 돌리지 않았다.
- 시나리오의 "실행 중인 v1 호출"은 `gate`로 사람이 멈춘 호출이다. 실제 지연 상황의 경쟁 조건은 재현하지 않았다.
- Chord 쪽 `host.reload`의 "objects" 보고(`objects=[]`)는 plugin이 객체를 serve하지 않아 비어 있다. 객체를 가진 plugin의 교체(swapped/restarted)는 확인하지 않았다.
