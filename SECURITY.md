# Security policy

## Reporting a vulnerability

Please report security issues privately, through GitHub's "Report a vulnerability" button on this repository's Security tab (private vulnerability reporting). If that button isn't shown, open an issue that only asks for a private contact, with no details. Don't describe the vulnerability in public.

Include what is affected (CLI, Action or App), how to reproduce it, and the impact you expect. You will get an answer within 7 days. DiffWatch is maintained by one student, so fixes may take longer; you'll be kept informed.

## Supported versions

Only the latest `v0.x` release gets fixes. There is no `v1.0` yet.

## Scope

In scope:

- anything that makes DiffWatch execute code from an analyzed repository;
- a token or secret leak;
- tenant isolation in the App;
- a webhook accepted without a valid signature;
- path traversal from repository content;
- resource exhaustion that escapes the configured limits.

The App's threat model is in `docs/THREAT_MODEL.md`.
