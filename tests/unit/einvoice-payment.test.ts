import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, migrate } from "../../src/core/db";
import { ensureCompanyDirs } from "../../src/core/paths";
import { issueInvoice } from "../../src/core/issued-invoices";
import { validateInvoice } from "../../src/core/invoice";
import { approvedOioUblXml, buildPublicEInvoiceOioUblXml, exportPublicEInvoiceOioUbl, transmitPublicEInvoicePeppol, validateOioUblPayload } from "../../src/core/public-einvoice";

const account = { registrationNo: "1234", accountNo: "5678901234", iban: "DK6712345678901234", bic: "SYNFDKKK" };
const sharedCodeAccount = { registrationNo: "3409", accountNo: "456789", iban: "DK2030000000456789", bic: "DABADKKK" };
const invoice = {
  invoiceType: "full" as const, issueDate: "2026-05-16", dueDate: "2026-06-16", currency: "DKK",
  seller: { name: "Synthetic Seller", address: "Synthetic Road 1", vatOrCvr: "DK12345678" },
  buyer: { name: "Synthetic Buyer", address: "Synthetic Road 2", eanNumber: "5790000000013", publicRecipient: true, buyerReference: "BUYER-ABC", orderReference: "ORDER-789" },
  lines: [{ description: "Synthetic test work", quantity: 1, unitPriceExVat: 100, lineTotalExVat: 100 }],
  totals: { netAmount: 100, vatRate: 0.25, vatAmount: 25, grossAmount: 125 },
};
const accessPoint = { accessPointId: "synthetic", endpointUrl: "https://example.invalid", senderEndpointId: "synthetic" };

