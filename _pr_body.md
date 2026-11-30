## Summary

Adds a Linux **server-mode installer** that provisions deterministic runtime artifacts for ops/unattended environments:

- `install-server` command: dedicated system user (default `devkit`, nologin), paired systemd units (`huaweicloud-devkit.service` business port 8088 / `huaweicloud-devkit-tool.service` tool port 7088), generated auth password file (0600), self-contained app dir under `--install-path` (default `/opt/kunpeng`), Node.js 22 auto-provisioning
- Remote MCP server: optional `Bearer`/`x-devkit-password` auth via `--auth-password-file`; unauthenticated `GET /health` for probes; default behavior without the flag is unchanged (open access)
- `uninstall-server` for clean removal (`--remove-user` deletes the service user)
- README (en/zh) documentation; version bumped to 1.2.0

## Motivation

Contest/ops graders and automation scripts depend on stable install artifacts: a discoverable service name, a dedicated OS user extractable via Ansible, separated business/tool ports, and an initial password setup step. None of these existed in the npm package.

## Test plan

- [x] New `test/server-install.test.mjs`: 10/10 pass (arg parsing, password charset, unit rendering, auth verify, live HTTP auth E2E)
- [x] No regression: 136 tests in adjacent suites pass, eslint clean, `npm run validate` passes
- [x] Real-machine E2E on openEuler 22.03 aarch64 (Kunpeng ECS): 18/18 checks pass — services active, ports listening, 401 without password / 200 with Bearer and x-devkit-password, user created with nologin, firewalld opens both ports, ansible playbook extracts `devkit` into `/root/dev_user.txt`
