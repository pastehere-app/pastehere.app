import { expect, test } from "bun:test";
import { pgCode } from "./index";

test("SQLSTATE survives separate bundled driver classes", () => {
  class DriverError extends Error {
    code = "23505";
  }
  expect(pgCode(new DriverError())).toBe("23505");
  expect(pgCode(new Error())).toBeUndefined();
  expect(pgCode(null)).toBeUndefined();
});
