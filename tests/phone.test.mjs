// Unit tests for app/lib/phone.js (Day 24). The examples are the same as T1 in
// supabase/tests/client_management_day24_test.sql, so the browser and the database agree. Run with:  node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizePhone, phoneInputError, samePhone } from "../app/lib/phone.js";

const EXAMPLES = [
  ["9876543210", "+919876543210"],
  ["98765 43210", "+919876543210"],
  ["98765-43210", "+919876543210"],
  ["(98765) 43210", "+919876543210"],
  ["+91 98765 43210", "+919876543210"],
  ["+91-98765-43210", "+919876543210"],
  ["+91 (0) 98765 43210", "+919876543210"],
  ["+9109876543210", "+919876543210"],
  ["09876543210", "+919876543210"],
  ["919876543210", "+919876543210"],
  ["0091 98765 43210", "+919876543210"],
  ["  +91.98765.43210  ", "+919876543210"],
  ["+91 98765 43210 ext 12", "+919876543210"],
  ["+44 7911 123456", "+447911123456"],
  ["0044 7911 123456", "+447911123456"],
  ["+44 98765 43210", "+449876543210"],
  ["+1 (202) 555-0123", "+12025550123"],
  ["+971 50 123 4567", "+971501234567"],
  ["(+44) 7911 123456", "+447911123456"],
  ["\xa0+44 7911 123456", "+447911123456"],
  ["\t+44 7911 123456", "+447911123456"],
  ["Tel: +44 7911 123456", "+447911123456"],
  ["(+1) 202 555 0123", "+12025550123"],
  ["1234567", "1234567"],
  ["12345", null],
  ["", null],
  ["not a number", null],
  ["+123", null],
];

test("normalizePhone matches the database rules", () => {
  for (const [input, expected] of EXAMPLES) {
    assert.equal(normalizePhone(input), expected, `normalizePhone(${JSON.stringify(input)})`);
  }
  assert.equal(normalizePhone(null), null);
  assert.equal(normalizePhone(undefined), null);
});

test("formatting differences are the same number", () => {
  assert.ok(samePhone("98765 43210", "+91-98765-43210"));
  assert.ok(samePhone("(0) 98765-43210", "0091 9876543210"));
});

test("the same national digits in another country are a different number", () => {
  assert.ok(!samePhone("+44 98765 43210", "+91 98765 43210"));
  assert.ok(!samePhone("+44 98765 43210", "9876543210"));
  assert.ok(!samePhone("+1 202 555 0123", "2025550123"));
});

test("bracketed or prefixed country codes are recognised", () => {
  assert.ok(samePhone("(+44) 7911 123456", "+44 7911 123456"));
  assert.ok(samePhone("\xa0+44 7911 123456", "Tel: +44 7911 123456"));
  assert.ok(samePhone("\t+44 7911 123456", "0044 7911 123456"));
  assert.ok(!samePhone("(+44) 7911 123456", "(+91) 79111 23456"));
});

test("unrecognisable numbers never match", () => {
  assert.ok(!samePhone("123", "123"));
  assert.ok(!samePhone("", ""));
});

/* ----- phoneInputError (Add Lead validation, Day 25) ----- */

const INVALID = "Enter a valid number: 10 digits, or + and the country code.";

test("Add Lead accepts every format normalizePhone reads as a number with a country", () => {
  for (const input of [
    "9876543210",
    "98765 43210",
    "+91 98765 43210",
    "09876543210",
    "919876543210",
    "+91 (0) 98765 43210",
    "0091 98765 43210", // 14 digits including 00: refused before Day 25
    "+971 50 123 4567",
    "+971 50 123 4567 ext 12", // 14 digits including the extension: refused before Day 25
    "+44 7911 123456",
    "0044 7911 123456",
    "+1 (202) 555-0123",
    "+376 312 345", // 9 digits: short national numbers abroad were refused before Day 25
  ]) {
    assert.equal(phoneInputError(input), "", `phoneInputError(${JSON.stringify(input)})`);
    assert.ok(normalizePhone(input).startsWith("+"), `normalizePhone(${JSON.stringify(input)}) has a country code`);
  }
});

test("Add Lead still accepts 10 to 13 digit numbers without a recognisable country code, as before", () => {
  for (const input of ["12345678901", "123456789012", "1234567890123"]) {
    assert.equal(phoneInputError(input), "", `phoneInputError(${JSON.stringify(input)})`);
  }
});

test("Add Lead still refuses numbers that cannot be used", () => {
  assert.equal(phoneInputError(""), "Enter a phone number.");
  assert.equal(phoneInputError("   "), "Enter a phone number.");
  assert.equal(phoneInputError("not a number"), "Enter a phone number.");
  assert.equal(phoneInputError(null), "Enter a phone number.");
  for (const input of [
    "12345", // too short
    "1234567", // 7 to 9 digits without a country code: never accepted by the form
    "123456789",
    "12345678901234", // 14 digits without a country code
    "+123", // too short after +
    "+1234567", // 7 digits after +
    "+1234567890123456", // 16 digits after +: longer than any phone number
    "0091 123", // 00 + too few digits
    "+91 98765", // India with too few digits
  ]) {
    assert.equal(phoneInputError(input), INVALID, `phoneInputError(${JSON.stringify(input)})`);
  }
});

test("a valid number shared by several people stays valid (shared numbers are allowed)", () => {
  // Validation never looks at other records: two leads or clients may use the same number.
  assert.equal(phoneInputError("+91 98765 43210"), "");
  assert.equal(phoneInputError("98765-43210"), "");
  assert.ok(samePhone("+91 98765 43210", "98765-43210"));
});
