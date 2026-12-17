// Generate only synthetic XML for independent offline XSD/Schematron checks.
// Usage: bun run scripts/verify-oioubl-synthetic.ts /path/to/empty/output-dir
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildPublicEInvoiceOioUblXml, validateOioUblPayload } from "../src/core/public-einvoice";

const outputDir = process.argv[2];
if (!outputDir) throw new Error("Provide an output directory for synthetic XML");
mkdirSync(outputDir, { recursive: true });
const base = {
  invoiceType: "full" as const, issueDate: "2026-05-16", dueDate: "2026-06-16", currency: "DKK",
  seller: { name: "Synthetic Seller", address: "Synthetic Road 1", vatOrCvr: "DK12345678" },
  buyer: { name: "Synthetic Buyer", address: "Synthetic Road 2", eanNumber: "5790000000013", publicRecipient: true, buyerReference: "BUYER-ABC", orderReference: "4567890123" },
  lines: [
    { description: "Synthetic work", orderLineId: "10", quantity: 1, unitPriceExVat: 60, lineTotalExVat: 60 },
    { description: "Synthetic goods", orderLineId: "0020", quantity: 2, unitPriceExVat: 20, lineTotalExVat: 40 },
  ],
  totals: { netAmount: 100, vatRate: 0.25, vatAmount: 25, grossAmount: 125 },
};
for (const version of ["2.02", "2.1"] as const) for (const exempt of [false, true]) for (const iban of [false, true]) {
  const payload = {
    ...base,
    payment: iban ? { iban: "DK6712345678901234", bic: "SYNFDKKK" } : { registrationNo: "3409", accountNo: "456789", iban: "DK2030000000456789", bic: "DABADKKK" },
    ...(exempt ? {
      lines: base.lines.map((line) => ({ ...line, taxClassification: "exempt" as const })),
      totals: { netAmount: 100, vatAmount: 0, grossAmount: 100 },
    } : {}),
  };
  const name = `${version}-${exempt ? "exempt" : "vat"}-${iban ? "iban" : "bank"}.xml`;
  const errors = validateOioUblPayload("2026-0001", payload, payload.buyer.eanNumber);
  if (errors.length) throw new Error(errors.join(", "));
  writeFileSync(join(outputDir, name), buildPublicEInvoiceOioUblXml("2026-0001", payload, undefined, version));
}
