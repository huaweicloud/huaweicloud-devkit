# Deploy Check Contract (`huaweicloud_sandbox_deploy_check`)

Return-value contract for the deployment completeness check. The SKILL.md keeps
only the call shape; this file holds the field semantics downstream automation
(#887 sre finalize, #889 release orchestration) and human review rely on.

## Checks

| Raw check key           | Meaning                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------- |
| `nginx_serving`         | nginx answers with a non-`000` HTTP code on the app port (404/502 included — that is a content issue) |
| `output_dir`            | build output directory exists and is non-empty                                                        |
| `devbridge_tunnel`      | a DevBridge tunnel is active (version-aware: 0.1.x JSON / 0.2.x table)                                |
| `tunnel_url_accessible` | the tunnel URL for **this port** is reachable and serves real content                                 |
| `qr_code`               | (cross-platform only) QR image exists in the output dir                                               |

`tunnel_url_accessible` probes every listed tunnel (bounded to 5, list order is arbitrary) and selects the
first one that actually serves the requested port. These gateway responses all count as FAIL:

- gateway migration placeholder page (「服务已迁移」) served with HTTP 200;
- `tunnel not found` (404) — no live host session on the gateway, even if the tunnel still appears in `devbridge list`;
- `port not configured` (404) — the URL port is not registered on the tunnel;
- `bad gateway` (502) — tunnel alive but the local service is not serving.

The gateway bodies are matched exactly (`grep -x`) and gated on the status code, so app-generated 404/502 pages
are not misread as gateway errors.

## Structured conclusion (additive fields)

```json
{
  "status": "pass",
  "checks": {
    "nginx": { "ok": true, "detail": "..." },
    "devbridge": { "ok": true, "detail": "..." },
    "url": { "ok": true, "detail": "..." },
    "fingerprint": { "ok": true, "detail": "skipped (SSR proxy)" }
  },
  "publicUrl": "https://<id>-<port>.devbridge-s2.hwtunnel.com",
  "summary": "Deployment complete: nginx serving, DevBridge tunnel active, tunnel URL accessible, fingerprint skipped."
}
```

Raw keys (`nginx_serving`, …) stay in the same `checks` object; the summary keys
are added alongside them, so legacy consumers keep working.

## Mapping rules

| Summary key   | Raw key                 | `ok`                                                                                                                |
| ------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `nginx`       | `nginx_serving`         | `PASS`                                                                                                              |
| `devbridge`   | `devbridge_tunnel`      | `PASS`                                                                                                              |
| `url`         | `tunnel_url_accessible` | `PASS`                                                                                                              |
| `fingerprint` | `content_verified`      | `PASS`; `SKIP` counts as ok; SSR proxy skip (or no line when `framework_type: "ssr"`) → ok, `"skipped (SSR proxy)"` |

`detail` carries the raw check detail; a check line that never appeared yields
`{ok: false, detail: "check not reported"}`.

## `status` is stricter than `complete`

`status` is `"pass"` only when **all** of these hold:

1. `VERDICT:COMPLETE` was parsed,
2. no check line reported `FAIL` (including `output_dir` / `qr_code`, which have no summary key),
3. every summary check is `ok`, and
4. no `parseWarning` (unparseable/truncated output) was raised.

Otherwise `status` is `"fail"`, **even if `complete` is `true`**. Downstream
orchestration must gate on `status`, not on `complete` or on a green nginx
check alone.

## `publicUrl`

`publicUrl` is the tunnel URL **only when `checks.url.ok` is `true`**; otherwise
it is `null`. A `TUNNEL_URL:` line in the raw output is not proof by itself —
never hand a URL to the developer when `publicUrl` is `null`, and never
fabricate one.

## `summary`

One-line human-readable conclusion generated from the structured checks:

- pass → `Deployment complete: <passing checks>.` (`fingerprint skipped` instead of
  `fingerprint verified` when the fingerprint check was skipped)
- fail → `Deployment check failed: <failing raw checks> (nextStep: <nextStep>).` —
  includes `output_dir` / `qr_code` failures, and falls back to
  `unparsed check output` when nothing could be parsed.
