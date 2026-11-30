# Agent systems 비교 조사

Ragna 관점의 일곱 공식 저장소 비교. 외부 출처 없이 각 pinned commit의 source/docs/tests/schema만 조사했다. 테스트는 읽기만 했으며 실행하지 않았다. 시작은 [종합 비교 v2](./comparison-v2.md)와 그 [검증](./comparison-v2-verification.md), 이후 각 저장소 보고서와 검증 메모 순으로 읽는다. 기존 네 저장소의 architecture.md는 나중에 같은 pinned SHA 기준으로 추가되었다.

## 저장소와 고정 커밋

| Repository | 공식 URL / 조사 SHA | 보고서 | 검증 | 아키텍처 |
|---|---|---|---|---|
| TypeClaw | [typeclaw/typeclaw](https://github.com/typeclaw/typeclaw) — `9b93be0ca303f92a13550a74f16d1101364a5c2a` | [report](./typeclaw/report.md) | [verification](./typeclaw/verification.md) | [architecture](./typeclaw/architecture.md) |
| ZeroClaw | [zeroclaw-labs/zeroclaw](https://github.com/zeroclaw-labs/zeroclaw) — `30fabebc7056dd38a946aaa7c47696d10253416d` | [report](./zeroclaw/report.md) | [verification](./zeroclaw/verification.md) | [architecture](./zeroclaw/architecture.md) |
| Hermes Agent | [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) — `63d0b94120027d487c9a5235b9ec64b696af1b26` | [report](./hermes-agent/report.md) | [verification](./hermes-agent/verification.md) | [architecture](./hermes-agent/architecture.md) |
| OpenClaw | [openclaw/openclaw](https://github.com/openclaw/openclaw) — `aee313609a4d3d01185905f60089daa744fec7c2` | [report](./openclaw/report.md) | [verification](./openclaw/verification.md) | [architecture](./openclaw/architecture.md) |
| OpenBot | [nightly-labs/openbot](https://github.com/nightly-labs/openbot) — `5a3d08067ccda426ca16b05830ba5030f1555110` | [report](./openbot/report.md) | [verification](./openbot/verification.md) | [architecture](./openbot/architecture.md) |
| OpenMausBot | [milind-soni/OpenMausBot](https://github.com/milind-soni/OpenMausBot) — `7e28ea4174e1bd8e23175293862f011c469eb453` | [report](./openmausbot/report.md) | [verification](./openmausbot/verification.md) | [architecture](./openmausbot/architecture.md) |
| Rakazo | [elie222/rakazo](https://github.com/elie222/rakazo) — `ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08` | [report](./rakazo/report.md) | [verification](./rakazo/verification.md) | [architecture](./rakazo/architecture.md) |

## 커버리지와 읽는 순서

1. [comparison-v2.md](./comparison-v2.md): 일곱 저장소 종합 비교, 검증은 [comparison-v2-verification.md](./comparison-v2-verification.md).
2. [supervisor-bot/ragna-delta.md](./supervisor-bot/ragna-delta.md): Ragna 관점의 supervisor 차이 정리.
3. [comparison.md](./comparison.md): 4-system baseline — 용어 지도, 공통 책임과 상이 구현, runtime/state/recovery/supervision/plugins/integrations/profiles/observability/resources 비교, 추적 시나리오, portability·negative corpus, Ragna 후보/미결 질문.
4. 각 `report.md`: 조사자가 정리한 코드 경로·상태 소유권·테스트(읽기 전용)와 검색 범위.
5. 각 `verification.md`: 독립 검증자의 corrections, 범위 한정, 미해결 사항.
6. 각 `architecture.md`: pinned source 기준 아키텍처 정리.
7. 각 저장소의 `slice-1.md`–`slice-6.md`: 근거 수집 노트. 이들은 pinned source를 대신하지 않는다.

비교 범위는 지정된 네 commit과 조사된 source/docs/tests/schema 경로로 제한되며 exhaustive repo audit이나 runtime 검증이 아니다. 중요한 부정 진술은 “inspected paths에서 확인되지 않음”으로 한정한다. RAM/performance/security 보장이나 테스트 통과를 주장하지 않는다. Ragna M1은 chat+single task+기본 operational/chat/status/trace observability, M2는 합의된 independent lanes와 criteria 기반 pre/post 검증 및 changed-criteria propagation 요구, M3의 독립 lightweight profile gateways는 잠정 범위다. Lane supervisor/subagents 및 heterogeneous executors는 후보, integrations의 M2/M3 배치는 미결이다. 이 자료는 채택 계획이 아니다.

## Reproduce a dependency graph

In the system’s report directory, set `checkout` to a local copy of the upstream repository at the pinned revision and run:

```sh
git -C "$checkout" rev-parse HEAD  # Compare with the sha in the artifact.
node architecture-deps.mjs "$checkout" > deps-reproduced.json
cmp deps-reproduced.json architecture-deps.json
```

Each `architecture-deps.json` records the upstream `repo`, the source revision `sha`, and a portable `command` template. Substitute the path to your checkout for `<checkout>`; the template does not record an actual invocation or host path. The `units`, `edges`, `cycles`, `external_top`, and `notes` fields describe the measurement. The scanners read upstream files as text rather than running upstream code.
