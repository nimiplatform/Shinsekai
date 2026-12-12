import { useState } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { ensureNimiShellMounted } from "@nimiplatform/app-shell/runtime";
import { NovelTheaterWizardPage } from "./features/novel-theater/NovelTheaterWizardPage";
import { StoryGeneratorPage } from "./features/story-generator/StoryGeneratorPage";
import { AppRootProviders } from "./app/providers/AppProviders";
import { createHttpTransport } from "./shared/platform/httpTransport";
import type { NovelLaunchRequest } from "./shared/platform/types";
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

type SaveNovelSession = (input: NovelLaunchRequest) => Promise<{ title: string }>;

function Workspace({ saveSession }: { saveSession: SaveNovelSession }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"novel" | "story">("novel");
  return (
    <main className="page">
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
      <section
        role="tabpanel"
        id="nimi-project-panel-novel"
        aria-labelledby="nimi-project-novel"
        hidden={tab !== "novel"}
      >
        <NovelTheaterWizardPage saveSession={saveSession} />
      </section>
      <section
        role="tabpanel"
        id="nimi-project-panel-story"
        aria-labelledby="nimi-project-story"
        hidden={tab !== "story"}
      >
        <p className="section__description">{t("story.nimiStage")}</p>
        <StoryGeneratorPage />
      </section>
    </main>
  );
}

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
if (!window.shinsekaiDesktop) throw new Error("Shinsekai desktop host is required");
const scheme = localStorage.getItem("shinsekai-color-scheme");
if (scheme === "light" || scheme === "dark") {
  document.documentElement.dataset.colorScheme = scheme;
  document.documentElement.dataset.nimiScheme = scheme;
}
ensureNimiShellMounted(document);
window.shinsekaiDesktop
  .project()
  .then(({ url, token }) => {
    window.__SHINSEKAI_IPC__ = createHttpPlatform(url, token);
    const { requestJson } = createHttpTransport(url, token);
    const saveSession: SaveNovelSession = (input) =>
      requestJson("/api/novel/sessions", { method: "POST", body: JSON.stringify(input) });
    root.render(
      <AppRootProviders>
        <HashRouter>
          <Workspace saveSession={saveSession} />
        </HashRouter>
      </AppRootProviders>,
    );
  })
  .catch((error: Error) => root.render(<p role="alert">{error.message}</p>));
