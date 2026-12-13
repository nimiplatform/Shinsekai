import { createElement, useEffect } from "react";
import { Sparkles } from "lucide-react";
import { useI18n } from "../../shared/i18n";
import { PlatformRequestError, formatPlatformError } from "../../shared/platform/errors";
import { Button } from "../../shared/ui";

interface NovelCastToolbarProps {
  title?: string;
  disabled: boolean;
  pending: boolean;
  error: Error | null;
  resetModelError?: () => void;
  onExtract: () => void;
}

export function NovelCastToolbar({
  title,
  disabled,
  pending,
  error,
  resetModelError,
  onExtract,
}: NovelCastToolbarProps) {
  const { t } = useI18n();
  const castFailure = error instanceof PlatformRequestError && error.errorCode === "novel.cast_extract_failed";
  const onModelChange = castFailure ? resetModelError : undefined;
  const reason = castFailure ? error.errorParams?.reason : undefined;

  useEffect(() => {
    if (!onModelChange) return;
    const clearError = (event: Event) => {
      if ((event as CustomEvent<{ slotId: string }>).detail.slotId === "main") onModelChange();
    };
    window.addEventListener("nimi:slot-change", clearError);
    return () => window.removeEventListener("nimi:slot-change", clearError);
  }, [onModelChange]);

  return (
    <>
      <div className="novel-wizard__toolbar">
        <div>
          <h3>{t("novel.wizard.castTitle")}</h3>
          <p className="novel-wizard__hint">
            {title ? t("novel.wizard.selectedDoc", { title }) + " · " : ""}
            {t("novel.wizard.castHint")}
          </p>
        </div>
        <Button
          disabled={disabled || pending}
          icon={<Sparkles aria-hidden className="button__icon" />}
          onClick={onExtract}
          type="button"
        >
          {pending ? t("novel.wizard.extractingCast") : t("novel.wizard.extractCast")}
        </Button>
      </div>
      {error && (
        <div role="alert" className="novel-wizard__error">
          {onModelChange && (reason === "ai-provider-unavailable" || reason === "ai-config-not-found")
            ? t("novel.wizard.modelUnavailable")
            : formatPlatformError(error, t)}
          {onModelChange && createElement("nimi-model-pill", { "slot-id": "main" })}
        </div>
      )}
    </>
  );
}
