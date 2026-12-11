// Files the farmer attaches in the assistant: photos (receipts, logbook pages,
// sick birds), PDFs, and plain text or CSV.

/** Sent to the AI as a file. */
export interface Attachment {
  name: string;
  mimeType: string;
  /** Base64, without the data: prefix. */
  data: string;
}

export type AttachmentKind = 'image' | 'pdf' | 'text';

/** What the farmer picked, ready to send. Text files go in the message itself. */
export type Prepared =
  | { kind: 'image'; name: string; file: Attachment; preview: string }
  | { kind: 'pdf'; name: string; file: Attachment }
  | { kind: 'text'; name: string; text: string };

export const MAX_FILES = 5;
export const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,application/pdf,text/plain,text/csv,.csv,.txt';
/** The providers take up to about 20–32 MB a request; this leaves room for the chat. */
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_BYTES = 200 * 1024;
/** Photos are shrunk to this many pixels on the long side: plenty to read handwriting, and quick to send on mobile data. */
const MAX_IMAGE_SIDE = 1600;

export function kindOf(file: Pick<File, 'name' | 'type'>): AttachmentKind | null {
  const type = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  if (type === 'text/plain' || type === 'text/csv' || /\.(csv|txt)$/.test(name)) return 'text';
  return null;
}

export class AttachmentError extends Error {}

const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

function toBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Redraws a photo as a JPEG no bigger than MAX_IMAGE_SIDE. */
async function shrinkImage(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new AttachmentError(`Couldn’t open the photo ${file.name}. Try a JPEG or PNG.`);
  }
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new AttachmentError(`Couldn’t prepare the photo ${file.name}.`);
  context.fillStyle = '#fff'; // transparent PNGs would otherwise turn black
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new AttachmentError(`Couldn’t prepare the photo ${file.name}.`);
  return blob;
}

export async function prepare(file: File): Promise<Prepared> {
  const kind = kindOf(file);
  if (!kind) throw new AttachmentError(`${file.name} can’t be read by the assistant. Attach a photo, a PDF, or a text or CSV file.`);
  if (kind === 'text') {
    if (file.size > MAX_TEXT_BYTES) throw new AttachmentError(`${file.name} is too long. Attach a file under 200 KB.`);
    return { kind, name: file.name, text: await file.text() };
  }
  if (kind === 'pdf') {
    if (file.size > MAX_PDF_BYTES) throw new AttachmentError(`${file.name} is ${mb(file.size)}. Attach a PDF under ${mb(MAX_PDF_BYTES)}.`);
    return { kind, name: file.name, file: { name: file.name, mimeType: 'application/pdf', data: toBase64(await file.arrayBuffer()) } };
  }
  const data = toBase64(await (await shrinkImage(file)).arrayBuffer());
  return { kind, name: file.name, file: { name: file.name, mimeType: 'image/jpeg', data }, preview: `data:image/jpeg;base64,${data}` };
}

/** The message as the AI receives it: the farmer's words, then any text files in full. */
export function messageText(text: string, files: Prepared[]): string {
  const inline = files.flatMap((f) => (f.kind === 'text' ? [`File "${f.name}":\n${f.text}`] : []));
  const attached = files.filter((f) => f.kind !== 'text').map((f) => f.name);
  return [
    text,
    ...(attached.length && !text ? [`(The farmer sent ${attached.length === 1 ? 'a file' : 'files'} without a message: ${attached.join(', ')}.)`] : []),
    ...inline,
  ].filter(Boolean).join('\n\n');
}
