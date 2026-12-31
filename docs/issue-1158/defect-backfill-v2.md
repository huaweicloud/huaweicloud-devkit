# Issue #1158 — v2 defect backfill

Carrier for the QA-confirmed gaps that remained on the v2 line after PR #1159
and the subsequent dev merges into `dev`. Scope is converged against
`dev@436f069b`: hunks already covered there are dropped and the remaining
unique gaps are kept.

| ID            | Defect                                                          | Fix                                                                                                                                                     |
| ------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D4-2          | `env \| grep access_key` / `secret_key` fell through to allow   | the env-dump family accepts the vendor-neutral credential keys in the rule catalog, the TS text classifier, and its Python hook twin (parity preserved) |
| D4-6 (stages) | `--admin-pass` / `--admin_pass` never surfaced at command stage | `hwc-command-adminpass-exposure` stages add `command`; regex adds the hyphenated form while placeholder values stay exempt                              |

Already covered on `dev@436f069b` and intentionally not duplicated here:

- D4-6 / D4-26 flag-space redaction (`--admin_pass value`, `--admin-pass value`,
  `--adminPass value`): `src/safety/redact.ts` is policy-driven with
  `spaceFlagValueRe` and `test/safety-redact.test.ts` pins the flag-space +
  quoted-key forms.
- `hwc-command-secret-in-arg` already warns on plaintext `hcloud` adminPass
  commands with `=`/`:` or space separators; the command-stage
  `hwc-command-adminpass-exposure` rule additionally covers non-`hcloud`
  commands carrying plaintext adminPass.

## Tests

- `test/risk-rule-engine.test.ts`: generic env-dump deny; command-stage adminPass warn + redaction.
- `test/safety-text-command.test.ts`: generic env-dump deny in the text classifier.
- `test/hook-parity.test.ts`: the Python hook and TS classifier agree on the generic keys.
