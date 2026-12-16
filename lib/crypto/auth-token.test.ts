import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { authHeaders, saveAuthToken } from "./auth-token";
import { idb } from "./idb";
import * as identity from "./identity";

afterEach(() => mock.restore());

test("a fresh pairing uses the ID saved with its token", async () => {
  const put = spyOn(idb, "put").mockResolvedValue("room");
  const token = new Uint8Array(32).fill(1);
  await saveAuthToken("room", token, "paired");
  expect(put).toHaveBeenCalledWith("roomAuth", "room", { deviceId: "paired", token });
  spyOn(idb, "get").mockResolvedValue(put.mock.calls[0][2]);
  expect(await authHeaders("room")).toEqual({
    "x-device-id": "paired",
    "x-room-token": Buffer.from(token).toString("base64"),
  });
});

test("older token-only records keep using the profile ID", async () => {
  const token = new Uint8Array(32);
  spyOn(idb, "get").mockResolvedValue(token);
  spyOn(identity, "getDeviceIdentity").mockResolvedValue({
    deviceId: "profile",
    publicKey: new Uint8Array(32),
    getPrivateKey: async () => new Uint8Array(32),
  });
  expect((await authHeaders("room"))["x-device-id"]).toBe("profile");
});
