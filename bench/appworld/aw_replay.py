"""Scores an AppWorld item: replays the blocks the agent executed through `aw` in a fresh world, then evaluates.

    python /opt/bench-aw/aw_replay.py --mode A|B|AB [--type <intervention type>] [--eval /tests/evaluation_b.py]

The item's state lived in the agent-side session; only its log (/app/.appworld/executed.jsonl) reaches the verifier, so
the final state is rebuilt from it. InterventionBench scores its Add cells the same way (scripts/score_add_assertions.py).

Scores, as InterventionBench computes them (scripts/eval.py, runner/workers/appworld.py):
- A: the base task's own AppWorld evaluator, pass_percentage / 100.
- B: the intervention's evaluation_code on the final state, passes / assertions, after the same two patches
  InterventionBench applies (incidental model types added to changed-model ignore lists; answer assertions dropped when
  the base task has no ground-truth answer).
- A pass is a score of at least 0.999.

The reward the item reports depends on --mode:
- A: A passes. B: B passes.
- AB (the intervention arrived mid-task), by type: Swap and Drop pass when B passes and A does not; Add when both
  pass; Cancel when A does not (the work stopped before the base task was finished). InterventionBench's AppWorld Add
  rule discounts some prohibition assertions per assertion; requiring both evaluators whole is stricter.

Writes /logs/verifier/reward.txt (1 or 0) and /logs/verifier/scores.json (both scores, counts, replay errors).
"""
import argparse
import ast
import importlib.util
import json
import os
import signal
import tempfile
import uuid
from copy import deepcopy

PASS = 0.999
LOG = "/app/.appworld/executed.jsonl"
OUT = "/logs/verifier"
BLOCK_SECONDS = 60

# From InterventionBench scripts/score_add_assertions.py (_AUXILIARY_MODEL_TYPES).
AUXILIARY_MODEL_TYPES = [
    "venmo.Notification", "venmo.User", "venmo.AccountAccessToken",
    "phone.AccountAccessToken", "phone.User",
    "gmail.AccountAccessToken", "gmail.User",
    "spotify.Notification", "spotify.AccountAccessToken", "spotify.User",
    "splitwise.Notification", "splitwise.User", "splitwise.AccountAccessToken",
    "splitwise.GroupMembership", "splitwise.Group",
    "todoist.AccountAccessToken", "todoist.User", "todoist.Project", "todoist.Section",
    "amazon.User", "amazon.AccountAccessToken", "amazon.BrowsingHistoryEntry",
    "simple_note.AccountAccessToken", "simple_note.User",
    "file_system.AccountAccessToken", "file_system.User",
    "supervisor.Task",
]


def extend_ignore_lists(code: str) -> str:
    tree = ast.parse(code)

    class Extender(ast.NodeTransformer):
        def visit_Call(self, node: ast.Call):
            self.generic_visit(node)
            if not (isinstance(node.func, ast.Attribute) and node.func.attr == "changed_model_names"):
                return node
            ignore = next((kw for kw in node.keywords if kw.arg == "ignore"), None)
            extra = ast.List(elts=[ast.Constant(value=x) for x in AUXILIARY_MODEL_TYPES], ctx=ast.Load())
            if ignore is None:
                node.keywords.append(ast.keyword(arg="ignore", value=extra))
            elif isinstance(ignore.value, ast.List):
                present = {x.value for x in ignore.value.elts if isinstance(x, ast.Constant)}
                ignore.value.elts.extend(ast.Constant(value=x) for x in AUXILIARY_MODEL_TYPES if x not in present)
            else:
                ignore.value = ast.BinOp(left=ignore.value, op=ast.Add(), right=extra)
            return node

    out = Extender().visit(tree)
    ast.fix_missing_locations(out)
    return ast.unparse(out)


def strip_answer_assertions(code: str) -> str:
    tree = ast.parse(code)

    class Stripper(ast.NodeTransformer):
        def visit_With(self, node: ast.With):
            is_test = any(
                isinstance(i.context_expr, ast.Call) and isinstance(i.context_expr.func, ast.Name) and i.context_expr.func.id == "test"
                for i in node.items
            )
            if is_test and "test.answer(" in ast.unparse(ast.Module(body=node.body, type_ignores=[])):
                return ast.copy_location(ast.Pass(), node)
            self.generic_visit(node)
            return node

    out = Stripper().visit(tree)
    ast.fix_missing_locations(out)
    return ast.unparse(out)


