import { Unzip, UnzipInflate } from "fflate";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { auth, storage } from "./firebase";

const MAX_PHOTO = 10 * 1024 * 1024;
const MAX_TOTAL = 200 * 1024 * 1024;
export function normalizePhotoName(name: string): string {
  return name.split(/[\\/]/).pop()!.replace(/\.(jpe?g|png|webp)$/i, "")
    .normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
/** Streaming, bounded extraction. Archives never write filesystem paths. */
export async function readPhotoZip(file: File): Promise<File[]> {
  if (file.size > MAX_TOTAL) throw new Error("ZIP is over 200 MB. Split it into smaller batches.");
  const files: File[] = [];
  let total = 0, count = 0, failure: Error | null = null;
  const archive = new Unzip(entry => {
    if (failure || entry.name.startsWith("__MACOSX/") || /(^|\/)\./.test(entry.name)
      || !/\.(jpe?g|png|webp)$/i.test(entry.name)) return;
    if (++count > 500 || (entry.originalSize || 0) > MAX_PHOTO) {
      failure = new Error("Maximum 500 images per ZIP, 10 MB per image."); return;
    }
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let bytes = 0;
    entry.ondata = (error, chunk, final) => {
      if (failure) return;
      if (error) { failure = new Error("An image could not be extracted. Check the ZIP."); return; }
      bytes += chunk.length; total += chunk.length;
      if (bytes > MAX_PHOTO || total > MAX_TOTAL) {
        failure = new Error("Expanded images exceed the upload limits."); entry.terminate(); return;
      }
      parts.push(new Uint8Array(chunk));
      if (final) {
        const name = entry.name.split("/").pop()!;
        const type = /\.png$/i.test(name) ? "image/png" : /\.webp$/i.test(name) ? "image/webp" : "image/jpeg";
        files.push(new File(parts, name, { type }));
      }
    };
    entry.start();
  });
  archive.register(UnzipInflate);
  const bytes = new Uint8Array(await file.arrayBuffer());
  for (let i = 0; i < bytes.length; i += 1024) {
    if (failure) throw failure;
    archive.push(bytes.subarray(i, i + 1024), i + 1024 >= bytes.length);
    if (i % (128 * 1024) === 0) await new Promise(resolve => setTimeout(resolve, 0));
  }
  if (failure) throw failure;
  if (!files.length) throw new Error("No JPG, PNG or WebP images found in the ZIP.");
  if (files.length !== count) throw new Error("Incomplete ZIP. Please create a fresh archive.");
  return files;
}

/** x/y are crop positions from 0 (left/top) through 1 (right/bottom). */
export async function prepareMenuPhoto(file: File, options: {
  fit: "cover" | "contain"; x?: number; y?: number;
}): Promise<Blob> {
  if (file.size > MAX_PHOTO || !/^image\/(jpeg|png|webp)$/.test(file.type))
    throw new Error("Choose a JPG, PNG or WebP image up to 10 MB.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error("This image cannot be decoded. Export it as JPG or PNG."); });
    const w = image.naturalWidth, h = image.naturalHeight;
    if (!w || !h || w * h > 24000000) throw new Error("Use an image up to 24 megapixels.");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 320;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image processing is unavailable in this browser.");
    context.fillStyle = "#F4F4F0"; context.fillRect(0, 0, 320, 320);
    const scale = options.fit === "contain" ? Math.min(320 / w, 320 / h) : Math.max(320 / w, 320 / h);
    const clamp = (v: number | undefined) => Math.min(1, Math.max(0, v ?? 0.5));
    const x = options.fit === "contain" ? 0.5 : clamp(options.x);
    const y = options.fit === "contain" ? 0.5 : clamp(options.y);
    context.drawImage(image, (320 - w * scale) * x, (320 - h * scale) * y, w * scale, h * scale);
    for (const quality of [0.82, 0.7, 0.55]) {
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
        value => value ? resolve(value) : reject(new Error("Image compression failed.")), "image/webp", quality));
      if (blob.size <= 80 * 1024 && /^image\/(webp|jpeg|png)$/.test(blob.type)) return blob;
    }
    throw new Error("Image could not be reduced below 80 KB. Choose a simpler photo.");
  } finally { URL.revokeObjectURL(url); }
}

export async function uploadMenuPhoto(blob: Blob): Promise<string> {
  if (!auth.currentUser || auth.currentUser.isAnonymous)
    throw new Error("Sign in with your staff account before uploading images.");
  if (blob.size > 80 * 1024 || !/^image\/(webp|jpeg|png)$/.test(blob.type))
    throw new Error("Only optimised menu thumbnails can be uploaded.");
  const ext = blob.type === "image/webp" ? "webp" : blob.type === "image/png" ? "png" : "jpg";
  // Reuse the existing staff-authorized public image path. No rule widening.
  const object = ref(storage, `event-posters/menu-photo-${crypto.randomUUID()}.${ext}`);
  try {
    await uploadBytes(object, blob, { contentType: blob.type, cacheControl: "public,max-age=31536000,immutable" });
    return await getDownloadURL(object);
  } catch {
    throw new Error("Photo upload failed. Check the network and your staff upload permission, then retry.");
  }
}
