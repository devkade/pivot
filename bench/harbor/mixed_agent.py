"""Harbor agent for a pool that mixes Pivot arms with the U arm (run_batch.py --arm u=ultimate): each bundle's `main`
image says which harness it holds, so one Harbor job interleaves the arms and they share the contention.

    PYTHONPATH=<repo> harbor run -p <bundles> -a bench.harbor.mixed_agent:MixedAgent -o ~/.pivot-dev/bench/jobs
"""

from harbor.agents.base import BaseAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext


class MixedAgent(BaseAgent):
    @staticmethod
    def name() -> str:
        return "mixed"

    def version(self) -> str | None:
        return None

    async def setup(self, environment: BaseEnvironment) -> None:
        return None

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        result = await environment.exec(
            "if [ -f /opt/ubench/run-in-main.sh ]; then bash /opt/ubench/run-in-main.sh; else bash /opt/pivot/bench/harbor/run-in-main.sh; fi"
        )
        (self.logs_dir / "run-in-main.txt").write_text(
            f"exit {result.return_code}\n--- stdout\n{result.stdout or ''}\n--- stderr\n{result.stderr or ''}\n"
        )
