"""Build the canonical prompt for original and Nimi story-author requests."""

from collections.abc import Mapping
from typing import Any

from ai.llm.template.core import TemplateContext
from ai.llm.template.integrations.localization import resolve_template_locale
from ai.llm.template.story import STORY_AUTHOR_SPEC, StoryRequestContext


def story_author_messages(request: Mapping[str, Any], config: Any) -> list[dict[str, str]]:
    locale = resolve_template_locale(config)
    return [
        {"role": "system", "content": STORY_AUTHOR_SPEC.render_system(TemplateContext(locale=locale))},
        {"role": "user", "content": STORY_AUTHOR_SPEC.render_user(StoryRequestContext(request, locale=locale))},
    ]
