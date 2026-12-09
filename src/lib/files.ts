import { backend, b64encode } from "./db";

/** Ask the user where to save, then write the bytes there (desktop) or download them (browser). */
export async function saveBytes(name: string, bytes: Uint8Array, ext: string, label: string, mime: string): Promise<string | null> {
  const b = await backend();
  if (!b.isDesktop) {
    b.download?.(name, bytes, mime);
    return name;
  }
  const path = await b.pickSavePath(name, ext, label);
  if (!path) return null;
  await b.writeFile(path, b64encode(bytes));
  return path;
}

export function pickFile(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const i = document.createElement("input");
    i.type = "file";
    i.accept = accept;
    i.multiple = multiple;
    i.onchange = () => resolve(i.files ? [...i.files] : []);
    i.click();
  });
}
