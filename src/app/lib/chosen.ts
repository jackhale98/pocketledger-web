// Files a person picks from their device.
import { collectFiles } from '$lib/vault';

/** The text of files picked one by one: whatever they are called, unless they aren't text. */
export async function chosenTexts(list: File[]): Promise<{ files: Record<string, string>; skipped: string[] }> {
  const files: Record<string, string> = {};
  const skipped: string[] = [];
  for (const f of list) {
    const text = f.size > 50_000_000 ? '\0' : await f.text();
    if (text.includes('\0')) skipped.push(f.name);
    else files[f.name] = text;
  }
  return { files, skipped };
}

/** The files that belong to the journal in a picked folder, by their path inside it. */
export function chosenFolder(list: File[]) {
  const at = new Map(list.map((f) => [f.webkitRelativePath.split('/').slice(1).join('/') || f.name, f]));
  return {
    names: async () => [...at.keys()],
    files: (wanted?: (path: string) => boolean) => collectFiles([...at.keys()], (p) => at.get(p)!.text(), wanted),
  };
}
