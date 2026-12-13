import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NovelTheaterWizardPage } from "../../../features/novel-theater/NovelTheaterWizardPage";
import { PlatformRequestError } from "../../../shared/platform/errors";
import { I18nProvider } from "../../../shared/i18n";

const mocks = vi.hoisted(() => ({
  listNovelDocuments: vi.fn(),
  importNovelDocument: vi.fn(),
  getNovelDocument: vi.fn(),
  deleteNovelDocument: vi.fn(),
  extractNovelCast: vi.fn(),
  prepareNovelLaunchPayload: vi.fn(),
  listCharacters: vi.fn(),
  saveCharacter: vi.fn(),
  listBackgrounds: vi.fn(),
  launchChat: vi.fn(),
}));

vi.mock("../../../entities/novel/repository", () => ({
  novelDocumentsQueryKey: ["novel", "documents"],
  listNovelDocuments: mocks.listNovelDocuments,
  importNovelDocument: mocks.importNovelDocument,
  getNovelDocument: mocks.getNovelDocument,
  deleteNovelDocument: mocks.deleteNovelDocument,
  extractNovelCast: mocks.extractNovelCast,
  prepareNovelLaunchPayload: mocks.prepareNovelLaunchPayload,
}));

vi.mock("../../../entities/character/repository", () => ({
  charactersQueryKey: ["characters"],
  listCharacters: mocks.listCharacters,
  saveCharacter: mocks.saveCharacter,
}));

vi.mock("../../../entities/background/repository", () => ({
  backgroundsQueryKey: ["backgrounds"],
  listBackgrounds: mocks.listBackgrounds,
}));

vi.mock("../../../entities/chat/repository", () => ({
  chatQueryKey: ["chat"],
  conversationsQueryKey: ["chat", "conversations"],
  launchChat: mocks.launchChat,
}));

