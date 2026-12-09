// File access that works both in the desktop app (Electron, real file paths
// and native dialogs) and in a plain browser (file picker + downloads).

export interface OpenedFile { name: string; path: string | null; data: ArrayBuffer }

interface DesktopAPI {
  openFile: (opts: { filters: { name: string; extensions: string[] }[]; multi?: boolean }) => Promise<{ path: string; name: string; data: ArrayBuffer }[] | null>;
  saveFile: (opts: { defaultPath: string; filters: { name: string; extensions: string[] }[]; data: ArrayBuffer | Uint8Array | string; path?: string }) => Promise<string | null>;
  readFile: (path: string) => Promise<ArrayBuffer>;
  onMenu: (cb: (cmd: string) => void) => void;
  setTitle: (t: string) => void;
  recent: () => Promise<string[]>;
  addRecent: (p: string) => Promise<void>;
  platform: string;
}

export const desktop: DesktopAPI | null = (window as any).facet ?? null;
export const isMac = (desktop?.platform ?? navigator.platform).toLowerCase().includes('mac');

export async function openFiles(filters: { name: string; extensions: string[] }[], multi = false): Promise<OpenedFile[]> {
  if (desktop) {
    const res = await desktop.openFile({ filters, multi });
    return (res ?? []).map((r) => ({ name: r.name, path: r.path, data: r.data }));
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multi;
    input.accept = filters.flatMap((f) => f.extensions.map((e) => `.${e}`)).join(',');
    input.onchange = async () => {
      const files = [...(input.files ?? [])];
      resolve(await Promise.all(files.map(async (f) => ({ name: f.name, path: null, data: await f.arrayBuffer() }))));
    };
    input.click();
  });
}

export async function saveFile(defaultName: string, data: ArrayBuffer | Uint8Array | string, filters: { name: string; extensions: string[] }[], path?: string | null): Promise<string | null> {
  if (desktop) return desktop.saveFile({ defaultPath: path ?? defaultName, filters, data, path: path ?? undefined });
  const blob = new Blob([data as any], { type: 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = defaultName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return defaultName;
}
