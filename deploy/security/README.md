# Accepted dependency risks

`accepted.json` is the ledger of the dependency scan (`lib/dep-scan.js`, `[dep_scan]` in `steward.toml`). A finding of
`npm audit`, or of OSV for a library copied into `public/vendor`, that is listed here with a reason and a future expiry date does not raise the status; after the date it
counts as open again (status "acceptance expired"). An entry without `reason` or `expires` is ignored and reported.

```json
{
  "accepted": [
    { "id": "GHSA-xxxx-xxxx-xxxx", "package": "name", "reason": "why this does not affect Steward", "expires": "2027-03-31" }
  ]
}
```

`id` is the GHSA id from the advisory URL (or `npm-<source>` when the advisory has none); `package` is optional and
narrows the acceptance to that package. Keep acceptances short (weeks, not years) and re-check them when they expire.
