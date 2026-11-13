"""The item's AppWorld session: one world for $APPWORLD_TASK_ID, fed code by `aw` over a Unix socket, one call at a time.

Every executed block is appended to $AW_LOG (default /app/.appworld/executed.jsonl), in the item's working directory,
so the verifier can replay the same blocks in a fresh world and score the final state: the item's state lives in this
process, and only the working directory reaches the verifier.
"""
import json
import os
import socket
import time

from appworld import AppWorld

SOCKET = "/tmp/aw.sock"
LOG = os.environ.get("AW_LOG", "/app/.appworld/executed.jsonl")


def main() -> None:
    task_id = os.environ["APPWORLD_TASK_ID"]
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    world = AppWorld(task_id=task_id, experiment_name="pivot-bench")
    if os.path.exists(SOCKET):
        os.unlink(SOCKET)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(SOCKET)
    server.listen(8)
    count = 0
    if os.path.exists(LOG):
        with open(LOG, encoding="utf-8") as handle:
            count = sum(1 for _ in handle)
    while True:
        conn, _ = server.accept()
        with conn:
            data = b""
            while not data.endswith(b"\n"):
                chunk = conn.recv(65536)
                if not chunk:
                    break
                data += chunk
            try:
                code = json.loads(data.decode())["code"]
            except (ValueError, KeyError) as error:
                conn.sendall(json.dumps({"error": f"bad request: {error}"}).encode())
                continue
            started = time.time()
            output = world.execute(code)
            count += 1
            with open(LOG, "a", encoding="utf-8") as handle:
                handle.write(json.dumps({"n": count, "at": started, "code": code, "task_completed": world.task_completed()}) + "\n")
            conn.sendall(json.dumps({"output": output}).encode())


if __name__ == "__main__":
    main()
