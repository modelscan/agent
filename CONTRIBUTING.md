# Contributing to Meter

Use [private reporting](SECURITY.md) for vulnerabilities. For bugs or
feature requests, open a GitHub issue with a minimal synthetic example,
expected behavior, Node.js version and a reproduction command.

## Local development

1. Fork the repository and create a branch from main.
2. Run `npm run check` with Node.js 24. Tests and the demo work offline.
3. For build changes use Node.js 24.22 or a later 24.x release, run
   `npm ci`, then `npx cf build` and `npx cf deploy --prebuilt --dry-run`.
   No production access is required.
4. Follow [the receiver walkthrough](examples/README.md) for protocol changes.
5. Open a focused pull request with the problem, behavior change, test results
   and any migration impact. Contributions are licensed under Apache-2.0.

## Design constraints

- Keep collection read-only and stateless. Keep billing opt-in.
- Preserve explicit empty minutes and never translate a failed read into zero traffic.
- Test pagination, units, redaction and partial failures with synthetic data.
- Coordinate protocol changes with receivers before changing the sender.
  Document new fields, units, limits and privacy implications.
- Never commit real gateway names, account IDs, signing keys, API responses,
  invoices, local databases or deployment output.
