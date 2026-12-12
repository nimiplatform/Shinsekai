"""Check the supervised project worker at its actual process boundary."""

import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import pytest

from core.document import DocumentRepository
from core.storage.layout import StorageLayout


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
        def project(path, body=None):
            data = None if body is None else json.dumps(body).encode("utf-8")
            req = Request(base + path, data=data, headers={**headers, "Content-Type": "application/json"})
            with opener.open(req, timeout=8) as response:
                return json.load(response)

        source = tmp_path / "harbor.txt"
        source.write_text("Chapter 1 Dawn\n\nMira guides the ferry.", encoding="utf-8")
        manifest = DocumentRepository(StorageLayout(tmp_path)).ingest_and_store(source)
        chapters = project(f"/api/novel/documents/{manifest.doc_id}")["document"]["chapters"]
        assert chapters
        for _ in range(2):
            listed = project("/api/novel/documents")["documents"]
            assert listed[0]["manifest"]["docId"] == manifest.doc_id
            assert listed[0]["chapters"] == chapters

        character = {"name": "Mira", "character_setting": "Harbor pilot", "character_brief": "", "sprite_prefix": "mira"}
        assert project("/api/characters", {"character": character})["name"] == "Mira"
        with pytest.raises(HTTPError) as duplicate:
            project("/api/characters", {"character": {**character, "character_setting": "Replacement"}})
        assert duplicate.value.code == 400
        assert next(item for item in project("/api/characters") if item["name"] == "Mira")["character_setting"] == "Harbor pilot"

        reply = {"text": json.dumps({"briefs": [{"name": "Mira", "brief": "Pilot"}]})}
        child.stdin.write((json.dumps(reply) + "\n").encode())
        child.stdin.flush()
        generated = project("/api/characters/ensure-briefs", {"names": ["Mira"]})
        assert generated["generatedNames"] == ["Mira"]
        prompt = json.loads(child.stdout.readline())
        assert prompt["op"] == "text"
        assert "Harbor pilot" in prompt["messages"][-1]["content"]
        reused = project("/api/characters/ensure-briefs", {"names": ["Mira"]})
        assert reused["generatedNames"] == []
        assert reused["characters"][0]["character_brief"] == "Pilot"
        child.stdin.close()
        assert child.wait(timeout=8) == 0
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()
