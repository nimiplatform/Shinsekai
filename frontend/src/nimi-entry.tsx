import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { ensureNimiShellMounted } from "@nimiplatform/app-shell/runtime";
import { NovelTheaterWizardPage } from "./features/novel-theater/NovelTheaterWizardPage";
import { StoryGeneratorPage } from "./features/story-generator/StoryGeneratorPage";
import { AppRootProviders } from "./app/providers/AppProviders";
import { createHttpPlatform } from "./shared/platform/httpPlatform";
import { useI18n } from "./shared/i18n";
import { SegmentedTabs } from "./shared/ui/SegmentedTabs";
import "./shared/theme/color.css";
import "./shared/theme/typography.css";
import "./shared/theme/tokens.css";
import "./shared/theme/global.css";
import "./shared/theme/settings-base.css";

declare global {
  interface Window {
    shinsekaiDesktop?: { project: () => Promise<{ url: string; token: string }> };
  }
}

function Workspace() {
  const { t } = useI18n();
  const [tab, setTab] = useState<"novel" | "story">("novel");
  return (
    <main className="page">
      <header style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        {React.createElement("nimi-model-pill", { "slot-id": "main" })}
        {React.createElement("nimi-status-pill", { variant: "pill", align: "end" })}
      </header>
      <SegmentedTabs
        ariaLabel="Shinsekai"
        idPrefix="nimi-project"
        value={tab}
        onChange={setTab}
        items={[
          { id: "novel", label: t("novel.wizard.title") },
          { id: "story", label: t("story.entry") },
        ]}
      />
      <p className="section__description">{t("story.nimiStage")}</p>
      <section role="tabpanel" id={`nimi-project-panel-${tab}`} aria-labelledby={`nimi-project-${tab}`}>
        {tab === "novel" ? <NovelTheaterWizardPage /> : <StoryGeneratorPage />}
      </section>
    </main>
  );
}

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
if (!window.shinsekaiDesktop) throw new Error("Shinsekai desktop host is required");
ensureNimiShellMounted(document);
window.shinsekaiDesktop
  .project()
  .then(({ url, token }) => {
    window.__SHINSEKAI_IPC__ = createHttpPlatform(url, token);
    root.render(
      <AppRootProviders>
        <HashRouter>
          <Workspace />
        </HashRouter>
      </AppRootProviders>,
    );
  })
  .catch((error: Error) => root.render(<p role="alert">{error.message}</p>));
