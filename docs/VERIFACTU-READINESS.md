# RetailFlow POS — Spanish AEAT / VERI*FACTU Readiness Architecture (Phase 01 Boundary)

> **Status in Phase 01: DELIBERATELY INACTIVE**
>
> `shop_tax_configurations.verifactu_enabled` is locked to `false` in Phase 01. No AEAT endpoints, hash chains, digital signatures, QR payloads, or Modelo 303 / 390 / 130 submissions are executed in Phase 01.
>
> This document defines the architectural boundaries already prepared in Phase 01 so that a future Phase 02+ implementation (either native certified software or an external certified billing connector) can integrate cleanly once the business owner and Spanish *gestoría* confirm the VAT regime and fiscal software strategy.

---

## 1. Confirmed Business Scope (Mainland Spain Autónomo)

- **Territory:** Mainland Spain (IVA territory; excludes Canary Islands IGIC, Ceuta/Melilla IPSI).
- **Legal structure:** *Autónomo* (sole trader).
- **Customer base:** Primarily individual consumers (B2C) with support for full invoices (*facturas completas*) and rectificative invoices (*facturas rectificativas*) on request.
- **Sourcing:** Strictly domestic Spanish suppliers. No import, customs, duty, freight, or foreign currency workflows are in scope.
- **VAT Regime:** Configurable (`not_confirmed`, `general`, `recargo_equivalencia`, `mixed_or_special`), defaulting to `not_confirmed` with live checkout VAT, full invoice issuance, and Veri*Factu disabled.

---

## 2. Structural Foundations Already Built in Phase 01

Phase 01 intentionally prepares immutable financial/invoicing primitives without activating live fiscal submission:

1. **Sequential Non-Editable Invoice Numbering (`invoice_sequences` & `invoices`)**
   - Dedicated series counters per `(shop_id, series_code, fiscal_year)` with atomic row locking (`FOR UPDATE` in PostgreSQL; serialized async lock in the in-memory test adapter).
   - Separate series for full invoices (`F-YYYY-000001`) and rectificative invoices (`R-YYYY-000001`).
   - Issued invoices are immutable (`is_immutable = true`); corrections require issuing a linked `rectificative` invoice referencing `rectifies_invoice_id`.
2. **Immutable Historical Tax Snapshots**
   - Every sale completed while live VAT is enabled stores an immutable `es-vat-v1` JSON snapshot on `sales.financial_breakdown_snapshot` and line-level tax details on `sale_items.tax_allocation_snapshot`.
   - Refunds reverse exact VAT proportionally from the original sale snapshot and persist the reversal snapshot in `refunds.fiscal_metadata`.
   - Offline cash sales capture their `taxConfigVersion` and `taxSnapshot` at checkout time and preserve them verbatim during sync even if server tax rates change later.
3. **Reserved Veri*Factu Compatibility Fields on `invoices`**
   - `verifactu_status` (fixed to `'disabled'` in Phase 01; future states: `'pending_chain'`, `'queued'`, `'submitted'`, `'accepted'`, `'rejected'`, `'contingency'`).
   - `verifactu_chain_hash` (reserved `NULL` in Phase 01).
   - `verifactu_previous_hash` (reserved `NULL` in Phase 01).
   - `verifactu_qr_payload` (reserved `NULL` in Phase 01).
   - `verifactu_submission_id` (reserved `NULL` in Phase 01).
4. **Immutable Audit Trail (`tax_configuration_history` & `activity_logs`)**
   - Every regime confirmation, category VAT update, product override change, and invoice issuance is logged with actor, role, timestamp, and reason.
   - Customer tax identifiers (NIF/CIF) are stored only on the invoice record and masked/omitted from general activity logs.

---

## 3. Future Phase 02+ Integration Boundaries (Not Built Yet)

When the owner decides between **(A) external certified fiscal connector** or **(B) native SIF / VERI*FACTU compliance**, the following interfaces are cleanly isolated behind the `invoices` table:

| Future Capability | Architectural Boundary | Phase 01 State |
|---|---|---|
| **SHA-256 Invoice Hash Chaining** | Compute canonical *Registro de Facturación de Alta / Anulación* digest linking `verifactu_previous_hash` → `verifactu_chain_hash` inside the same DB transaction as invoice sequence allocation. | **Disabled** (`NULL`) |
| **Electronic Signature Adapter** | Pluggable signer interface (XAdES / qualified certificate or HSM) for non-VERI*FACTU SIF mode when continuous AEAT submission is not used. | **Disabled** (not implemented) |
| **AEAT QR Code Payload** | Deterministic URL builder (`https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?...`) persisted in `verifactu_qr_payload` and rendered on printed/PDF invoices. | **Disabled** (`NULL`) |
| **AEAT Submission Queue & Contingency** | Outbox table + idempotent retry worker handling AEAT availability windows, rate limits (`TiempoEsperaEnvio`), and incident flags without blocking POS checkout. | **Disabled** (no network calls) |
| **External Fiscal Connector Adapter** | Optional webhook/REST adapter sending issued invoice snapshots to a third-party Spanish certified invoicing platform instead of direct AEAT SOAP/XML. | **Disabled** (decision pending) |
| **Modelo 303 / 390 / 130 Exports** | Advisory-reviewed tax return export templates built on top of `GET /api/reports/tax`. | **Disabled** (`modeloAutomationEnabled: false`) |

---

## 4. Pre-Activation Checklist (Required Before Phase 02)

Before enabling live VAT checkout, full invoice issuance, or any future Veri*Factu module:

1. Spanish *gestoría* confirms the autónomo's exact VAT regime (`general` vs `recargo_equivalencia` vs `mixed_or_special`).
2. Owner enters legal seller name, NIF/CIF, and full fiscal address in **Settings → Spanish VAT**.
3. Owner confirms regime with explicit future-only confirmation checkbox and effective date.
4. Every active category (and any exception product) is reviewed with the *gestoría* and marked `verified`.
5. Owner selects fiscal software strategy (external certified software vs native VERI*FACTU implementation).
