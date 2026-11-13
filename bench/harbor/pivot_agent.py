"""Harbor agent that runs Pivot on a bundle's session script inside the bundle's `main` service.

The `main` image (bench/harbor/build-main-image.sh) already holds Node and Pivot, so nothing is installed per trial.
The instruction Harbor passes is not used: the session script baked into `main` (/bench/session.json) holds every
message. Pivot's own logs go to /logs/agent/pivot, which Harbor keeps in the trial directory.

    PYTHONPATH=<repo> harbor run -p <bundle> -a bench.harbor.pivot_agent:PivotAgent -o ~/.pivot-dev/bench/jobs
"""

from harbor.agents.base import BaseAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext


class PivotAgent(BaseAgent):
    @staticmethod
    def name() -> str:
        return "pivot"

    def version(self) -> str | None:
        return None

    async def setup(self, environment: BaseEnvironment) -> None:
        return None

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        result = await environment.exec("bash /opt/pivot/bench/harbor/run-in-main.sh")
        (self.logs_dir / "run-in-main.txt").write_text(
            f"exit {result.return_code}\n--- stdout\n{result.stdout or ''}\n--- stderr\n{result.stderr or ''}\n"
        )
