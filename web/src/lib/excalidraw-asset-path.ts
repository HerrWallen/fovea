if (typeof window !== 'undefined') {
  const w = window as Window & { EXCALIDRAW_ASSET_PATH?: string };
  if (!w.EXCALIDRAW_ASSET_PATH) {
    w.EXCALIDRAW_ASSET_PATH = `${window.location.origin}/excalidraw-assets/`;
  }
}
