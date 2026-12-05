// Unit tests for whatsappMessageLink (app/lib/followUpMessages.js, Day 25): the follow-up WhatsApp dialog's link. It must
// use whatsappLink (app/lib/leads.js), keep the prepared / edited text exactly, and give no link for a number without a
// recognisable country code. Run with:  node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { MESSAGE_TEMPLATES, whatsappMessageLink } from "../app/lib/followUpMessages.js";
import { whatsappLink } from "../app/lib/leads.js";

const row = { client_name: "Asha Menon", proposed_starts_at: null, due_date: null };

test("the number part is exactly whatsappLink, for Indian and international formats", () => {
  for (const phone of ["9876543210", "09876543210", "0091 98765 43210", "+91 98765 43210 ext 12", "+971 50 123 4567", "0044 7911 123456"]) {
    assert.equal(whatsappMessageLink(phone, ""), whatsappLink(phone), `whatsappMessageLink(${JSON.stringify(phone)})`);
    assert.ok(whatsappMessageLink(phone, "Hi").startsWith(`${whatsappLink(phone)}?text=`));
  }
  assert.equal(whatsappMessageLink("09876543210", ""), "https://wa.me/919876543210"); // was wa.me/09876543210
  assert.equal(whatsappMessageLink("+971 50 123 4567 ext 12", ""), "https://wa.me/971501234567"); // was wa.me/97150123456712
});

test("every prepared message is carried unchanged in the link", () => {
  for (const template of MESSAGE_TEMPLATES) {
    const text = template.build(row, "Dr. Rao");
    const url = new URL(whatsappMessageLink("+91 98765 43210", text));
    assert.equal(url.origin + url.pathname, "https://wa.me/919876543210");
    assert.equal(url.searchParams.get("text"), text, template.id);
  }
});

test("edited text with special characters is encoded, and empty text adds no query", () => {
  const text = "Hello & welcome? 50% off #1 / ok\nNew line";
  assert.equal(new URL(whatsappMessageLink("9876543210", text)).searchParams.get("text"), text);
  assert.equal(whatsappMessageLink("9876543210", ""), "https://wa.me/919876543210");
});

test("no link for a number without a recognisable country code, or no number", () => {
  for (const phone of ["12345678901", "1234567", "12345", "", null, undefined, "not a number"]) {
    assert.equal(whatsappMessageLink(phone, "Hello"), null, `whatsappMessageLink(${JSON.stringify(phone)})`);
  }
});
