# Delete ECS Instance

Single source of truth for ECS deletion semantics, pre-delete attachment listing, and post-delete verification. Other ECS / IaC docs summarize these rules and point here.

Official references:

- DeleteServers API: https://support.huaweicloud.com/api-ecs/ecs_02_0103.html
- ECS deletion FAQ (system disk / delete modes): https://support.huaweicloud.com/ecs_faq/ecs_faq_0412.html
- Recycle bin rules: https://support.huaweicloud.com/usermanual-ecs/ecs_07_0101.html
- Billing usage duration: https://support.huaweicloud.com/billing_faq/billing_faq_5100018.html

## 1. Deletion semantics

`hcloud ECS DeleteServers` accepts `--servers.1.id=<instance-id>` plus two optional delete flags:
`--delete_publicip` and `--delete_volume`.

Three layers decide the fate of an attached resource:

1. **Omitted flag** → follows the resource's own binding / mount policy (`delete_on_termination`).
2. **Explicit `false`** → for EIP, unbind and keep the EIP; for a data disk, it does **not** override a disk whose `delete_on_termination=true` (that disk is still deleted).
3. **System disk** → released with the instance by default; `delete_volume` does not control the system disk, and recycle-bin rules are separate.

The DeleteServers API documents both flags as optional with a default of `false` (the KooCLI help prints `The default value is false` on `--delete_volume`), but **omitting a flag is not equivalent to passing `false`**:

- Omitted `--delete_publicip` follows the EIP's binding `delete_on_termination`: policy `true` releases the EIP.
- Omitted `--delete_volume` still ORs with each data disk's own `delete_on_termination`: a policy-`true` disk is deleted either way.
- Explicit `--delete_publicip=false` unconditionally unbinds and keeps the EIP even when its policy is `true`, while explicit `--delete_volume=false` cannot retain a policy-`true` data disk.

So never read the API default as "omitted keeps everything": check each resource's policy from §2.

| Resource    | `delete_on_termination` policy | `--delete_publicip` / `--delete_volume` | Outcome                |
| ----------- | ------------------------------ | --------------------------------------- | ---------------------- |
| EIP         | true                           | omitted                                 | deleted                |
| EIP         | true                           | false                                   | retained               |
| EIP         | true                           | true                                    | deleted                |
| EIP         | false                          | omitted                                 | retained               |
| EIP         | false                          | true                                    | deleted                |
| EIP         | unknown                        | omitted                                 | unverified             |
| Data disk   | true                           | omitted                                 | deleted                |
| Data disk   | true                           | false                                   | deleted                |
| Data disk   | true                           | true                                    | deleted                |
| Data disk   | false                          | omitted                                 | retained               |
| Data disk   | false                          | true                                    | deleted                |
| Data disk   | unknown                        | omitted                                 | unverified             |
| System disk | n/a                            | omitted                                 | released-with-instance |
| System disk | n/a                            | false                                   | released-with-instance |
| System disk | n/a                            | true                                    | released-with-instance |

## 2. Before approval: list resources by ID

Never delete by instance ID alone. Before requesting approval, query the instance and every attachment, and present a per-resource-ID table with policy and expected fate:

```bash
# Instance detail (single object, by ID): the source of every attachment ID and policy
hcloud ECS ShowServer --cli-region=<region> --server_id=<instance-id>
hcloud EVS ShowVolume --cli-region=<region> --volume_id=<volume-id>
hcloud EIP ShowPublicip --cli-region=<region> --publicip_id=<eip-id>
```

Where the IDs and policies come from: the instance detail (`ShowServer --server_id=<instance-id>`) carries `os-extended-volumes:volumes_attached[]` — each attached volume's `id` and `delete_on_termination` (the system volume is the boot entry) — and `publicips[]` — each bound EIP's ID and binding `delete_on_termination`. If a field is missing from the detail payload, confirm it with the per-ID `EVS ShowVolume` / `EIP ShowPublicip` call or in the console; do not infer a policy from the name.

The approval list must show:

- Instance ID → deleted.
- System disk IDs → released with the instance (unless the recycle bin retains it).
- Each data disk ID + its `delete_on_termination` policy → deleted / retained / unverified per §1.
- Each EIP ID + its binding policy → deleted / retained / unverified per §1.

If a policy is unknown (field missing, query failed, or a list is truncated) or the expected fate conflicts with the user's intent, **do not guess and do not submit the deletion**: query the resource by ID or in the console first. If a data disk must survive while its policy is `true`, detach/unmount it before deleting the instance. Never rely on `--delete_volume=false` to keep it.

