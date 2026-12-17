# Security policy

## Report privately

[Report a vulnerability to the maintainers](https://github.com/modelscan/meter/security/advisories/new)
through GitHub private vulnerability reporting. Include the affected tag
or commit, impact, minimal reproduction and suggested fix if known.
Use synthetic data. Omit API tokens, keys, operational logs and billing data.
Keep details out of public issues and pull requests until a fix is coordinated.

Security fixes target the current main branch and latest release.
Legacy Agent v1 deployments should plan migration to Meter.

## Operator checklist

- Restrict the Cloudflare token to AI Gateway Metadata Read on one account.
  The allowlist in Meter limits collection locally. The token spans the account.
- Review repository changes before deploying them with access to runtime
  secrets. Limit write access to your connected repository and Worker.
- Use a different random signing key per source. Set the final HTTPS URL
  and allow only registered source and gateway pairs at the receiver.
- Verify signatures against original bytes, check timestamp freshness,
  bound request sizes and keep the newest revision of each minute.
- Enable account-wide billing only after reviewing the recipient and scope.
- If a key leaks, revoke the affected token or disable that source immediately,
  rotate exposed secrets at both ends, audit recent reports and check for gaps.
  Removing a leaked value from a commit does not revoke it.
