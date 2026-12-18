import type { FileReport } from '../api';

export const ACCEPTED = ['.json', '.jsonl', '.ndjson'];
/** 与 Server 的 MAX_FILE_MB 默认值一致；超过的文件直接在本地标记失败，不拖累同批的其他文件。 */
export const MAX_FILE_BYTES = 32 * 1024 * 1024;
const BATCH_FILES = 40;
const BATCH_BYTES = 16 * 1024 * 1024;

export const isAccepted = (name: string): boolean =>
  ACCEPTED.some((ext) => name.toLowerCase().endsWith(ext));

/** 把待上传文件切成若干批，每批不超过固定的文件数和总大小。 */
export function batchFiles<T extends { size: number }>(files: T[]): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const file of files) {
    if (current.length && (current.length >= BATCH_FILES || bytes + file.size > BATCH_BYTES)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(file);
    bytes += file.size;
  }
  if (current.length) {
    batches.push(current);
  }
  return batches;
}

interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (ok: (f: File) => void, fail: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (entries: FsEntry[]) => void, fail: (e: unknown) => void) => void };
}

async function walk(entry: FsEntry, out: File[]): Promise<void> {
  if (entry.isFile && entry.file) {
    out.push(await new Promise<File>((ok, fail) => entry.file!(ok, fail)));
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    // readEntries 每次只返回一部分，要读到返回空数组为止
    for (;;) {
      const entries = await new Promise<FsEntry[]>((ok, fail) => reader.readEntries(ok, fail));
      if (!entries.length) {
        break;
      }
      for (const child of entries) {
        await walk(child, out);
      }
    }
  }
}

/** 取出一次拖放里的全部文件；拖入的是文件夹时递归读取其中的文件。 */
export async function filesFromDrop(transfer: DataTransfer): Promise<File[]> {
  const entries: FsEntry[] = [];
  for (const item of Array.from(transfer.items ?? [])) {
    const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.();
    if (entry) {
      entries.push(entry);
    }
  }
  if (!entries.length) {
    return Array.from(transfer.files ?? []);
  }
  const out: File[] = [];
  for (const entry of entries) {
    await walk(entry, out);
  }
  return out;
}

export interface UploadTotals {
  files: number;
  created: number;
  updated: number;
  unchanged: number;
  failed: number;
}

export function totalsOf(reports: FileReport[]): UploadTotals {
  const count = (result: string) =>
    reports.reduce((n, f) => n + f.traces.filter((t) => t.result === result).length, 0);
  return {
    files: reports.length,
    created: count('created'),
    updated: count('updated'),
    unchanged: count('unchanged'),
    failed: reports.filter((f) => f.status !== 'ok').length,
  };
}