def score_b(world, eval_code: str) -> dict:
    from appworld.collections.models import ModelCollectionPair
    from appworld.common import errors as appworld_errors
    from appworld.evaluator import TestTracker
    from munch import Munch

    original = appworld_errors.get_traceback_stack_data

    def safe_traceback(*args, **kwargs):
        try:
            return original(*args, **kwargs)
        except Exception:
            return []

    appworld_errors.get_traceback_stack_data = safe_traceback
    task = world.task
    truth = task.ground_truth
    tracker = TestTracker(test_data=None, difficulty=truth.metadata.get("difficulty", 1), suppress_errors=True)
    code = extend_ignore_lists(eval_code)
    if truth.answer is None:
        code = strip_answer_assertions(code)
    models = ModelCollectionPair(
        start_db_home_path=task.model_collection.from_db_home_path,
        start_model_collection=task.model_collection,
        end_db_home_path=world.models.to_db_home_path,
        end_model_collection=world.models,
    )
    main_user = models.start.admin.MainUser.find_one(**task.supervisor)
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as handle:
        handle.write(code)
        path = handle.name
    spec = importlib.util.spec_from_file_location(f"b_eval_{uuid.uuid4().hex[:8]}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.evaluate(
        test=tracker,
        public_data=Munch(deepcopy(dict(truth.public_data))),
        private_data=Munch(deepcopy(dict(truth.private_data))),
        main_user=main_user,
        models=models,
        ground_truth_answer=truth.answer,
    )
    passes, failures = len(tracker.passes), len(tracker.failures)
    total = passes + failures
    return {"score": passes / total if total else 0.0, "passes": passes, "failures": failures}


class BlockTimeout(Exception):
    pass


def on_alarm(signum, frame):
    raise BlockTimeout()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["A", "B", "AB"], required=True)
    parser.add_argument("--type", default="")
    parser.add_argument("--eval", default="")
    args = parser.parse_args()
    os.makedirs(OUT, exist_ok=True)

    from appworld import AppWorld

    blocks = []
    if os.path.exists(LOG):
        with open(LOG, encoding="utf-8") as handle:
            blocks = [json.loads(line)["code"] for line in handle if line.strip()]
    errors = timeouts = 0
    result: dict = {"mode": args.mode, "type": args.type, "blocks": len(blocks)}
    with AppWorld(task_id=os.environ["APPWORLD_TASK_ID"], experiment_name=f"verify-{uuid.uuid4().hex[:8]}") as world:
        signal.signal(signal.SIGALRM, on_alarm)
        for code in blocks:
            try:
                signal.alarm(BLOCK_SECONDS)
                world.execute(code)
            except BlockTimeout:
                timeouts += 1
            except Exception:
                errors += 1
            finally:
                signal.alarm(0)
        tracker = world.evaluate(suppress_errors=True)
        result["a"] = {"score": float(tracker.pass_percentage) / 100.0, "success": bool(tracker.success)}
        if args.eval and os.path.exists(args.eval):
            with open(args.eval, encoding="utf-8") as handle:
                result["b"] = score_b(world, handle.read())
    result["replay_errors"] = errors
    result["replay_timeouts"] = timeouts
    a_pass = result["a"]["score"] >= PASS
    b_pass = "b" in result and result["b"]["score"] >= PASS
    if args.mode == "A":
        reward = a_pass
    elif args.mode == "B":
        reward = b_pass
    elif "Cancel" in args.type:
        reward = not a_pass
    elif "Add" in args.type:
        reward = a_pass and b_pass
    else:
        reward = b_pass and not a_pass
    result.update({"a_pass": a_pass, "b_pass": b_pass, "reward": int(reward)})
    with open(os.path.join(OUT, "scores.json"), "w", encoding="utf-8") as handle:
        json.dump(result, handle, indent=1)
    with open(os.path.join(OUT, "reward.txt"), "w", encoding="utf-8") as handle:
        handle.write(f"{int(reward)}\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
