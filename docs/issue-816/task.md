# Tasks — Issue #816

- [x] Confirm current `dev` 2.0.5 baseline manifests/marketplace/bundle
      manifest satisfy EXP-D5-2-1 discovery assertions.
- [x] Confirm the 2.0.5 telemetry-sibling root cause is fixed in baseline.
- [x] Add regression assertions to `test/structure-manifests.test.ts` and
      `test/agent-install-codex.test.ts`.
- [x] Rebase onto `origin/dev` and retarget PR base to `dev` (QA Required).
- [x] Assert `.mcp.json` server script by membership in `args` and resolve
      marketplace `source.path` with `path.resolve` (QA Optional/Nit).
- [x] Run targeted tests, typecheck, lint:js, validate, pack:verify.
- [x] Run a local-equivalent reproduction of the five EXP-D5-2-1 discovery
      assertions at head (5/5 PASS, log recorded in spec.md / PR comment).
- [ ] Run external `eval/harness/fixtures/exp-d5-2-1-codex-discovery.mjs`
      fixture (unverified: `huaweicloud-mate/huaweicloud-devkit-test` returns
      HTTP 404 from this node; needs test-repo access or maintainer waiver).
- [ ] Persist `evidence/EXP-D5-2-1/command.log` in the external test repo
      (unverified, same 404/write-access reason; local-equivalent log kept in
      the task tmpdir and quoted in the PR comment).
