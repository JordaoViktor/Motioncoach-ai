# ADR 0007 — Production authentication migration

## Status
Planned. Current MVP auth is `local_demo` (localhost) or server-side bearer tokens.

## Context
The spec requires authentication for non-local deployment (vetted OIDC provider or
established session library), secure HttpOnly SameSite cookies, CSRF protection for
cookie-authenticated state-changing calls, exact origin allowlist and TLS. Hand-rolling
session auth is error-prone and slow to review.

## Decision
- Keep bearer-token auth as the current MVP for local/hosted testing only; it is
  server-side, constant-time compared and never placed in `NEXT_PUBLIC_*`.
- Before public multi-user deployment, integrate a vetted OIDC/session library
  (for example Authlib + a maintained provider, or an established session middleware)
  with:
  - authorization code + PKCE against a configured issuer;
  - HttpOnly, Secure, SameSite=Lax cookies and short-lived access tokens;
  - CSRF double-submit for cookie-authenticated `POST/PATCH/PUT/DELETE`;
  - exact origin allowlist and same-origin proxy;
  - user provisioning/mapping to the existing `users.slug` and per-user scoping;
  - rotation, logout/session revocation and secret management.
- Metrics/observability must not label by user id; auth logs must never include
  tokens, cookies or workout payloads.

## Consequences
- No auth code is hand-rolled now; production remains blocked on this migration.
- Bearer tokens stay supported for API/automation and the read-only MCP server.
