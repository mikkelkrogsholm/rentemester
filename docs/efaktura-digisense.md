# E-faktura via Digisense — opsætning og brug

Sådan kobler du Rentemester på **Digisense**, så en virksomhed kan **sende og
modtage** e-fakturaer (OIOUBL / Peppol BIS 3.0) over **NemHandel** og **PEPPOL**.
Digisense er Rentemesters compliance-partner og leverer det **certificerede
access point** — Rentemester genererer fakturaen, Digisense transporterer den.

> Status: det eksisterende standardflow er testet end-to-end mod DigiSense TEST
> med ægte OIOUBL-validering, acknowledged levering og deduplikeret inbound.
> PDF-vedhæftningen er også testet end-to-end i DigiSense TEST: en syntetisk
> faktura med en registreret testafsenders CVR blev forhåndskontrolleret, udstedt
> og leveret til licensens test-GLN. Den modtagne PDF var byte-identisk med den
> godkendte PDF, og et gentaget afsendelseskald returnerede det eksisterende
> resultat. Produktion
> er ikke aktiveret eller prøvet og kræver en særskilt go-live-godkendelse. Se
> [Test vs. produktion](#test-vs-produktion).

Relateret: [peppol-nemhandel.md](peppol-nemhandel.md) (format/transport-baggrund),
[mcp-tool-surface.md](mcp-tool-surface.md) (agent-/MCP-kontrakten),
[compliance/requirements.md](compliance/requirements.md).

---

## Overblik — fire trin

| Trin | Hvad | Kommando (CLI) | MCP-tool |
|------|------|----------------|----------|
| 0 | Få en API license-key hos Digisense | *(uden for systemet — se nedenfor)* | — |
| 1 | Gem nøglen i Rentemester | `efaktura konfigurer` | `efaktura_konfigurer` |
| 2 | Registrér virksomheden i NemHandel | `efaktura registrer` | `efaktura_registrer` |
| 2b | Sikker onboarding fra ledgerprofilen | `efaktura onboard` | `efaktura_onboard` |
| 2c | Lokal readiness (redacted) | `efaktura onboarding-status` | `efaktura_onboarding_status` |
| 2a | Registrér test-GLN (kun testmiljø) | `efaktura registrer-test-gln --company <path> --confirm yes` | — |
| 3 | Send en udstedt e-faktura | `invoice transmit-digisense` | `efaktura_send` |
| 4 | Modtag indkomne e-fakturaer (poll) | `efaktura modtag` | `efaktura_modtag` |
| 4b | Poll alle aktive workspace-virksomheder | `efaktura modtag-workspace` | `efaktura_modtag_workspace` |

Datamodel hos Digisense: **license (din nøgle) → company (companyKey pr. CVR) →
participant (inbound + outbound)**. Én license-key dækker **flere virksomheder**;
hver virksomhed får sin egen `companyKey` ved registrering (trin 2), og
Rentemester husker koblingen `companyKey ↔ virksomhed` for dig.

---

## Trin 0 — Få adgang hos Digisense

Du skal bruge en **API license-key** fra Digisense. Den er et **secret** og
dækker hele din licens (alle dine virksomheder/CVR-numre).

**Sådan får du den:**

> ⚠️ **TODO — bekræftes med Digisense.** Den officielle, delbare proces for at
> anmode om en license-key (kontaktkanal, evt. pris, vilkår) er endnu ikke
> dokumenteret her. Udfyld dette afsnit med Digisense' egen onboarding-tekst, så
> en ny bruger (fx en kollega eller et søsterselskab) selv kan komme i gang.

Det vi ved i dag:

- API'et og dets dokumentation ligger på **<https://api.digisense.dk>**
  (Scalar-UI; OpenAPI-spec på `…/ap/api/rest/openapi-spec.json`).
- Leverandør: **Digisense A/S** (CVR 32082378, Risskov).
- Nøglen udleveres typisk som et delt secret. **Opbevar den sikkert** og indtast
  den aldrig i en faktura, et bilag eller andet, der havner i bogføringen.
- Vil du have en nøgle, der er **låst til én virksomhed**, har API'et et
  `issue-api-key-for-company`-endpoint — bed Digisense om det, eller udsted den
  selv senere mod licens-nøglen.

Når du har nøglen, fortsæt til trin 1.

---

## Trin 1 — Konfigurér nøglen i Rentemester

Gemmer license-key'en i secret-laget. Den lander i
`<virksomhedsmappe>/config/digisense.json` (rettigheder `0600`, **gitignored**),
og rammer **aldrig** ledger'en.

```bash
rentemester efaktura konfigurer \
  --company <sti-eller-slug> \
  --api-license-key <din-license-key> \
  --actor user:<dig> --confirm yes \
  --environment test
```

- `--environment test` (standard) peger på sandbox `test-api.digisense.dk`;
  `production` peger på `api.digisense.dk`. **Start med `test`.**
- Dette er en **forudsætning** for trin 2–4: uden en gemt nøgle fejler de med
  *"Digisense er ikke konfigureret"*.
- Nøglen valideres reelt først ved det første rigtige kald (trin 2). En forkert
  nøgle giver en tydelig fejl-envelope dér.

---

## Trin 2 — Registrér virksomheden i NemHandel

Registrerer CVR'et hos Digisense: opretter `company` (får `companyKey`) og
registrerer virksomheden som **både** `outbound` (kan sende) **og** `inbound`
(kan modtage). `webhookUrl` sættes altid til `null` — Rentemester **poller** selv
(ingen always-on server nødvendig).

```bash
rentemester efaktura registrer \
  --company <sti-eller-slug> \
  --cvr DK12345678 \
  --company-name "Min Virksomhed ApS" \
  --confirm yes
```

- `--network nemhandel` er standard; brug `--network peppol` for PEPPOL.
- **Idempotent:** kører du den igen med samme CVR, duplikeres intet.
- Skrivende handling: kræver `--confirm yes` og en actor (logges i `audit_log`).
- Resultatet indeholder bl.a. `companyKey` og hvilke retninger der blev
  registreret. Rentemester husker koblingen, så du sjældent skal angive
  `companyKey` manuelt senere.

---

## Trin 3 — Send en e-faktura

### Godkendt ekstern faktura-PDF

For emaillevering vælges `--transport email` eksplicit ved både forhåndskontrol
og udstedelse. Det lokale review kræver hverken EAN, DigiSense-konfiguration
eller netværkskald. `--transport digisense` er den bagudkompatible standard;
EAN-, XML-, provider- og bilagskontrollerne nedenfor gælder fortsat for den.

Eksempel med en syntetisk fuld dansk faktura i `faktura.json`, flere linjer,
`totals.vatRate: 0.25` og summer, der stemmer med linjerne:

```bash
rentemester invoice preflight-approved-pdf --company <sti-eller-slug> \
  --input faktura.json --approved-pdf faktura.pdf --transport email \
  --actor user:<dig> --confirm yes
# Sammenhold PDF visuelt med hele grundlaget før næste kommando.
rentemester invoice issue --company <sti-eller-slug> --input faktura.json \
  --approved-pdf faktura.pdf --preflight-id <id-fra-kontrollen> \
  --transport email --pdf-reviewed yes --actor user:<dig> --confirm yes
rentemester invoice post --company <sti-eller-slug> \
  --invoice-number <udstedt-nummer> --actor user:<dig>
rentemester invoice render --company <sti-eller-slug> \
  --invoice-number <udstedt-nummer> --actor user:<dig>
```

Email-review bruger `attachment-policy none` som standard og afviser `embedded`;
den policy beskriver indlejring i DigiSense-XML, ikke en mailvedhæftning.
Reviewet binder nummer, fakturagrundlag, betalingsoplysninger og PDF-hash i
append-only evidens og gælder i én time. Udstedelse reserverer først nummeret
under transaktionslås. Ændret PDF/grundlag, udløbet review eller et nummer brugt
af en anden udstedelse kræver ny kontrol og visuel gennemgang. Det valgte
transportspor kan ikke skiftes mellem review og udstedelse.

`invoice render` returnerer stien og hash til de allerede udstedte kanoniske
PDF-bytes og verificerer deres integritet. En autoriseret ekstern
SAML-mailtransport kan vedhæfte den fil og eventuelt en separat kundetimelog.
Rentemester udfører ingen SMTP-konfiguration eller afsendelse i dette forløb;
en ekstern afsendelse registreres heller ikke automatisk som leveret i ledgeren.
En timelog indgår ikke i fakturaens PDF-review. Manglende eller manipuleret
kanonisk PDF genskabes aldrig. Et email-review godkender ikke senere
DigiSense/OIOUBL-eksport eller afsendelse, heller ikke hvis køber har EAN.

MCP bruger `transport: "email"` i både `invoice_preflight_approved_pdf` og
`invoice_issue` (gateway-operationerne `sales_invoice_approved_pdf_preflight`
og `sales_invoice_issue`). PDF'en skal ligge direkte i `invoices/drafts`.
Kontrollen kræver `confirm: true`; udstedelsen kræver derudover samme
`approvedPdfPath`, `preflightId` og `pdfReviewed: true`. Email-svaret indeholder
`transport`, `attachmentPolicy: "none"`, `payloadSha256`, `pdfSha256`,
`invoiceNumber`, `preflightId`, `warnings` og `requiresVisualReview: true`;
der er ingen XML-hash eller OIOUBL-version. Ensartet standardmoms, herunder
flere eksplicit `taxable`-linjer med samme sats, understøttes. Blandede
linjeklassifikationer er fortsat ikke understøttet af PDF-reviewet.

For DigiSense-transporten gælder følgende forløb:

En ekstern PDF kan bruges som fakturaens uforanderlige PDF. Den kan enten
bevares alene som fakturabevis eller indlejres i OIOUBL-fakturaen. Indlejring
kræver modtagerens aftale; uden bilag kræves ingen sådan aftale. Først vises det
næste mulige nummer uden at reservere det:

```bash
rentemester invoice preview-number --company <sti-eller-slug> --issue-date 2026-05-16
```

Nummeret kan ændre sig, hvis en anden faktura udstedes imens. Lav PDF'en med
nummeret og de endelige fakturaoplysninger, og kør derefter:

```bash
rentemester invoice preflight-approved-pdf --company <sti-eller-slug> \
  --input faktura.json --approved-pdf faktura.pdf \
  --attachment-policy none --actor user:<dig> --confirm yes
```

`none` sender kun den strukturerede faktura og bevarer den godkendte PDF som
fakturabevis. For at sende PDF'en som bilag vælges `--attachment-policy embedded`
og `--attachment-agreed yes`, efter at aftalen er bekræftet. Udelades valget,
bevares den tidligere standard `embedded`, som kræver aftalen. Forhåndskontrollen
binder både PDF'en og den valgte transport-XML til udstedelsen.

Kontrollen læser PDF'ens tekstlag, sammenholder centrale oplysninger, validerer
den præcise XML hos DigiSense og kontrollerer, at EAN-modtageren er registreret
til samme dokumenttype. Den prøver OIOUBL 2.1 først; ved et 404-opslag kan den
prøve OIOUBL 2.02 med ny XML-validering og et særskilt opslag. Andre fejl
omgås ikke. Ældre godkendte XML-beviser genskabes i deres oprindelige version.
OIOUBL 2.1 bruger UBL 2.1 og `CustomizationID` `OIOUBL-2.1`, jf.
[Økonomistyrelsens beskrivelse](https://oes.dk/media/xq2b3iwe/nyt-i-navision-stat-112003.pdf).
Kontrollen reserverer intet nummer. Svaret indeholder et
`preflightId`, PDF- og XML-hashes samt fakturagrundlaget. **Gennemgå PDF'en
visuelt mod hele grundlaget**: tekstforekomst alene kan ikke bevise, at et
beløb eller en reference står i den rigtige sammenhæng. Et vellykket opslag
er heller ikke en leveringskvittering eller en garanti for, hvordan modtageren
viser bilaget. Helt momsfri fakturaer med eksplicit `exempt` på alle linjer
understøttes; blandede linjeklassifikationer og PDF'er uden læsbart tekstlag
understøttes ikke i dette forløb.

Hvis en lang linjebeskrivelse næsten matcher, men enkelte ord ikke findes i
PDF'ens tekstlag, afvises kontrollen med de manglende ord. Sammenhold hele
beskrivelsen med PDF'en, også oplysninger placeret i andre felter. Kun efter
denne gennemgang kan kontrollen gentages med `--description-reviewed yes`
(MCP: `descriptionDifferencesReviewed: true`). Den separate bekræftelse af
modtagerens accept er obligatorisk ved indlejret bilag. Det afsluttende
`--pdf-reviewed yes` kræver stadig en visuel kontrol af hele fakturaen.

I DigiSense TEST kan licensens egen test-GLN bekræftes via licensens registrerede
testdeltager, hvis det offentlige opslag returnerer 404. Dette gælder kun for
test-GLN'en i testmiljøet og kræver en indgående NemHandel-registrering med
den passende fakturaprofil. Produktion bruger fortsat det offentlige opslag.

Efter gennemgangen udstedes med samme JSON, PDF og `preflightId`:

```bash
rentemester invoice issue --company <sti-eller-slug> --input faktura.json \
  --approved-pdf faktura.pdf --preflight-id <id> --pdf-reviewed yes \
  --actor user:<dig> --confirm yes
```

Forhåndskontrollen gælder i én time. Ændres nummer, selskabsidentitet,
DigiSense-miljø eller -selskabsnøgle, betalingsoplysninger, fakturagrundlag eller PDF, afvises udstedelsen og
kontrollen skal gentages. Ved udstedelse gemmes de gennemgåede PDF-bytes som
fakturaens kanoniske PDF. Ved eksport og afsendelse verificeres filens hash og
XML'ens identitet igen, og afsendelse kræver samme DigiSense-miljø og
selskabsnøgle; manglende eller ændret evidens stopper afsendelsen.

MCP-operationerne `sales_invoice_number_preview`,
`sales_invoice_approved_pdf_preflight` og `sales_invoice_issue` understøtter
samme forløb. MCP kræver, at PDF'en ligger under virksomhedens
`invoices/drafts`-mappe; brug `attachmentAgreed: true`, derefter
`approvedPdfPath`, `preflightId`, `pdfReviewed: true` og `confirm: true`.
Ingen af disse trin bogfører eller sender fakturaen. Afsendelse sker efter de
normale regler nedenfor.

Sender en allerede **udstedt** offentlig e-faktura gennem Digisense. Flowet er:
`validate-document` (schematron) → `deliver-document` → poll til *delivered*. En
succes bogføres som en **acknowledged PEPPOL-submission**.

```bash
# Udsted først fakturaen som normalt (skal være en offentlig modtager / EAN):
rentemester invoice issue --company <…> --input faktura.json

# Send den via Digisense:
rentemester invoice transmit-digisense \
  --company <sti-eller-slug> \
  --invoice-number 2026-0001 --actor user:<dig> --confirm yes
```

- Brug enten `--invoice-number <no>` eller `--document-id <n>`.
- **Intet `--access-point`:** for Digisense *er* access point'et Digisense selv;
  identiteten udledes deterministisk af `companyKey`.
- **Dobbelt-afsendelse er forhindret:** gentaget transmit af samme faktura er
  idempotent. Hvis en levering bliver sat i kø men ikke når *delivered* indenfor
  poll-budgettet, gemmes en **pending** submission med Digisense' `documentId` —
  et nyt forsøg afvises og beder dig poll'e leverings-status i stedet for at
  levere igen.

---

## Trin 4 — Modtag e-fakturaer

Poller Digisense for nye indkomne fakturaer (`list-received-documents`), følger
pagination, henter hvert nyt dokument og ingester det i bogføringen. **Ingen
webhook / ingen always-on server** — kør kommandoen ved opstart eller på et
interval.

```bash
rentemester efaktura modtag \
  --company <sti-eller-slug> \
  --confirm yes
```

- **Dedup på Digisense' stabile `internalId`:** kører du den igen, ingesteres
  intet dobbelt.
- Et dokument der ikke kan ingestes (validerings-/dublet-fejl) sættes i
  **karantæne**, så det ikke hentes og fejler i en uendelig løkke. Partiel
  succes: én dårlig faktura vælter ikke de øvrige.
- Nyttige flag: `--limit <n>` (side-størrelse, ≤100), `--max-timestamp
  <ISO8601>` (fx `2026-06-01T00:00:00Z`), `--metadata <file.json>` (booking-felter
  der flettes oven på de UBL-afledte), `--force` (tillad logisk dublet),
  `--digisense-company-key <key>` (hvis du har flere registrerede virksomheder).
- Skrivende handling: kræver `--confirm yes` og en actor.

---

## Test vs. produktion

| | Test (sandbox) | Produktion |
|---|---|---|
| `--environment` | `test` | `production` |
| Base-URL | `test-api.digisense.dk` | `api.digisense.dk` |

Kør **hele** forløbet (konfigurer → registrer → send → modtag) i `test` først.
Skift til produktion ved at køre `efaktura konfigurer … --environment production`
igen med din produktions-nøgle.

> ⚠️ **TODO — produktions-go-live.** Bekræft med Digisense, om test- og
> produktions-license-key er den samme eller to forskellige nøgler, og hvad der
> kræves for at gå live (fx rigtig NemHandel-registrering af CVR'et i
> produktion). Indtil dette er afklaret: hold dig til `test`.

---

## For agenter (MCP)

Hele overfladen findes også som MCP-tools, så en agent kan drive forløbet:
`efaktura_konfigurer`, `efaktura_registrer`, `efaktura_send`, `efaktura_status`, `efaktura_modtag`.

Hvis en afsendelse ender som `prepared` med et Digisense documentId, brug
`efaktura leveringsstatus --document-id <lokalt-id> --confirm yes` (eller den kompatible alias
`efaktura status`, eller
`efaktura_status`). Den kalder kun `document-status`, gemmer append-only
statusevidens og kalder aldrig `document-delivery` igen. Når det kendte
providerdokument er `delivered`, bliver det normalt effektivt `acknowledged`.

Et ældre, uafklaret afsendelsesforsøg kan dog være en ekstra levering. Så
returnerer et vellykket statusopslag `ok:true`, `status:"uncertain"`,
`reconciliationRequired:true`, `reconciliationMessage`, `transmissionId` og
`providerStatus`. `providerStatus` beskriver kun det kendte dokument, ikke om
et tidligere forsøg også blev leveret. Afstem historikken med provideren; send
ikke igen. CLI'en udskriver resultatet og afslutter med kode 1 ved `uncertain`.
Et statusopslag kan også bruge allerede gemt leveringsbevis uden et nyt kald.
Hvis opslaget fejler, er `ok:false`, og fejlene beskriver både opslagsfejlen og
det uafklarede forsøg. Sikkert statusopslag kræver verificerbar binding til
samme DigiSense-miljø og konto.

KSeF-værdierne følger Digisense-kontrakten: `PROD`, `TEST` og `DEMO`.
De følger samme forudsætninger og confirm/actor-gates som CLI'en. Se de
autoritative input/output-shapes i [mcp-tool-surface.md](mcp-tool-surface.md).

En typisk agent-sætning: *"Registrér virksomheden CVR DK12345678 i NemHandel"* →
agenten kalder `efaktura_registrer`. *"Hent nye fakturaer"* → `efaktura_modtag`.

## Legal-company boundary

Every ledger is one legal company. DigiSense registration identity is derived from the local company profile (CVR and legal name); conflicting caller values and company keys belonging to another CVR fail before a network request. `efaktura_onboarding_status` is local-only and never exposes the API key or DigiSense `signatureSecret`. `efaktura_onboard` validates auth and idempotently ensures both inbound and outbound registration.

---

## Forudsætninger & sikkerhed (kort)

- **Rækkefølge:** konfigurer (1) før registrer (2); registrer før send/modtag (3–4).
- **License-key er et secret:** den bor kun i `config/digisense.json` og bliver
  aldrig returneret af et tool eller skrevet til ledgeren/audit-loggen.
- **Alt skrivende kræver `--confirm yes` + actor** og logges i `audit_log`.
- **Fejl-envelope:** mangler nøglen, får du *"Digisense er ikke konfigureret"* med
  en henvisning til at køre `efaktura konfigurer` først.

---

## Onboarding af andre brugere

En anden virksomhed der vil bruge Rentemester + Digisense skal altid have sin
egen Rentemester-virksomhedsmappe og sin egen DigiSense-`companyKey`:

1. Opret virksomheden med korrekt juridisk navn og CVR.
2. Kør `efaktura konfigurer` i netop dens mappe. Den samme operatør-license-key
   kan genbruges, hvis DigiSense-aftalen tillader flere CVR-numre; en separat
   kunde/licens skal bruge sin egen nøgle.
3. Kør `efaktura onboard`; Rentemester afleder identiteten fra ledgerprofilen
   og gemmer kun den returnerede `companyKey` i denne virksomheds ledger.
4. Kontrollér `efaktura onboarding-status` før send/modtag.

En `companyKey` må aldrig kopieres mellem virksomhedsmapper. Workspace-polling
bruger hver virksomheds lokale binding og laver actor-/backup-preflight på alle
aktive virksomheder før første netværkskald.

> ⚠️ **TODO — partner-/PR-omtale.** Digisense ønsker at Rentemester nævner dem som
> compliance-partner (og vil selv bruge Rentemester i deres PR). Når den fælles
> ordlyd er aftalt, tilføj den her og evt. i `README`.

---

## Hvad der mangler (samlet TODO-liste)

- [ ] **Trin 0:** Digisense' officielle, delbare proces for at få en license-key.
- [ ] **Go-live:** test- vs. produktions-nøgle, og krav til produktions-registrering.
- [ ] **Partner-/PR-tekst** til omtale af Digisense som compliance-partner.
- [x] **Rigtig sandbox-e2e:** validering, acknowledged outbound, status-idempotens
      og deduplikeret inbound er verificeret mod `test-api.digisense.dk`.

### Betalingsoplysninger og referencer i OIOUBL

E-fakturaeksporten anvender kun betalingsoplysningerne i den udstedte fakturas
uforanderlige payload. Ved godkendt PDF indgår dette snapshot også i den
reviewede payload-hash. Ret virksomhedens konto før et nyt preflight, hvis den
er forkert; kontoen på en allerede udstedt faktura bliver ikke ændret.
Godkendt PDF skal indeholde de samme betalingsoplysninger, og visuel kontrol
kræves fortsat. Dette gælder også når XML sendes med `attachment-policy none`.

Understøttet i OIOUBL 2.02 og 2.1:

- Dansk konto i DKK: `PaymentMeansCode` 42, `PaymentChannelCode` `DK:BANK`,
  `PayeeFinancialAccount/ID` med ti cifre og
  `FinancialInstitutionBranch/ID` med fire cifre. Et kortere kontonummer
  venstreudfyldes med nuller. En tilstedeværende dansk IBAN skal være gyldig
  og indeholde samme ti kontocifre. Bankkoden skal svare til reg.nr. med
  én dokumenteret undtagelse. Danske Bank bruger også koden `3000` for
  reg.nr. `3409`. Denne kombination kræver BIC `DABADKKK` eller den tilsvarende
  `DABADKKKXXX`. XML bevarer i begge tilfælde det lokale reg.nr. Se
  [bankens BIC](https://danskebank.dk/privat/find-hjaelp/betalinger-og-overfoersler/mit-iban-nummer),
  [eksempel på bankkoden, side 4](https://www.civilstyrelsen.dk/Media/638938701055765838/23-700-07103%20-%20R%20-%20F.pdf#page=4)
  og [SWIFT om BIC8 og XXX, side 8](https://www.swift.com/sites/default/files/documents/swift_solutions_faq_sepaplus.pdf#page=8).
- Dansk IBAN med BIC: kode 31, kanal `IBAN`, IBAN som konto-ID og BIC som
  `FinancialInstitutionBranch/FinancialInstitution/ID`; filial-ID udelades.
  IBAN-kontrolsum, format og BIC-format kontrolleres. Udenlandsk IBAN,
  FIK, giro, NemKonto, direkte debitering og andre betalingsformer eksporteres
  ikke. FIK-data og referencer fremstilles aldrig automatisk.

`buyerReference` er kundens **personreference**, som kunden har oplyst, og
anvendes til den obligatoriske `AccountingCustomerParty/Party/Contact/ID`.
OIOUBL 2.1 indeholder desuden `BuyerReference`. `orderReference` angives i
`OrderReference/ID` og erstatter aldrig personreferencen. 2.02 bruger UBL 2.0,
hvor forfald angives i `PaymentMeans/PaymentDueDate` og ikke i headerens
`DueDate`. Tomme, ugyldige, modstridende eller åbenlyse placeholder-værdier i
relevante identitetsfelter afvises før afsendelse. Vareteksten gennemsøges ikke
for ordet test. En eksisterende submission med en anden XML-hash blokerer en
ny afsendelse, indtil dens transporthistorik er afklaret.

Brug samme fakturagrundlag i CLI'ens `--input` og MCP's `payload` til
forhåndskontrol og udstedelse. Angiv indkøbsordren én gang i
`buyer.orderReference` (fx `"4567890123"`). Angiv købers ordreposition som
tekst i `lines[].orderLineId` på hver relevant linje (fx `"10"` på første linje).
Bevar eventuelle foranstillede nuller. XML indeholder positionen i
`InvoiceLine/OrderLineReference/LineID` og samme ordrenummer som på hovedet i
`InvoiceLine/OrderLineReference/OrderReference/ID`. Fakturalinjens eget `ID`
er fortsat dens løbenummer.

Udelad `orderLineId` ved ukendt position. Så udelades hele
`OrderLineReference` på den linje, og en eventuel hovedordre bevares.
En tom position eller en position uden hovedordre afvises. Se
[OIOUBL om ordrelinjer](https://oioubl21.oioubl.dk/classes/da/Invoice.InvoiceLine.OrderLineReference.html)
og reglerne F-INV142 og F-INV153 i Schematron. Kontrollér både ordren og
positionerne mod købers bestilling før godkendelse. Ændringer efter
forhåndskontrollen kræver en ny kontrol.

Kilder: [NemHandels gældende dokumentationsoversigt](https://nemhandel.dk/vejledning-oioubl-dokumentationsoversigt),
[OIOUBL 2.1-introduktionen](https://oioubl21.oioubl.dk/),
[OIOUBL-betalingsvejledning, v1.3, afsnit 3.1 og 3.2](https://oioubl21.oioubl.dk/documents/en/en/Guidelines/OIOUBL_GUIDE_PAYMENT.pdf),
[OIOUBL-kontaktvejledning, afsnit 3.1](https://oioubl21.oioubl.dk/documents/en/en/Guidelines/OIOUBL_GUIDE_CONTACT.pdf),
[Nordeas danske betalingsformat, kontonummer](https://www.nordea.com/en/doc/cn-betalinger-utf-format-dk-0519.pdf)
og [Erhvervsstyrelsens CIUS-vejledning, afsnit 5.7](https://erhvervsstyrelsen.dk/vejledning-cius-core-invoice-usage-specification).
CIUS beskriver sammenhængen til Peppol og er ikke i sig selv OIOUBL 2.02- eller
2.1-validering. NemHandels demo-dokumentation vedrører en separat OIOUBL 3
release candidate og bruges ikke som norm for disse profiler.

I udvikling blev otte syntetiske dokumenter (begge versioner, momsfritaget og
25 %, dansk bank og dansk IBAN) kontrolleret uden netværksafsendelse mod
OASIS UBL 2.0-XSD henholdsvis NemHandels UBL 2.1-XSD og NemHandels
OIOUBL Invoice Schematron 1.17.2; alle otte bestod XSD og havde nul
Schematron-fejl. Schematronpakken er
`OIOUBL_Schematron_2026-05-01_v1.17.2.ec0bcd89.zip`, SHA-256
`d8b84ac521abacebde7d15f799f2fcb6dfce01f98ca706fe3c09b7c13c5d4bff`, fra
[NemHandels versionsarkiv](https://git.erst.dk/openebusiness/common/-/tree/master/released/oioubl),
og 2.0-XSD er fra [OASIS UBL 2.0](https://docs.oasis-open.org/ubl/os-UBL-2.0/xsd/).
Dette er konkret validering af de syntetiske eksempler, ikke bevis for alle
mulige fakturaer eller en modtagers godkendelse. Produktets DigiSense-kontrol af
den faktiske hashbundne XML er fortsat påkrævet.

### Tidligere leverede e-fakturaer

En leveringsstatus beviser ikke, at modtageren kan betale eller har godkendt
fakturaen. Undersøg hvert virksomhedsledger separat og read-only. Eksempel:

```sh
sqlite3 -readonly /sti/til/data/ledger.sqlite '
SELECT s.id, s.invoice_document_id, s.invoice_no, s.oioubl_sha256,
       s.status, s.created_at, e.event_type, e.status, e.observed_at
FROM peppol_submissions AS s
LEFT JOIN peppol_submission_events AS e ON e.submission_id = s.id
ORDER BY s.id, e.id;'
```

Udvælg efter de relevante historiske releaseidentiteter og kontrollér faktisk
leveret XML mod submissionens SHA-256, hvis originalen er bevaret. Et nyere
reeksporteret dokument er ikke bevis for de bytes, der blev sendt tidligere.
Bevar den oprindelige payload, PDF, eventhistorik og transporthash uændret.
Kontakt og afhjælpning besluttes særskilt på baggrund af det konkrete forhold;
en betalingsbekræftelse eller kopi af PDF kan være relevant. Kreditnota,
genafsendelse og nyt fakturanummer skal ikke oprettes automatisk eller antages
at være nødvendige. Produktionsoplysninger og modtagerkontakt håndteres kun i
virksomhedens private drift.

Valideringen kan gentages lokalt med en udpakket officiel Schematronpakke,
OASIS' udpakkede `xsd`-mappe og Python-miljø med `lxml` og `saxonche`:

```sh
bun run scripts/verify-oioubl-synthetic.ts /tmp/oioubl-matrix
python scripts/verify-oioubl-schemas.py /tmp/oioubl-matrix /sti/til/udpakket-schematron /sti/til/ubl-2.0-xsd
```

Scriptet læser kun genererede syntetiske XML-filer og stopper ved første
XSD-fejl, feltfejl eller Schematron-fejl. Det kontrollerer bl.a. køber,
betaling, beløb og de to ordrepositioner via XML-navnerummene. Ingen
virksomhedsdata eller providerkald anvendes.
