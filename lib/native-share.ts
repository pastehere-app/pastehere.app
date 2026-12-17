export function outgoingData(kind: string, content: string): ShareData {
  return kind === "link" ? { url: content.trim() } : { text: content };
}
