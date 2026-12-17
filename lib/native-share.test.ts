import { expect, test } from "bun:test";
import { outgoingData } from "./native-share";

test("shares URLs as links and preserves code whitespace", () => {
  expect(outgoingData("link", " https://example.org/#a ")).toEqual({ url: "https://example.org/#a" });
  expect(outgoingData("code", "  x\n")).toEqual({ text: "  x\n" });
});
