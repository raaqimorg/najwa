# Contributing

## Start with an issue

Open an [issue](https://github.com/raaqimorg/najwa/issues) before a pull request, and agree on the approach there for anything larger than a fix. For a security vulnerability, see [SECURITY.md](SECURITY.md).

The project stays small on purpose: one Worker, two routes, plain text to one chat. A change that needs a database, a second chat, or a new route needs a strong case in its issue.

## Making changes

1. Fork the repo, and branch off `main`.
2. Run `bun install`. It also turns on the git hooks in `.githooks/`.
3. Copy `.dev.vars.example` to `.dev.vars`, fill in a test bot and chat, and run `bun run dev`.
4. Add a test beside the file you change for every change in behavior.
5. Run `bun run ci` before you open a pull request: format, lint, types, and tests. GitHub Actions runs the same.
6. Update `README.md` in the same pull request when you change what a route does or answers.
7. Open the pull request into `main`, with `Closes #<issue>` in its description, and fill in the template.

## Conventions

- Code has no comments. Name things so they need none.
- The code is written with Effect. [`docs/exceptions.md`](../docs/exceptions.md) says how and why.
- No em-dashes in code, docs, or commits. Use a period, a comma, or parentheses.

## Working with an AI agent

`AGENTS.md` (also `CLAUDE.md` and `GEMINI.md`) holds the agent rules.

Install the [GitHub CLI](https://cli.github.com) and run `gh auth login`, so an agent can read an issue (`gh issue view <number> --comments`) and open a pull request (`gh pr create`).

## Keeping your email private

Every commit carries an author email, and a push publishes it. These steps make this clone commit only with the address you choose, such as your GitHub no-reply address.

1. Set the address for this clone: `git config --local user.email <address>`.
2. Turn on the guard: `git config --local najwa.allowedEmail "$(git config --local user.email)"`.
   - The hooks then refuse any commit or push with another address as author, committer, or trailer (such as `Co-authored-by:`), including one an agent or a script sets.
   - The address stays in `.git/config`, never committed.
3. Optional: list words that must never leave your machine, one regular expression per line, in `.git/info/forbidden-terms`. The hooks refuse a commit or push that holds one in a file, a file name, or a message.
4. On GitHub, in Settings, then Emails, turn on "Keep my email addresses private" and "Block command line pushes that expose my email".

## License

You license your contributions under the project's [MIT license](../LICENSE).