describe("OIOUBL payment from issued evidence", () => {
  for (const version of ["2.1", "2.02"] as const) for (const exempt of [false, true]) {
    test(`${version}: ${exempt ? "exempt" : "25%"} has exact payment and references`, () => {
      const payload = { ...invoice, payment: account, ...(exempt ? { totals: { netAmount: 100, vatRate: 0, vatAmount: 0, grossAmount: 100 } } : {}) };
      expect(validateOioUblPayload("2026-0001", payload, payload.buyer.eanNumber)).toEqual([]);
      const xml = buildPublicEInvoiceOioUblXml("2026-0001", payload, undefined, version);
      const payment = xml.match(/<cac:PaymentMeans>([\s\S]*?)<\/cac:PaymentMeans>/)![1]!;
      expect(payment).toContain(">42</cbc:PaymentMeansCode>");
      expect(payment).toContain(">DK:BANK</cbc:PaymentChannelCode>");
      expect(payment).toContain("<cbc:PaymentDueDate>2026-06-16</cbc:PaymentDueDate>");
      expect(payment).toContain("<cac:PayeeFinancialAccount>\n      <cbc:ID>5678901234</cbc:ID>");
      expect(payment).toContain("<cac:FinancialInstitutionBranch>\n        <cbc:ID>1234</cbc:ID>");
      if (version === "2.1") expect(xml).toContain("<cbc:BuyerReference>BUYER-ABC</cbc:BuyerReference>");
      else expect(xml).not.toContain("<cbc:BuyerReference>");
      expect(xml).toContain("<cac:Contact>\n        <cbc:ID>BUYER-ABC</cbc:ID>");
      expect(xml).toContain("<cac:OrderReference>\n    <cbc:ID>ORDER-789</cbc:ID>");
      expect(xml).not.toContain("<cbc:ID>TEST</cbc:ID>");
      expect(xml).toContain(`<cbc:TaxAmount currencyID="DKK">${exempt ? "0.00" : "25.00"}</cbc:TaxAmount>`);
      expect(xml).toContain(`<cbc:PayableAmount currencyID="DKK">${exempt ? "100.00" : "125.00"}</cbc:PayableAmount>`);
    });
  }
  test("a shared IBAN code requires the documented local branch, BIC and same account", () => {
    const errors = (payment: typeof sharedCodeAccount) => validateOioUblPayload("2026-0001", { ...invoice, payment }, invoice.buyer.eanNumber);
    expect(errors(sharedCodeAccount)).toEqual([]);
    expect(errors({ ...sharedCodeAccount, bic: "DABADKKKXXX", accountNo: "0000456789" })).toEqual([]);
    for (const change of [
      { registrationNo: "3408" }, { accountNo: "456780" }, { iban: "DK5530010000456789" },
      { bic: "SYNFDKKK" }, { bic: "DABADKKKABC" }, { bic: "" },
    ]) expect(errors({ ...sharedCodeAccount, ...change }).join(" ")).toContain("conflicts");
    expect(errors({ ...sharedCodeAccount, iban: "DK2130000000456789" }).join(" ")).toContain("checksum");
    expect(errors({ ...sharedCodeAccount, iban: "DK203000000045678" }).join(" ")).toContain("format");
    // 00 and 97 give the same remainder, but only 97 is the calculated check pair.
    expect(errors({ ...sharedCodeAccount, accountNo: "456761", iban: "DK9730000000456761" })).toEqual([]);
    expect(errors({ ...sharedCodeAccount, accountNo: "456761", iban: "DK0030000000456761" }).join(" ")).toContain("checksum");
  });
  test("order positions belong to the buyer and only appear on identified lines", () => {
    const line = { ...invoice.lines[0]!, orderLineId: "0010" };
    const payload = {
      ...invoice, payment: account, lines: [line, invoice.lines[0]!],
      totals: { netAmount: 200, vatRate: 0.25, vatAmount: 50, grossAmount: 250 },
    };
    expect(validateInvoice(payload).ok).toBe(true);
    for (const version of ["2.02", "2.1"] as const) {
      const xml = buildPublicEInvoiceOioUblXml("2026-0001", payload, undefined, version);
      const lines = xml.split("<cac:InvoiceLine>").slice(1);
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain("<cbc:LineID>0010</cbc:LineID>");
      expect(lines[0]).toContain("<cac:OrderReference>\n        <cbc:ID>ORDER-789</cbc:ID>");
      expect(lines[1]).not.toContain("OrderLineReference");
      const noOrder = { ...invoice, payment: account, buyer: { ...invoice.buyer, orderReference: undefined } };
      expect(buildPublicEInvoiceOioUblXml("2026-0001", noOrder, undefined, version)).not.toMatch(/cac:Order(Line)?Reference/);
    }
    for (const invalid of [
      { ...payload, buyer: { ...invoice.buyer, orderReference: undefined } },
      ...["", " ", "TEST", "demo", "10\u0000"].map((orderLineId) => ({ ...payload, lines: [{ ...line, orderLineId }, invoice.lines[0]!] })),
    ]) {
      expect(validateInvoice(invalid).errors.join(" ")).toContain("orderLineId");
      expect(validateOioUblPayload("2026-0001", invalid, invoice.buyer.eanNumber).join(" ")).toContain("orderLineId");
    }
  });
  test("a header-only approval is never reused for newly supplied line references", () => {
    const payload = { ...invoice, payment: account };
    const xml = buildPublicEInvoiceOioUblXml("2026-0001", payload, undefined, "2.1");
    expect(xml).not.toContain("OrderLineReference");
    const hash = createHash("sha256").update(xml).digest("hex");
    expect(approvedOioUblXml("2026-0001", payload, new Uint8Array(), hash)).toBe(xml);
    const changed = { ...payload, lines: [{ ...invoice.lines[0]!, orderLineId: "10" }] };
    expect(approvedOioUblXml("2026-0001", changed, new Uint8Array(), hash)).toBeUndefined();
  });
  test("short Danish account numbers are left padded without changing the account", () => {
    const payload = { ...invoice, payment: { registrationNo: "1234", accountNo: "456789" } };
    expect(validateOioUblPayload("2026-0001", payload, payload.buyer.eanNumber)).toEqual([]);
    expect(buildPublicEInvoiceOioUblXml("2026-0001", payload)).toContain("<cbc:ID>0000456789</cbc:ID>");
  });
  test("IBAN and BIC map to international transfer without a branch ID", () => {
    const payload = { ...invoice, payment: { iban: account.iban, bic: account.bic } };
    expect(validateOioUblPayload("2026-0001", payload, payload.buyer.eanNumber)).toEqual([]);
    for (const version of ["2.1", "2.02"] as const) {
      const xml = buildPublicEInvoiceOioUblXml("2026-0001", payload, undefined, version);
      const payment = xml.match(/<cac:PaymentMeans>([\s\S]*?)<\/cac:PaymentMeans>/)![1]!;
      expect(payment).toContain(">31</cbc:PaymentMeansCode>");
      expect(payment).toContain(">IBAN</cbc:PaymentChannelCode>");
      expect(payment).toContain(`<cbc:ID>${account.iban}</cbc:ID>`);
      expect(payment).toContain(`<cac:FinancialInstitution>\n          <cbc:ID>${account.bic}</cbc:ID>`);
      expect(payment).not.toContain("<cac:FinancialInstitutionBranch>\n        <cbc:ID>");
    }
  });
  test("invalid payment and identity stop before provider, including legacy rows", async () => {
    const root = mkdtempSync(join(tmpdir(), "synthetic-payment-boundary-"));
    const db = openDb(ensureCompanyDirs(root).db); migrate(db);
    try {
      const bad = [
        { ...invoice },
        { ...invoice, payment: { registrationNo: "123", accountNo: account.accountNo } },
        { ...invoice, payment: { ...account, iban: "DK0012345678901234" } },
        { ...invoice, payment: { ...account, accountNo: "5678901235" } },
        { ...invoice, payment: { iban: account.iban } },
        { ...invoice, payment: { ...account, type: "FIK" } },
        { ...invoice, payment: { registrationNo: "1234", accountNo: "12345678901" } },
        { ...invoice, payment: account, buyer: { ...invoice.buyer, buyerReference: "TEST" } },
        { ...invoice, payment: account, buyer: { ...invoice.buyer, buyerReference: "Demo" } },
        { ...invoice, payment: account, buyer: { ...invoice.buyer, orderReference: " " } },
        { ...invoice, payment: account, lines: [{ ...invoice.lines[0], orderLineId: 10 }] },
        { ...invoice, payment: account, buyer: { ...invoice.buyer, buyerReference: "", orderReference: "ORDER-789" } },
      ];
      let sends = 0;
      for (const [i, value] of bad.entries()) {
        const number = `2026-BAD-${i}`;
        const id = (db.query("INSERT INTO documents (source,sha256_hash,invoice_no,invoice_date,document_type,payload_json) VALUES ('synthetic',?,?,?,'issued_invoice',?) RETURNING id").get(`bad-${i}`, number, invoice.issueDate, JSON.stringify(value)) as { id: number }).id;
        const result = await transmitPublicEInvoicePeppol(db, { invoiceDocumentId: id, accessPoint }, async () => { sends++; return { ok: true, transmissionId: "never", transmittedAt: "2026-05-16T00:00:00Z" }; });
        expect(result.ok).toBe(false);
        expect(result.errors.length).toBeGreaterThan(0);
      }
      expect(sends).toBe(0);
    } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
  });
  test("previously exported legacy XML without payment cannot bypass transmit validation", async () => {
    const root = mkdtempSync(join(tmpdir(), "synthetic-legacy-transmit-"));
    const db = openDb(ensureCompanyDirs(root).db); migrate(db);
    try {
      const id = (db.query("INSERT INTO documents (source,sha256_hash,invoice_no,invoice_date,document_type,payload_json) VALUES ('synthetic','legacy','2026-LEGACY',?,'issued_invoice',?) RETURNING id").get(invoice.issueDate, JSON.stringify(invoice)) as { id: number }).id;
      const oldXml = buildPublicEInvoiceOioUblXml("2026-LEGACY", invoice);
      expect(oldXml).not.toContain("<cac:PaymentMeans>");
      const hash = createHash("sha256").update(oldXml).digest("hex");
      db.run("INSERT INTO peppol_submissions(invoice_document_id,invoice_no,idempotency_key,submission_reference,access_point_id,receiver_endpoint_id,oioubl_sha256,envelope_sha256,envelope_xml,status) VALUES (?,?,?,?,?,?,?,?,?,'prepared')", [id, "2026-LEGACY", "legacy-key", "legacy-ref", "synthetic", "GLN:5790000000013", hash, "b".repeat(64), "legacy evidence"]);
      let sends = 0;
      const result = await transmitPublicEInvoicePeppol(db, { invoiceDocumentId: id, accessPoint }, async () => { sends++; return { ok: true, transmissionId: "never", transmittedAt: "2026-05-16T00:00:00Z" }; });
      expect(result.ok).toBe(false); expect(result.errors.join(" ")).toContain("payment"); expect(sends).toBe(0);
    } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
  });
  test("snapshot survives changed bank settings; old submission hash blocks a second transport", async () => {
    const root = mkdtempSync(join(tmpdir(), "synthetic-payment-snapshot-"));
    const db = openDb(ensureCompanyDirs(root).db); migrate(db);
    try {
      db.run("INSERT INTO bank_accounts (slug,name,currency,registration_no,account_no,iban,bic) VALUES ('synthetic','Synthetic Bank','DKK',?,?,?,?)", [account.registrationNo, account.accountNo, account.iban, account.bic]);
      const issued = issueInvoice(db, root, invoice);
      expect(issued.ok).toBe(true);
      db.run("UPDATE bank_accounts SET registration_no='2222',account_no='3333333333',iban=NULL,bic=NULL");
      const xml = exportPublicEInvoiceOioUbl(db, { invoiceDocumentId: issued.documentId! });
      expect(xml.ok).toBe(true);
      expect(xml.xml).toContain("<cbc:ID>5678901234</cbc:ID>");
      expect(xml.xml).not.toContain("3333333333");
      expect(xml.sha256).toBe(createHash("sha256").update(xml.xml!).digest("hex"));
      db.run("INSERT INTO peppol_submissions(invoice_document_id,invoice_no,idempotency_key,submission_reference,access_point_id,receiver_endpoint_id,oioubl_sha256,envelope_sha256,envelope_xml,status) VALUES (?,?,?,?,?,?,?,?,?,'acknowledged')", [issued.documentId!, issued.invoiceNumber!, "old-key", "old-ref", "synthetic", "GLN:5790000000013", "a".repeat(64), "b".repeat(64), "old evidence"]);
      let sends = 0;
      const result = await transmitPublicEInvoicePeppol(db, { invoiceDocumentId: issued.documentId!, accessPoint }, async () => { sends++; return { ok: true, transmissionId: "never", transmittedAt: "2026-05-16T00:00:00Z" }; });
      expect(result.ok).toBe(false); expect(result.errors.join(" ")).toContain("different XML artifact"); expect(sends).toBe(0);
    } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
  });
});
