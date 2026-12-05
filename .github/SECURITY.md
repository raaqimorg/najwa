# Security Policy

## Reporting a vulnerability

Never open a public issue for a vulnerability. Report it privately: on the repository's **Security** tab, select **Report a vulnerability**, with the details and the steps to reproduce it.

We acknowledge each report, and fix the problem with you before any public disclosure.

## Scope

Only the latest commit on `main` is supported.

In scope:

- A way to send a message without the right key, or to learn `SEND_KEY`, `PING_KEY`, or the bot token from the Worker.
- A way to make the Worker send something other than what the caller or the visit gave it.
- A problem in the GitHub Actions workflows or the dependencies.

Out of scope:

- Anyone who reads a page that carries `PING_KEY` can trigger `/ping`. The key keeps out crawlers, not people; the README says so.
- Anyone who can trigger `/ping` chooses the text of its `Page`, `Query`, and `Browser` lines, links included. The README says so.
- A leaked key in your own deployment. Rotate it with `wrangler secret put`.
