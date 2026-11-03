# S0 E3: 저장소 오류 뒤 재개 (reopening after a storage error)

## 질문

pi-durable 1.5.0에서 SQLite 저장소에 I/O 오류를 주입했을 때 다음을 확인한다.

1. commit 하나가 I/O 오류로 거부되면 `harness.closed`는 무엇으로 settle하고, `HarnessOptions.onReport`는 무엇을 받는가.
2. 호스트가 같은 파일에 새 Harness를 열고 `resume()`을 부르면, 잠들어 있던 background task가 끝까지 가는가.
3. reopen 뒤 같은 `requestId`로 입력을 다시 내면 dedupe되는가 (submission id, 모델 호출 수).
4. 실패한 commit은 reopen 뒤 적용되었는가.

## 방법

- `s0/e3.ts`는 `openNodeSqliteStorage("/tmp/e3-<mode>.sqlite")`를 Proxy로 감싼다. `commit()`은 8번 성공한 뒤 다음 호출에서 `disk I/O error (injected)`로 거부한다. `publishing()` 등 나머지 메서드는 원본에 그대로 넘긴다.
- mode `drop`: 실패한 commit은 SQLite에 닿기 전에 거부된다.
- mode `applied`: 실패한 commit을 SQLite에 먼저 기록한 뒤 거부한다.
- 1차 Harness에서 입력 하나를 끝내고 `Sleepy` task(150ms 간격 sleep, 4단계 뒤 completed)를 만든다. 그다음 실패를 무장한다.
- 호스트 reopen 루프: 같은 파일, 같은 registry와 models로 `Harness.open`을 다시 부르고, `root()`로 root를 얻은 뒤 `resume()`을 호출한다. 이어서 `waitForTask`로 task를 기다리고, 같은 `requestId`로 `submit`한다.
- 실행: `cd spikes/s0 && node e3.ts` (exit 0).

## 관찰

실행 출력 전문 (`node e3.ts`, exit 0):

```
### mode=drop
first submission status                      "done"
armed: fail at successful-commit count       8
Q1 harness.closed                            {"kind":"failed","error":"disk I/O error (injected)"}
Q1 onReport                                  [{"kind":"storage_failed","error":"disk I/O error (injected)"}]
Q1 failed commit index / write keys          {"failedAt":8,"batches":[["type+value"]]}
Q4 stored task state at reopen (before resume) {"status":"sleeping","checkpoint":{"phase":"step","n":1}}
Q2 final state                               {"status":"terminal","outcome":{"status":"completed","result":{"steps":4}}}
Q2 final task record                         "terminal"
Q3 submission ids [first, resubmit]          [8,8]
Q3 same submission id                        true
Q3 resubmit status                           "done"
Q3 model calls [before, after resubmit]      [1,1]

### mode=applied
first submission status                      "done"
armed: fail at successful-commit count       8
Q1 harness.closed                            {"kind":"failed","error":"disk I/O error (injected)"}
Q1 onReport                                  [{"kind":"storage_failed","error":"disk I/O error (injected)"}]
Q1 failed commit index / write keys          {"failedAt":8,"batches":[["type+value"]]}
Q4 stored task state at reopen (before resume) {"status":"pending","checkpoint":{"phase":"step","n":1}}
Q2 final state                               {"status":"terminal","outcome":{"status":"completed","result":{"steps":4}}}
Q2 final task record                         "terminal"
Q3 submission ids [first, resubmit]          [8,8]
Q3 same submission id                        true
Q3 resubmit status                           "done"
Q3 model calls [before, after resubmit]      [1,1]
```

## 결론

- Q1: `harness.closed`는 `{"kind":"failed","error":"disk I/O error (injected)"}`로 settle한다 (관찰, 두 mode 모두 동일). `onReport`는 정확히 한 번 `{"kind":"storage_failed", ...}` report를 받는다 (관찰, `harness/types.d.ts`의 `ReportInfo` `storage_failed` 정의와 일치).
- Q2: reopen 후 `resume()`하면 task가 `terminal`, `completed`, `steps: 4`로 끝난다 (관찰, 두 mode 모두). 재개는 저장된 checkpoint에서 이어진다.
- Q3: 같은 `requestId`로 다시 낸 입력은 submission id `8`을 그대로 받고 (`same submission id true`), 모델 호출 수는 `[1,1]`로 늘지 않는다 (관찰). dedupe된다.
- Q4: 두 mode의 reopen 직후 상태가 다르다. `drop`은 `sleeping`, `applied`는 `pending`이다 (관찰). 다만 두 mode 모두 `checkpoint`는 `{"phase":"step","n":1}`로 같고, 실패한 commit 안의 내용은 읽지 않았다. 따라서 "실패한 commit이 적용되었다"고 확정할 수 없다. 상태 차이는 적용 여부를 보여 주는 신호로만 본다.

## Pivot에 주는 영향

호스트 reopen 루프의 형태는 아래와 같다. 실패 시 같은 파일과 같은 registry, models로 다시 연다.

```ts
const h = await Harness.open(await openNodeSqliteStorage(path), { models, registry, onReport }, ctx);
const root = await h.root(ctx);
h.resume();
// 입력은 같은 requestId로 다시 낸다. 중복 submit은 같은 submission을 돌려준다.
```

- 실패 감지는 `h.closed`에서 `kind === "failed"`를 본다. `onReport`는 `storage_failed`로 기록만 한다.
- 재개는 `resume()`만으로 충분하다 (Q2). 실패한 commit 적용 여부를 Pivot이 따로 복구할 필요는 없다고 보이지만, Q4의 상태 차이는 아직 해석이 필요하다.
- 같은 `requestId` 재제출은 안전한 재시도 수단이다 (Q3).

## 한계

- Q4는 확정하지 못했다. 실패한 commit이 어떤 document를 쓰려 했는지 읽지 않았고, reopen 뒤 그 document 내용과 비교하지 않았다. `pending`/`sleeping` 차이의 원인도 확인하지 않았다.
- 실패는 8번째 commit에 한 번만 주입했다. 다른 commit 지점(예: 입력 직후, task 종료 직전)이나 여러 번 반복되는 오류는 다루지 않았다.
- 모델은 faux provider다. 실제 provider 호출 실패는 다루지 않았다.
- `publishing()` 전달은 Proxy로 원본에 바인딩했으며, 실행 중 별도 검증은 하지 않았다.
- LSP 진단은 타임아웃으로 결과를 얻지 못했다. 실제 확인은 `node e3.ts` 실행(exit 0)으로만 했다.
