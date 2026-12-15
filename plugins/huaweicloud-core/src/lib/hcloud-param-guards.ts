// Pre-execution parameter guards for KooCLI command planning (#1256 D3).
// These are the traps `--help` does not surface cleanly: a parameter that
// LOOKS right but is rejected (VPC `--vpc_subnet_id`), a service pinned to a
// single region (BSS), a partner-only operation a customer account cannot
// call, and a required dimension parameter. Each guard emits an actionable
// warning into the plan BEFORE the child runs — the same additive channel
// the secret/SG warnings use, so the classification and approval contract is
// untouched.

interface GuardContext {
  service: string;
  operation: string;
  args: string[];
}

function parseContext(args: string[]): GuardContext | null {
  if (args.length < 2) return null;
  return { service: args[0]!, operation: args[1]!, args };
}

// The value of `--key=value` or the token after a bare `--key`. Returns
// undefined when the flag is absent; an empty string when present with no
// value.
function flagValue(args: string[], key: string): string | undefined {
  const prefix = `--${key}=`;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === `--${key}`) return args[i + 1] ?? '';
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
  }
  return undefined;
}

const VPC_DELETE_SUBNET = 'DeleteSubnet';
const BSS_REGION = 'cn-north-1';

function vpcDeleteSubnetWarnings(ctx: GuardContext): string[] {
  if (ctx.service.toUpperCase() !== 'VPC' || ctx.operation !== VPC_DELETE_SUBNET) return [];
  const warnings: string[] = [];
  if (flagValue(ctx.args, 'vpc_subnet_id') !== undefined) {
    warnings.push(
      'VPC DeleteSubnet does not accept --vpc_subnet_id (KooCLI rejects it as an unknown parameter). Use --vpc_id=<id> --subnet_id=<id> instead.',
    );
  }
  if (flagValue(ctx.args, 'vpc_id') === undefined) {
    warnings.push('VPC DeleteSubnet requires --vpc_id=<id> in addition to --subnet_id=<id>.');
  }
  if (flagValue(ctx.args, 'subnet_id') === undefined) {
    warnings.push('VPC DeleteSubnet requires --subnet_id=<id>.');
  }
  return warnings;
}

function bssRegionWarnings(ctx: GuardContext): string[] {
  if (ctx.service.toUpperCase() !== 'BSS') return [];
  const region = flagValue(ctx.args, 'cli-region');
  if (region === BSS_REGION) return [];
  return [
    region === undefined
      ? `BSS operations only support --cli-region=${BSS_REGION} in KooCLI; add it explicitly (the billing data itself covers all regions).`
      : `BSS operations only support --cli-region=${BSS_REGION}; got --cli-region=${region}.`,
  ];
}

function bssOperationWarnings(ctx: GuardContext): string[] {
  if (ctx.service.toUpperCase() !== 'BSS') return [];
  const operation = ctx.operation;
  if (operation === 'ListCustomersBalancesDetail') {
    return [
      'BSS ListCustomersBalancesDetail is a partner-only API (resale customers); a customer account gets "domain_id has no access". Use ListCustomerAccountChangeRecords with --balance_type for the account balance/change view.',
    ];
  }
  if (operation === 'ListCustomerAccountChangeRecords' && flagValue(ctx.args, 'balance_type') === undefined) {
    return [
      'BSS ListCustomerAccountChangeRecords requires --balance_type (KooCLI rejects the call without it). Use BALANCE_TYPE_DEBIT for the cash account, BALANCE_TYPE_CREDIT for the credit account, or BALANCE_TYPE_COUPON for the coupon dimension.',
    ];
  }
  return [];
}

// All parameter guards for one planned command. Additive warnings only — no
// guard changes the classification or denies on its own.
export function hcloudParamGuardWarnings(args: string[]): string[] {
  const ctx = parseContext(args);
  if (!ctx) return [];
  return [...vpcDeleteSubnetWarnings(ctx), ...bssRegionWarnings(ctx), ...bssOperationWarnings(ctx)];
}
