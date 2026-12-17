"""Check generated synthetic XML using local official schemas and SaxonC-HE.

Usage: python scripts/verify-oioubl-schemas.py XML_DIR OIOUBL_UNZIP_DIR UBL_2_XSD_DIR
Requires lxml and saxonche, installed outside the application environment.
"""
import sys
from pathlib import Path

from lxml import etree
from saxonche import PySaxonProcessor

if len(sys.argv) != 4:
    raise SystemExit(__doc__)
xml_dir, official, ubl2 = map(Path, sys.argv[1:])
schemas = {
    "2.02": etree.XMLSchema(etree.parse(str(ubl2 / "maindoc/UBL-Invoice-2.0.xsd"))),
    "2.1": etree.XMLSchema(etree.parse(str(official / "Schemas/UBL_v2.1/maindoc/UBL-Invoice-2.1.xsd"))),
}
ns = {
    "cac": "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
    "cbc": "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
}


def check_fixture(invoice, payment, tax):
    def expect(element, path, value):
        actual = element.xpath(path + "/text()", namespaces=ns)
        if actual != [value]:
            raise ValueError(f"{path}: expected {value}, got {actual}")

    order = "cac:OrderReference/cbc:ID"
    expect(invoice, order, "4567890123")
    customer = "cac:AccountingCustomerParty/cac:Party/"
    expect(invoice, customer + "cbc:EndpointID", "5790000000013")
    expect(invoice, customer + "cac:Contact/cbc:ID", "BUYER-ABC")
    lines = invoice.xpath("cac:InvoiceLine", namespaces=ns)
    for index, (line, position) in enumerate(zip(lines, ("10", "0020"), strict=True), 1):
        expect(line, "cbc:ID", str(index))
        expect(line, "cac:OrderLineReference/cbc:LineID", position)
        expect(line, "cac:OrderLineReference/" + order, "4567890123")
    bank = payment == "bank"
    means = "cac:PaymentMeans/"
    expect(invoice, means + "cbc:PaymentMeansCode", "42" if bank else "31")
    expect(invoice, means + "cbc:PaymentChannelCode", "DK:BANK" if bank else "IBAN")
    expect(invoice, means + "cbc:PaymentDueDate", "2026-06-16")
    account = means + "cac:PayeeFinancialAccount/"
    expect(invoice, account + "cbc:ID", "0000456789" if bank else "DK6712345678901234")
    branch = account + "cac:FinancialInstitutionBranch/"
    if bank:
        expect(invoice, branch + "cbc:ID", "3409")
    expect(invoice, branch + "cac:FinancialInstitution/cbc:ID", "DABADKKK" if bank else "SYNFDKKK")
    expect(invoice, "cac:TaxTotal/cbc:TaxAmount", "0.00" if tax == "exempt" else "25.00")
    expect(invoice, "cac:LegalMonetaryTotal/cbc:PayableAmount", "100.00" if tax == "exempt" else "125.00")


with PySaxonProcessor(license=False) as processor:
    # SaxonC's optimizer may reject this compiled official stylesheet.
    processor.set_configuration_property("http://saxon.sf.net/feature/optimizationLevel", "0")
    transform = processor.new_xslt30_processor().compile_stylesheet(
        stylesheet_file=str(official / "Stylesheets/OIOUBL_Invoice_Schematron.xsl")
    )
    for version in ("2.02", "2.1"):
        for tax in ("exempt", "vat"):
            for payment in ("bank", "iban"):
                path = xml_dir / f"{version}-{tax}-{payment}.xml"
                document = etree.parse(str(path))
                schemas[version].assertValid(document)
                check_fixture(document.getroot(), payment, tax)
                report = etree.fromstring(transform.transform_to_string(source_file=str(path)).encode())
                errors = report.xpath('//*[local-name()="Error"]')
                if errors:
                    raise SystemExit(f"{path.name}: {len(errors)} Schematron errors: {etree.tostring(errors[0], encoding='unicode')}")
                print(f"{path.name}: fixture fields OK, XSD valid, 0 Schematron errors")
