import { encryptBytes, decryptBytes } from "./crypto/aes";
import { b64encode, b64decode } from "./crypto/b64";

// Counted in UTF-16 units, as the input's maxLength does. Each unit is at most
// 3 UTF-8 bytes (a surrogate pair is 4 bytes for 2 units), so 40 always fits
// in the 128-byte padded block below.
export const NAME_LIMIT = 40;

export async function sealName(key: CryptoKey, room: string, id: string, value: string) {
  const name = value.trim();
  if (!name) return null;
  if (name.length > NAME_LIMIT) throw new RangeError("Device name too long");
  // Fixed size hides the name length, including for multi-byte characters.
  const padded = new Uint8Array(128);
  padded.set(new TextEncoder().encode(name));
  const { iv, ciphertext } = await encryptBytes(key, `device-name:${room}:${id}`, padded);
  return b64encode(new Uint8Array([...iv, ...ciphertext]));
}

export async function openName(key: CryptoKey, room: string, id: string, value?: string | null) {
  if (!value) return "";
  try {
    const bytes = b64decode(value);
    const data = await decryptBytes(key, `device-name:${room}:${id}`, bytes.slice(0, 12), bytes.slice(12));
    return new TextDecoder().decode(data).replace(/\0+$/, "");
  } catch {
    // A corrupt label should leave the rest of the device list usable.
    return "";
  }
}