function renderWizard(props: React.ComponentProps<typeof NovelTheaterWizardPage> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider language="en">
        <NovelTheaterWizardPage {...props} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const sampleDoc = {
  manifest: {
    docId: "doc-abc",
    title: "Mist Harbor",
    sourceFormat: "txt",
    sourceFilename: "mist.txt",
    totalChars: 2400,
    totalChunks: 4,
    totalChapters: 2,
    createdAtMs: 1000,
    pageCount: null,
    chunkConfig: { maxChars: 1400 },
  },
  chapters: [
    { index: 0, title: "Chapter 1 Dawn", startChunkIndex: 0, chunkCount: 2, pageStart: null, pageEnd: null },
    { index: 1, title: "Chapter 2 Noon", startChunkIndex: 2, chunkCount: 2, pageStart: null, pageEnd: null },
  ],
  sampleChunks: [],
};

describe("NovelTheaterWizardPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listNovelDocuments.mockResolvedValue([sampleDoc]);
    mocks.getNovelDocument.mockResolvedValue(sampleDoc);
    mocks.listCharacters.mockResolvedValue([{ name: "Alice", sprites: [] }]);
    mocks.listBackgrounds.mockResolvedValue([{ name: "Harbor" }]);
    mocks.launchChat.mockResolvedValue({ sessionId: "sess-1" });
    mocks.prepareNovelLaunchPayload.mockResolvedValue({
      behaviorId: "novel_theater",
      novelDocId: "doc-abc",
      characters: [],
      backgroundName: "",
      historyPath: "h/novel-1.json",
      templateId: "",
    });
  });

  it("offers the main slot for a failed extraction and keeps manual casting when the model changes", async () => {
    mocks.extractNovelCast.mockRejectedValueOnce(
      new PlatformRequestError("Unavailable", 502, "novel.cast_extract_failed", { reason: "ai-provider-unavailable" }),
    );
    renderWizard({ saveSession: vi.fn() });
    await screen.findByText("Chapter 1 Dawn");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Add binding" }));
    fireEvent.change(screen.getByLabelText("Novel character 1"), { target: { value: "Mira" } });
    fireEvent.click(screen.getByRole("button", { name: "AI extract cast" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Choose an available model");
    expect(alert.querySelector("nimi-model-pill")).toHaveAttribute("slot-id", "main");
    const changeModel = (slotId: string) => {
      act(() => {
        window.dispatchEvent(new CustomEvent("nimi:slot-change", { detail: { slotId } }));
      });
    };
    changeModel("other");
    expect(alert).toBeVisible();
    changeModel("main");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByDisplayValue("Mira")).toBeVisible();
    expect(mocks.extractNovelCast).toHaveBeenCalledTimes(1);
  });

  it("does not turn a missing document into a model error", async () => {
    mocks.extractNovelCast.mockRejectedValueOnce(new Error("Document not found"));
    renderWizard({ saveSession: vi.fn() });
    await screen.findByText("Chapter 1 Dawn");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "AI extract cast" }));
    const alert = await screen.findByRole("alert");
    expect(alert.querySelector("nimi-model-pill")).toBeNull();
    act(() => {
      window.dispatchEvent(new CustomEvent("nimi:slot-change", { detail: { slotId: "main" } }));
    });
    expect(alert).toHaveTextContent("Document not found");
  });

  it("creates a character from the selected book, then saves a playable project without starting a chat", async () => {
    const saveSession = vi.fn().mockResolvedValue({ title: "Mist Harbor" });
    mocks.extractNovelCast.mockResolvedValue({
      docId: "doc-abc",
      characters: [{ name: "Mira", aliases: [], description: "Harbor pilot", role: "protagonist" }],
    });
    mocks.listCharacters.mockResolvedValue([]);
    mocks.saveCharacter.mockImplementation(async (character) => character);
    renderWizard({ saveSession });
    await screen.findByText("Chapter 1 Dawn");
    expect(screen.queryByRole("button", { name: /skip casting & start/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "AI extract cast" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create character" }));
    expect(screen.getByLabelText("Character name")).toHaveValue("Mira");
    fireEvent.change(screen.getByLabelText("Character setting"), { target: { value: "Retired pilot" } });
    window.dispatchEvent(new CustomEvent("nimi:slot-change", { detail: { slotId: "main" } }));
    expect(screen.getByLabelText("Character setting")).toHaveValue("Retired pilot");
    expect(mocks.extractNovelCast).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.saveCharacter).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Mira", character_setting: "Retired pilot" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Save to conversations" }));
    expect(await screen.findByText(/Mist Harbor.*is ready/)).toBeVisible();
    expect(saveSession).toHaveBeenCalledWith(
      expect.objectContaining({
        docId: sampleDoc.manifest.docId,
        casting: [expect.objectContaining({ sourceName: "Mira", targetCharacter: "Mira" })],
      }),
    );
    expect(mocks.launchChat).not.toHaveBeenCalled();
  });

  it("discards a late cast when a different book is selected", async () => {
    const other = { ...sampleDoc, manifest: { ...sampleDoc.manifest, docId: "other", title: "The Meadows" } };
    mocks.listNovelDocuments.mockResolvedValue([sampleDoc, other]);
    mocks.getNovelDocument.mockImplementation(async (id) => (id === "other" ? other : sampleDoc));
    let finish!: (value: unknown) => void;
    mocks.extractNovelCast.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderWizard();
    await screen.findByText("Chapter 1 Dawn");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "AI extract cast" }));
    await screen.findByText(/Extracting main/);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "The Meadows" }));
    finish({ characters: [{ name: "Mira", aliases: [], description: "Pilot" }] });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(/Selected: The Meadows/);
    expect(screen.queryByDisplayValue("Mira")).toBeNull();
  });

  it("imports TXT documents, extracts cast, and binds characters", async () => {
    mocks.listNovelDocuments.mockResolvedValueOnce([]).mockResolvedValue([sampleDoc]);
    mocks.importNovelDocument.mockResolvedValue(sampleDoc);
    mocks.extractNovelCast.mockResolvedValue({
      docId: "doc-abc",
      characters: [
        {
          name: "Alice",
          aliases: ["Miss A"],
          role: "protagonist",
          description: "Lead traveler",
          isFirstPerson: false,
          suggestedCharacter: "Alice",
        },
      ],
      availableCharacters: [{ name: "Alice", brief: "" }],
    });

    renderWizard();
    expect(await screen.findByText(/No imported novels yet/i)).toBeVisible();

    const fileInput = screen.getByLabelText("Upload TXT / PDF novel");
    const file = new File(["Chapter 1 Dawn\nHello"], "mist.txt", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => expect(mocks.importNovelDocument).toHaveBeenCalledWith(file));
    expect(await screen.findByText("Chapter 1 Dawn")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: "AI extract cast" }));

    await waitFor(() => expect(mocks.extractNovelCast).toHaveBeenCalledWith("doc-abc"));
    expect(await screen.findByLabelText("Novel character 1")).toHaveValue("Alice");
    expect(screen.getByRole("combobox", { name: "Local character 1" })).toHaveTextContent("Alice");

    // Naming mode defaults to "actor", offers a ? help tooltip, and can switch to "story"
    const actorRadio = screen.getByRole("radio", { name: "Use actor names" });
    const storyRadio = screen.getByRole("radio", { name: "Keep novel names" });
    expect(actorRadio).toBeChecked();
    expect(storyRadio).not.toBeChecked();

    const helpButton = screen.getByRole("button", { name: "About character naming modes" });
    const tooltipId = helpButton.getAttribute("aria-describedby") ?? "";
    expect(tooltipId).toBeTruthy();
    const tooltip = document.getElementById(tooltipId);
    expect(tooltip).toHaveAttribute("role", "tooltip");
    expect(tooltip).toHaveTextContent(/Use actor names:/i);
    fireEvent.click(helpButton);
    expect(helpButton).toHaveAttribute("aria-expanded", "true");

    // Duplicate local target warning appears when two rows share a local character in actor mode
    fireEvent.click(screen.getByRole("button", { name: "Add binding" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Local character 2" }));
    fireEvent.click(await screen.findByRole("option", { name: "Alice" }));
    expect(screen.getByRole("note")).toHaveTextContent(/share the same local character/i);

    fireEvent.click(storyRadio);
    expect(storyRadio).toBeChecked();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Start Novel Theater" }));
    await waitFor(() =>
      expect(mocks.prepareNovelLaunchPayload).toHaveBeenCalledWith(
        expect.objectContaining({
          docId: "doc-abc",
          nameMode: "story",
        }),
      ),
    );
  });

  it("supports one-click skip-casting pure dialogue launch", async () => {
    const onLaunched = vi.fn();
    renderWizard({ onLaunched });

    expect(await screen.findByText("Mist Harbor")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    fireEvent.click(await screen.findByRole("button", { name: "Skip casting & start now" }));

    await waitFor(() =>
      expect(mocks.prepareNovelLaunchPayload).toHaveBeenCalledWith(
        expect.objectContaining({
          docId: "doc-abc",
          casting: [],
        }),
      ),
    );
    await waitFor(() => expect(mocks.launchChat).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onLaunched).toHaveBeenCalledTimes(1));
  });
});
