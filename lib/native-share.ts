export interface Receiver {
  postMessage(command: string): void;
  onmessage: ((event: MessageEvent<string>) => void) | null;
}

declare global {
  interface Window { PasteHereReceiver?: Receiver }
}

export interface IncomingShare {
  text: string;
  files: { name: string; type?: string }[];
}

// The Android receiver sends one reply per request. Never request the next
// chunk until this one has been accounted for against the deployment limit.
export function request(receiver: Receiver, command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    receiver.onmessage = ({ data }) => {
      receiver.onmessage = null;
      if (data === "error") reject(new Error("Cannot read share"));
      else resolve(data);
    };
    receiver.postMessage(command);
  });
}

export async function readAttachment(
  receiver: Receiver, index: number, meta: IncomingShare["files"][number], limit: number,
) {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  while (true) {
    const data = await request(receiver, String(index));
    if (!data) return new File(chunks, meta.name, { type: meta.type });
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    size += bytes.length;
    if (size > limit) return null;
    chunks.push(bytes);
  }
}

export function outgoingData(kind: string, content: string): ShareData {
  return kind === "link" ? { url: content.trim() } : { text: content };
}
