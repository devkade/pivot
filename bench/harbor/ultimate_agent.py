"""Harbor agent that runs Ultimate (the U arm) on a bundle's one item inside the bundle's `main` service.

The `main` image (bench/ultimate/build-image.sh) holds Node and Ultimate. As with PivotAgent, the instruction Harbor
passes is not used: the item's message comes from the session script baked into `main` (/bench/session.json), so both
arms send the same text. Ultimate's records go to /logs/agent/ultimate, which Harbor keeps in the trial directory.

    PYTHONPATH=<repo> harbor run -p <bundle> -a bench.harbor.ultimate_agent:UltimateAgent -o ~/.pivot-dev/bench/jobs
"""

from harbor.agents.base import BaseAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext


class UltimateAgent(BaseAgent):
    @staticmethod
    def name() -> str:
        return "ultimate"

    def version(self) -> str | None:
        return None

    async def setup(self, environment: BaseEnvironment) -> None:
        return None

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        result = await environment.exec("bash /opt/ubench/run-in-main.sh")
        (self.logs_dir / "run-in-main.txt").write_text(
            f"exit {result.return_code}\n--- stdout\n{result.stdout or ''}\n--- stderr\n{result.stderr or ''}\n"
        )
