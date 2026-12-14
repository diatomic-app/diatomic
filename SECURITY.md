# Security policy

Diatomic is pre-alpha and has no supported releases yet.

## Reporting a vulnerability

Please **do not** open a public issue. Use GitHub's private vulnerability reporting ("Report a vulnerability" under the repository's **Security** tab).

We aim to acknowledge reports within 7 days.

## Scope notes

Diatomic runs model-generated specs and shared extensions. Extensions are data first (rule sets, component specs, examples, themes): JSON validated against a fixed schema that can't run code. Code extensions, when they ship, run isolated with no file, network or shell access unless the person grants it. See [docs/extensions.md](docs/extensions.md) for the full policy.

In scope: a spec, data file or extension that escapes the renderer, runs code, reads local files, reaches the network without consent, or makes accessibility checks looser than WCAG 2.2 AA.
