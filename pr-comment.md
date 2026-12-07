## SS-16 phase 5 QA round 2: PASS at `b458173e`

Tested `b458173e7f671161d2e1c43c8fe41ef5529f4f87`, detached, with synthetic data only. The full evidence is in `INDEX.md` on branch `qa-evidence/ss16-ph5-r2` @ `16c4376bd4f83d3c2ecc675a04fa7df2f1709b67`.

**Gates:**

| Gate | Result |
|---|---|
| Lint, tsc, build | clean ×2 |
| Backend (quiet machine) | 1260/1261 ×2; the skip is the owed Kuda fixture |
| Replica-set suite (quiet machine) | 181/181 ×2 |
| Playwright payruns | 12/12 ×2 |
| API phase 5 | 233/233 ×3 |
| Phase 4 regression | 91/91, 31/31, 30/30 |
| Legacy | 2/2 |
| Browser | functional 22/22; reflow and axe 72/72 |

**Fixture A:** the CSV matches byte for byte; bank 765,250 + remittance 354,750 = employer cost 1,120,000; PAYE is 142,250 (Lagos State IRS).

**Round 1 findings:**

- B1 (Kuda) is gated: export and default are refused, the UI shows "Pending verification", and the upload is owed by the user.
- B2: `scrollWidth` is 375 at 375×812 on every view, light and dark, and the sr-only labels stay clipped in their regions.
- M1 to M5 and M7 are fixed. M6 is mostly fixed; the leftovers are pre-existing (N3).

**New flows, all verified in the API and the UI:**

- A re-export needs a confirm naming B01.
- Retracting an exported run needs "bank file not uploaded", and the comment records it.
- "Finish marking paid" repairs payslips with the run's own date and reference.
- A branchCode change after approval blocks export.
- A misspelled bank name blocks export.
- The paid date is checked in Lagos time.

**Minors:**

1. N1: timing-sensitive backend tests (300 ms deadline, a 1,000-row call, a freeze test) fail on a busy machine and pass on a quiet one. Pre-existing.
2. N2: the run header shows "Paid on <scheduled pay date>" on runs that are not paid (`app/admin/runs/[id]/page.tsx:73`).
3. N3: contrast and label-name issues on pre-existing pages (reports analytics, run history, workflow settings).
4. N4 (nit): "1 payments".
