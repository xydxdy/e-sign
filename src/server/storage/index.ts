import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { del, get, put } from "@vercel/blob";

export interface StoredObject {
  stream: ReadableStream<Uint8Array>;
  size: number | null;
}

/**
 * All objects are private. They are only ever served through route handlers that
 * authenticate the owner or validate the signer's token, so no storage URL is
 * exposed to a browser.
 */
export interface StorageDriver {
  put(key: string, data: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  delete(key: string): Promise<void>;
}

const blobDriver: StorageDriver = {
  async put(key, data, contentType) {
    await put(key, Buffer.from(data), {
      access: "private",
      contentType,
      addRandomSuffix: false,
      allowOverwrite: true,
    });
  },
  async get(key) {
    const result = await get(key, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    return { stream: result.stream, size: result.blob?.size ?? null };
  },
  async delete(key) {
    await del(key);
  },
};

function localPath(key: string): string {
  // The ignore comments stop the bundler tracing the whole project: this driver never runs on Vercel.
  const root = resolve(/*turbopackIgnore: true*/ process.env.LOCAL_STORAGE_DIR ?? ".data/storage");
  const path = resolve(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ root, key));
  if (!path.startsWith(`${root}/`)) throw new Error("Invalid storage key");
  return path;
}

/** Development and test only. Vercel's filesystem is ephemeral. */
const localDriver: StorageDriver = {
  async put(key, data) {
    const path = localPath(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  },
  async get(key) {
    const path = localPath(key);
    try {
      const info = await stat(path);
      return {
        stream: Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>,
        size: info.size,
      };
    } catch {
      return null;
    }
  },
  async delete(key) {
    await rm(localPath(key), { force: true });
  },
};

export function storageDriverName(): "blob" | "local" {
  const configured = process.env.STORAGE_DRIVER;
  if (configured === "blob" || configured === "local") return configured;
  return process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID ? "blob" : "local";
}

export function getStorage(): StorageDriver {
  const name = storageDriverName();
  if (name === "local" && process.env.VERCEL) {
    throw new Error(
      "Local storage is not available on Vercel. Connect a private Blob store (see README).",
    );
  }
  return name === "blob" ? blobDriver : localDriver;
}

export async function readObject(key: string): Promise<Uint8Array> {
  const object = await getStorage().get(key);
  if (!object) throw new Error(`Object not found in storage: ${key}`);
  const chunks: Uint8Array[] = [];
  const reader = object.stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
