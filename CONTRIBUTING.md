# Contributing to the Geniffy CLI

Thank you for helping. This repository is the `geniffy` command, `geniffy-cli` on npm: your memory from the terminal,
and Geniffy added to the AI apps on a computer in one step. The Geniffy service itself is not developed here.

## Report a bug

Open an issue here with:

- what you did, what you expected, and what happened instead;
- the CLI's version (`geniffy --version`) and Node.js's (`node --version`), and your system;
- the request id from the error, if there was one. It lets us find that exact call.

Never paste an API key, or anything from a session you would not share. If you did, revoke the key in the Geniffy app
under **API keys**. For a security problem, email ops@geniffy.com instead: see the
[security policy](https://github.com/Geniffy/.github/blob/main/SECURITY.md).

## Try a change

```bash
npm test                      # node --test, no dependencies, Node.js 18 or later
node bin/geniffy.mjs help     # your copy of the command
```

Set `GENIFFY_API_URL` to point the command at another Geniffy server, and `GENIFFY_PLUGIN_HOME` to keep its files
somewhere other than `~/.geniffy`.

## Send a pull request

For anything bigger than a small fix, open an issue first, so we can agree on the approach before you spend time on
it.

1. Fork the repository and make a branch.
2. Make the change, with a test when it changes what the command does.
3. Run `npm test`.
4. Open the pull request, and say what changed and why.

By sending a pull request, you agree that your contribution is licensed under the repository's license (MIT).
