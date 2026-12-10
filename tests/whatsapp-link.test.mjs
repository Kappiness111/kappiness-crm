// Unit tests for whatsappLink (app/lib/leads.js, Day 25). It must reuse normalizePhone (app/lib/phone.js): wa.me needs
// the full international number without "+", and a number without a known country code gets no link rather than a
// guessed one. Run with:  node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { whatsappLink } from "../app/lib/leads.js";
import { normalizePhone } from "../app/lib/phone.js";

test("Indian numbers in every accepted format link to the same +91 chat", () => {
  for (const input of [
    "9876543210",
    "98765 43210",
    "98765-43210",
    "+91 98765 43210",
    "+91-98765-43210",
    "+91 (0) 98765 43210",
    "+9109876543210",
    "09876543210", // was wa.me/09876543210 before Day 25
    "919876543210",
    "0091 98765 43210", // was wa.me/00919876543210
    "+91 98765 43210 ext 12", // was wa.me/91987654321012
  ]) {
    assert.equal(whatsappLink(input), "https://wa.me/919876543210", `whatsappLink(${JSON.stringify(input)})`);
  }
});

test("international numbers keep their own country code", () => {
  assert.equal(whatsappLink("+971 50 123 4567"), "https://wa.me/971501234567");
  assert.equal(whatsappLink("+971 50 123 4567 ext 12"), "https://wa.me/971501234567"); // was wa.me/97150123456712
  assert.equal(whatsappLink("+44 7911 123456"), "https://wa.me/447911123456");
  assert.equal(whatsappLink("0044 7911 123456"), "https://wa.me/447911123456"); // was wa.me/00447911123456
  assert.equal(whatsappLink("(+44) 7911 123456"), "https://wa.me/447911123456");
  assert.equal(whatsappLink("+1 (202) 555-0123"), "https://wa.me/12025550123");
  // The same ten national digits abroad are NOT turned into an Indian number.
  assert.equal(whatsappLink("+44 98765 43210"), "https://wa.me/449876543210");
});

test("the link always matches normalizePhone, so it never invents or changes a country code", () => {
  for (const input of ["98765 43210", "+971 50 123 4567", "0044 7911 123456", "+1 202 555 0123"]) {
    assert.equal(whatsappLink(input), `https://wa.me/${normalizePhone(input).slice(1)}`);
  }
});

test("numbers without a recognisable country code, or not numbers at all, get no link", () => {
  for (const input of ["12345678901", "447911123456x", "1234567", "12345", "", "not a number", null, undefined]) {
    assert.equal(whatsappLink(input), null, `whatsappLink(${JSON.stringify(input)})`);
  }
});
