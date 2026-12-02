# Contributing to LAMINAR // 79

Found a bug? Open an issue with steps another pilot can repeat. For a larger feature or a change to flight behavior, open an issue first so the maintainer can discuss the intended result. Small fixes and documentation edits can go straight to a pull request.

## Run the simulator

Use Node.js 24 and run `npm ci`, then `npm run dev`. The game and tests work without an API key. Before proposing a change, run `npm test` and `npm run build`. For a physics change, include a repeatable test or describe the craft, world, inputs, and expected result. For a visual change, include a screenshot when it helps.

## Before you push

A fork, branch, issue, or pull request on GitHub can be public immediately. Review the staged diff, earlier commits on the branch, commit attribution, and any screenshots or logs before uploading. Use synthetic data for examples. Keep credentials, real player records, local configuration, and private project material out of submissions. GitHub provides a noreply commit address in your email settings if you prefer one.

With Python 3 and [Gitleaks](https://github.com/gitleaks/gitleaks) installed, run these from the repository root after committing and before pushing:

```sh
python3 scripts/check-public-files.py HEAD
gitleaks git --log-opts=HEAD --redact=100 --no-banner
```

Submit work you can share under the [MIT license](LICENSE). Identify the source and license of any reused code, data, art, or audio in the pull request and preserve required notices. For a security issue or accidental disclosure, use [private vulnerability reporting](https://github.com/j-emitch/laminar-79/security/advisories/new). Omit secret values from the report.

## Review and merge

Fork the project, commit to a branch, and open a pull request against `main`. Link the issue if there is one and explain how you verified the change. The maintainer reviews the diff, provenance, and test results, requests revisions where needed, and squash-merges accepted changes. Please keep feedback specific and respectful.
