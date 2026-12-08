"""Check the supervised project worker at its actual process boundary."""

import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import pytest


def test_worker_announces_project_before_logs_and_exits_on_host_eof(tmp_path):
    root = Path(__file__).resolve().parents[3]
    env = {**os.environ, "SHINSEKAI_PROJECT_ROOT": str(tmp_path), "PYTHONUTF8": "1"}
    child = subprocess.Popen(
        [sys.executable, "-u", "-m", "frontend_bridge_core.nimi_desktop", str(os.getpid())],
        cwd=root,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    try:
        ready = json.loads(child.stdout.readline().decode("utf-8"))
        assert ready["op"] == "ready"
        base = f"http://127.0.0.1:{ready['port']}"
        opener = build_opener(ProxyHandler({}))
        with pytest.raises(HTTPError) as denied:
            opener.open(base + "/api/novel/documents", timeout=5)
        assert denied.value.code == 403
        headers = {"X-Shinsekai-Bridge-Token": ready["token"]}
        with opener.open(Request(base + "/api/novel/documents", headers=headers), timeout=5) as response:
            assert json.load(response)["documents"] == []
        with pytest.raises(HTTPError) as unsupported:
            opener.open(Request(base + "/api/config/llm-connection-test", data=b"{}", headers=headers), timeout=5)
        assert unsupported.value.code == 404
        child.stdin.close()
        assert child.wait(timeout=8) == 0
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()