Lists can be paginated or truncated; verify each resource by ID instead of trusting an unfiltered list. `ListServersDetails --server_id=<instance-id>` is a list filter that answers an unknown ID with a null-filled stub instead of a 404 — use `ShowServer` for the by-ID detail.

## 3. Choosing parameters

- Omitting the flags lets each resource's binding / mount policy decide.
- To delete an EIP: explicit `--delete_publicip=true` (or ensure the binding policy is `true`). To keep it: explicit `--delete_publicip=false` (or ensure the binding policy is `false`).
- To keep a data disk whose policy is `true`: detach/unmount it first; `--delete_volume=false` alone will not retain it.
- Do not append both flags as a reflex. State the per-resource decision from §2 and let the user confirm the exact command.

Three complete command forms (each assumes the §2 per-ID listing was confirmed with the user):

```bash
# Form A — omitted flags: each resource follows its own binding / mount policy (see §1 table)
hcloud ECS DeleteServers --cli-region=<region> --servers.1.id=<instance-id>

# Form B — explicit false: unbinds and keeps the EIP even when its policy is true;
# a data disk with delete_on_termination=true is still deleted (detach it first to keep it)
hcloud ECS DeleteServers --cli-region=<region> --servers.1.id=<instance-id> --delete_publicip=false --delete_volume=false

# Form C — explicit true: releases the EIP and deletes attached data disks regardless of their policy;
# only use after the §2 listing confirms those resources are meant to go
hcloud ECS DeleteServers --cli-region=<region> --servers.1.id=<instance-id> --delete_publicip=true --delete_volume=true
```

Mixed forms are valid too (for example `--delete_publicip=true --delete_volume=false`): each flag applies only to its own resource type.

## 4. After deletion: verify each resource by ID

Only an **explicit 404 / not-found response for the recorded resource ID** proves that resource is deleted. A query failure (auth, network, timeout, server error), a missing field, or an unfiltered / paginated list that merely omits the ID is `unverified` — never treat it as deleted.

```bash
hcloud ECS ShowServer --cli-region=<region> --server_id=<instance-id>
hcloud EIP ShowPublicip --cli-region=<region> --publicip_id=<eip-id>
hcloud EVS ShowVolume --cli-region=<region> --volume_id=<volume-id>
```

These three are single-object by-ID queries, so a missing resource answers with an explicit 404 / not-found. Do not substitute the list operation for the instance: `hcloud ECS ListServersDetails --server_id=<instance-id>` is a filter, and an unknown ID comes back as a response object whose fields are null — not a 404 — so an empty or null-filled list result can neither prove deletion nor prove presence.

Verify each recorded ID separately:

- `deleted`: the by-ID query returns an explicit 404 / not-found.
- `present`: the by-ID query returns that ID (still exists or deletion in progress).
- `unverified`: the query failed, or the result cannot be tied to that exact ID (for example an unfiltered `ListPublicips --limit=<n>` / truncated pages, or a `ListServersDetails --server_id` stub whose fields are null). Do not claim deleted; retry the by-ID query or report `unverified`.

Async delete job status (`hcloud ECS ShowJob --job_id=<job-id>`) is a progress hint only — it does not replace the per-ID proof for EIP and EVS disks.

## 5. Residual charges

Residual charges follow billing usage duration (计费使用时间), not just whether the instance is gone. For every resource reported `present` or `unverified` above, check the bill by usage duration; an EIP left behind continues to incur IP retention charges, and an undeleted disk continues disk billing.

## 6. Common wrong assumptions

| Assumption                                                                           | Reality                                                                                                                                                                   |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Omitted flags mean EIP and system disk survive                                       | Wrong. Omitting follows `delete_on_termination`; the system disk is released with the instance by default                                                                 |
| Data disks are always deleted regardless of policy                                   | Wrong. Data disk fate follows its mount policy, and `--delete_volume=false` cannot keep a policy-`true` disk                                                              |
| Always pass both delete flags `true` to avoid leaks                                  | Wrong. That can delete resources the user wanted to keep; list by ID and decide per resource                                                                              |
| The resource is absent from `ListServersDetails` / `ListPublicips`, so it is deleted | Wrong. Lists can omit it and `ListServersDetails --server_id` returns a null-filled stub for unknown IDs; only an explicit 404 from the by-ID Show* query proves deletion |
| The query failed, so the resource is probably deleted                                | Wrong. A failed query is `unverified`, not deleted                                                                                                                        |
| `--delete_volume=false` keeps every disk                                             | Wrong. It only aligns with disks whose `delete_on_termination` is `false`; policy-`true` disks are still deleted                                                          |
