import { Excalidraw, exportToBlob, getSceneVersion, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawTextElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { createRoot } from "react-dom/client";

// The page the CLI drives. Everything the Node side needs goes through window.tui.
type View = { transparent: boolean; theme: "light" | "dark" };
type SceneData = { appState?: Partial<AppState> } & Record<string, unknown>;

declare global {
  interface Window {
    __scene?: SceneData | null;
    __view?: View;
    tui?: Bridge;
  }
}

type Bridge = {
  serialize(): string;
  version(): number;
  exportPng(scale: number): Promise<string>;
  // For the --native editor's toolbar, which the terminal draws.
  activeTool(): string;
  setTool(type: string): void;
  // For the --native editor's text caret: the text element being edited, and the view.
  editingText(): EditingText | null;
};
export type EditingText = {
  element: ExcalidrawTextElement;
  zoom: number;
  scrollX: number;
  scrollY: number;
};
type ToolChoice = Parameters<ExcalidrawImperativeAPI["setActiveTool"]>[0];

const TRANSPARENT = "transparent";
const view: View = window.__view ?? { transparent: false, theme: "light" };
const scene = window.__scene ?? null;
// The drawing's own background. The terminal view draws none, but saves and exports keep it.
const background = scene?.appState?.viewBackgroundColor ?? "#ffffff";

function savedAppState(api: ExcalidrawImperativeAPI): AppState {
  const appState = api.getAppState();
  return appState.viewBackgroundColor === TRANSPARENT
    ? { ...appState, viewBackgroundColor: background }
    : appState;
}

function bridge(api: ExcalidrawImperativeAPI): Bridge {
  return {
    serialize: () =>
      serializeAsJSON(
        api.getSceneElementsIncludingDeleted(),
        savedAppState(api),
        api.getFiles(),
        "local",
      ),
    version: () => getSceneVersion(api.getSceneElementsIncludingDeleted()),
    activeTool: () => api.getAppState().activeTool.type,
    setTool: (type) => api.setActiveTool({ type } as ToolChoice),
    editingText() {
      const { editingTextElement, zoom, scrollX, scrollY } = api.getAppState();
      const element = api
        .getSceneElements()
        .find((candidate: { id: string }) => candidate.id === editingTextElement?.id);
      if (element?.type !== "text") return null;
      return { element, zoom: zoom.value, scrollX, scrollY };
    },
    async exportPng(scale) {
      const blob = await exportToBlob({
        elements: api.getSceneElements(),
        appState: { ...savedAppState(api), exportBackground: true },
        files: api.getFiles(),
        getDimensions: (width: number, height: number) => ({
          width: width * scale,
          height: height * scale,
          scale,
        }),
      });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    },
  };
}

const initialData = {
  ...scene,
  appState: {
    ...scene?.appState,
    ...(view.transparent ? { viewBackgroundColor: TRANSPARENT } : {}),
  },
  scrollToContent: scene !== null,
};

// The toolbar labels each tool with its number shortcut. Show the letter instead (R for
// rectangle, T for text), which the button already lists first in aria-keyshortcuts.
function showLetterShortcuts(): void {
  for (const tool of document.querySelectorAll('[data-testid^="toolbar-"][aria-keyshortcuts]')) {
    const letter = tool.getAttribute("aria-keyshortcuts")?.split(" ")[0] ?? "";
    const badge = tool.closest("label")?.querySelector(".ToolIcon__keybinding");
    if (badge && /^[A-Z]$/.test(letter) && badge.textContent !== letter) badge.textContent = letter;
  }
}
new MutationObserver(showLetterShortcuts).observe(document.body, {
  childList: true,
  subtree: true,
});

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <div style={{ position: "fixed", inset: 0 }}>
    <Excalidraw
      // The page is nothing but the editor, so it takes every key without a click first.
      handleKeyboardGlobally
      theme={view.theme}
      // Following a link would navigate the only tab away from the editor.
      onLinkOpen={(_element: unknown, event: { preventDefault(): void }) => event.preventDefault()}
      initialData={initialData}
      excalidrawAPI={async (api: ExcalidrawImperativeAPI) => {
        await document.fonts.ready;
        window.tui = bridge(api);
      }}
    />
  </div>,
);
