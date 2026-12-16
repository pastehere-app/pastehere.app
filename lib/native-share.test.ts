import { expect, test } from "bun:test";
import { outgoingData, readAttachment, type Receiver } from "./native-share";

function receiver(...responses: string[]): Receiver {
  return {
    onmessage: null,
    postMessage(command) {
      expect(command).toBe("2");
      const data = responses.shift();
      if (data === undefined) throw new Error("Unexpected request");
      this.onmessage?.(new MessageEvent("message", { data }));
    },
  };
}

const meta = { name: "写真.png", type: "image/png" };

test("shares URLs as links and preserves code whitespace", () => {
  expect(outgoingData("link", " https://example.org/#a ")).toEqual({ url: "https://example.org/#a" });
  expect(outgoingData("code", "  x\n")).toEqual({ text: "  x\n" });
});

test("reassembles binary chunks at the exact limit", async () => {
  const file = await readAttachment(receiver("AP8=", "AQ==", ""), 2, meta, 3);
  expect(file?.name).toBe(meta.name);
  expect(file?.type).toBe(meta.type);
  expect(Array.from(await file!.bytes())).toEqual([0, 255, 1]);
});

test("stops reading as soon as the limit is exceeded", async () => {
  expect(await readAttachment(receiver("AP8=", "AQ=="), 2, meta, 2)).toBeNull();
});

test("provider failure never yields a truncated file", async () => {
  await expect(readAttachment(receiver("AQ==", "error"), 2, meta, 3)).rejects.toThrow();
});
