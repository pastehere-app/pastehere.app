import { expect, spyOn, test } from "bun:test";
import { megabytes } from "./limits";

test("unset or empty falls back without complaint", () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  expect(megabytes(undefined, "X", 15, 500)).toBe(15);
  expect(megabytes("  ", "X", 15, 500)).toBe(15);
  expect(err).not.toHaveBeenCalled();
  err.mockRestore();
});

test("accepts whole numbers in range", () => {
  expect(megabytes("1", "X", 15, 500)).toBe(1);
  expect(megabytes("500", "X", 15, 500)).toBe(500);
});

test("rejects anything else and says so", () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  for (const bad of ["0", "-5", "1.5", "501", "abc", "10MB"]) {
    expect(megabytes(bad, "X", 15, 500)).toBe(15);
  }
  expect(err).toHaveBeenCalledTimes(6);
  err.mockRestore();
});
