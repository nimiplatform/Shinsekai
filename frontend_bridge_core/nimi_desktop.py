"""Desktop-supervised story and novel operations using Shinsekai's project stores."""

from __future__ import annotations

from dataclasses import replace
from http import HTTPStatus
from http.server import ThreadingHTTPServer
import json
import os
import queue
from pathlib import Path
import secrets
import sys
import threading
from urllib.parse import urlparse

# Upstream imports can log while resolving project configuration.
if __name__ == "__main__":
    _host_channel = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", newline="\n")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    sys.stdout = sys.stderr
    from frontend_bridge_core.runtime_context import configure_runtime_context
    _project_paths = configure_runtime_context()

from application.characters import CharacterOperation
from application.chat.conversation_library import remember_conversation
from application.novel_theater import (
    build_novel_system_template,
    extract_novel_cast,
    materialize_novel_session_binding,
    prepare_novel_launch,
    rollback_novel_session_binding,
)
from application.runtime.bridge_bootstrap import create_bridge_state
from application.story.author_messages import story_author_messages
from application.story.generation import _parse_json_mapping
from config.character_ops import CHARACTER_MUTATION_LOCK
from config.schema import is_self_persona_id, is_self_persona_name
from frontend_bridge_core.characters import _ensure_character_briefs, _execute_character_request
from frontend_bridge_core.routes.background_routes import BACKGROUND_ROUTES
from frontend_bridge_core.routes.character_routes import CHARACTER_ROUTES
from frontend_bridge_core.routes.http_handler import BridgeHttpHandler
from frontend_bridge_core.routes.novel_routes import NOVEL_ROUTES
from frontend_bridge_core.routes.router import JsonResponse, Route, Router
from frontend_bridge_core.routes.story_routes import STORY_ROUTES
from frontend_bridge_core.routes.system_routes import SYSTEM_ROUTES
from frontend_bridge_core.watchdog import start_parent_watchdog
from i18n import tr


class NimiTextModel:
    """A single request/reply stream to the parent Electron business host."""

    def __init__(self, channel, config_manager):
        self.channel = channel
        self.config = config_manager
        self.lock = threading.Lock()
        self.replies = queue.Queue()

    def read_replies(self, server):
        try:
            for line in sys.stdin.buffer:
                self.replies.put(json.loads(line.decode("utf-8")))
        finally:
            self.replies.put({"error": "Shinsekai desktop host disconnected"})
            server.shutdown()

    def chat(self, messages, **_):
        with self.lock:
            self.channel.write(json.dumps({"op": "text", "messages": messages}) + "\n")
            self.channel.flush()
            reply = self.replies.get()
            if "error" in reply:
                raise RuntimeError(reply["error"])
            return reply["text"]

    def complete(self, request):
        text = self.chat(story_author_messages(request, self.config))
        return _parse_json_mapping(text)


def _extract_cast(request):
    result = extract_novel_cast(request.state, request.params["doc_id"], adapter=request.state.story_author_model)
    return JsonResponse(result)


def _save_novel_session(request):
    # Always allocate a fresh history in this project, never reuse caller-supplied paths.
    state = request.state
    payload = prepare_novel_launch(state, {**request.body, "historyPath": "", "enableMobileAccess": False})
    payload["system"] = build_novel_system_template(state, payload)
    path = Path(payload["historyPath"])
    binding = materialize_novel_session_binding(state, payload, path)
    if binding is None:
        raise FileExistsError(path.name)
    try:
        remember_conversation(state, path, payload)
    except Exception:
        rollback_novel_session_binding(binding)
        raise
    return JsonResponse({"title": payload["conversationTitle"]})


