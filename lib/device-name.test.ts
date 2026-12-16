import { expect, test } from "bun:test";
import { openName, sealName } from "./device-name";

test("device names are padded and bound to the room and device", async () => {
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
  for (const name of ["Laptop", "猫".repeat(40), "📱 Phone"]) {
    const value = await sealName(key, "room", "id", ` ${name} `);
    expect(value).toHaveLength(208);
    expect(await openName(key, "room", "id", value)).toBe(name);
    expect(await openName(key, "room", "other", value)).toBe("");
    expect(await openName(key, "other", "id", value)).toBe("");
  }
  expect(await sealName(key, "room", "id", "   ")).toBeNull();
  expect(await openName(key, "room", "id", "broken")).toBe("");
});
