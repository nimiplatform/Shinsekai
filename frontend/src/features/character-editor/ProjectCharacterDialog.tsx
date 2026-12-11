import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { charactersQueryKey, saveCharacter } from "../../entities/character/repository";
import type { Character } from "../../entities/config/types";
import { useI18n } from "../../shared/i18n";
import { formatPlatformError } from "../../shared/platform/errors";
import { Button, Dialog, TextArea, TextInput } from "../../shared/ui";
import { createCharacter } from "./characterEditorUtils";

export function ProjectCharacterDialog({
  initialName = "",
  initialSetting = "",
  onClose,
  onSaved,
}: {
  initialName?: string;
  initialSetting?: string;
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [name, setName] = useState(initialName);
  const [setting, setSetting] = useState(initialSetting);
  const [brief, setBrief] = useState("");
  const save = useMutation({
    mutationFn: () => {
      const characters = client.getQueryData<Character[]>(charactersQueryKey) ?? [];
      return saveCharacter({
        ...createCharacter(characters.map((item) => item.sprite_prefix)),
        name: name.trim(),
        character_setting: setting.trim(),
        character_brief: brief.trim(),
      });
    },
    onSuccess(character) {
      client.setQueryData<Character[]>(charactersQueryKey, (current = []) => [...current, character]);
      onSaved(character.name);
      onClose();
    },
  });
  return (
    <Dialog
      open
      trapFocus
      title={t("story.createCharacter")}
      closeLabel={t("common.close")}
      dismissible={!save.isPending}
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={!name.trim() || save.isPending} onClick={() => save.mutate()}>
          {t("common.save")}
        </Button>
      }
    >
      <div className="form-grid">
        <label>
          {t("character.field.name")}
          <TextInput value={name} disabled={save.isPending} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          {t("character.field.characterSetting")}
          <TextArea
            rows={5}
            value={setting}
            disabled={save.isPending}
            onChange={(event) => setSetting(event.target.value)}
          />
        </label>
        <label>
          {t("character.field.characterBrief")}
          <TextArea
            rows={2}
            maxLength={100}
            value={brief}
            disabled={save.isPending}
            onChange={(event) => setBrief(event.target.value)}
          />
        </label>
        {save.isError && <p role="alert">{formatPlatformError(save.error, t)}</p>}
      </div>
    </Dialog>
  );
}