def _create_character(request):
    # The general save route also updates existing profiles by name. Cast imports must never overwrite them.
    character = request.body.get("character")
    if not isinstance(character, dict) or not isinstance(character.get("name"), str):
        raise ValueError(tr("crud.common.name_empty"))
    name = character["name"].strip()
    with CHARACTER_MUTATION_LOCK:
        if (
            is_self_persona_id(name)
            or is_self_persona_name(name)
            or request.state.config_manager.get_character_by_name(name) is not None
        ):
            raise ValueError(tr("crud.char.duplicate_name", name=name))
        profile = {key: character.get(key, "") for key in ("name", "character_setting", "character_brief", "sprite_prefix")}
        return JsonResponse(_execute_character_request(request.state, CharacterOperation.SAVE, {"character": profile}))


def _cast_briefs(request):
    def generate(system, user):
        return request.state.story_author_model.chat([
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ])

    return JsonResponse(_ensure_character_briefs(request.state, request.body, generate=generate))


def _settings(request):
    settings = request.state.config_manager.config.system_config
    return JsonResponse({"system_config": {"story_system_enabled": settings.story_system_enabled}})


def _enable_story(request):
    settings = request.state.config_manager.config.system_config
    enabled = request.body.get("story_system_enabled")
    if not isinstance(enabled, bool):
        raise ValueError("story_system_enabled must be a boolean")
    settings.story_system_enabled = enabled
    request.state.config_manager.save_system_config()
    return JsonResponse({"story_system_enabled": enabled})


def _routes():
    admitted = {
        "characters.list", "backgrounds.list", "tasks.get", "tasks.cancel",
        "story.library", "story.library.delete", "story.editor.read", "story.editor.save", "story.editor.suggest",
        "story.generation.start", "story.generation.get", "story.generation.cancel",
        "story.generation.resume", "story.generation.regenerate", "story.generation.preview",
        "novel.documents.list", "novel.documents.get", "novel.documents.import", "novel.documents.delete",
    }
    handlers = {
        "config.get": _settings,
        "config.system.save": _enable_story,
        "novel.documents.extract_cast": _extract_cast,
        "characters.save": _create_character,
        "characters.ensure_briefs": _cast_briefs,
    }
    routes = [
        replace(route, handler=handlers[route.name]) if route.name in handlers else route
        for route in (*SYSTEM_ROUTES, *NOVEL_ROUTES, *STORY_ROUTES, *CHARACTER_ROUTES, *BACKGROUND_ROUTES)
        if route.name in admitted or route.name in handlers
    ]
    routes.append(Route(
        methods=frozenset({"POST"}), pattern="/api/novel/sessions",
        handler=_save_novel_session, name="novel.sessions.create",
    ))
    return Router(routes)


class NimiProjectHandler(BridgeHttpHandler):
    api_router = _routes()

    def _dispatch(self):
        try:
            if self._auth_context()[0] != "master" or not self._request_origin_allowed():
                self._send_empty_response(HTTPStatus.FORBIDDEN)
                return
            uri = urlparse(self.path)
            if not self._try_dispatch_registered_route(self.command, uri.path, uri.query):
                self._send_error_json(FileNotFoundError(uri.path), HTTPStatus.NOT_FOUND)
        except Exception as error:
            self._send_exception_json(error)

    do_GET = do_POST = do_DELETE = do_PUT = _dispatch


def main(channel):
    _, dist, app_root = _project_paths
    token = secrets.token_urlsafe(32)
    state = create_bridge_state(Path.cwd(), frontend_dist=dist, app_root=app_root, auth_token=token)
    state.story_author_model = NimiTextModel(channel, state.config_manager)
    with ThreadingHTTPServer(("127.0.0.1", 0), NimiProjectHandler) as server:
        server.state = state
        threading.Thread(target=state.story_author_model.read_replies, args=(server,), daemon=True).start()
        start_parent_watchdog(int(sys.argv[1]), on_parent_loss=lambda _: server.shutdown())
        channel.write(json.dumps({"op": "ready", "port": server.server_port, "token": token}) + "\n")
        channel.flush()
        try:
            server.serve_forever()
        finally:
            state.stores.close()


if __name__ == "__main__":
    main(_host_channel)
