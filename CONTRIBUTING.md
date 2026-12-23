# Contributing to Desktop Buddy

Thank you for helping. Bug reports, ideas, new characters, new tools, translations of the docs and code are all welcome, and so are first-time contributors.

## Ways to help

- **Report a bug or suggest something**: open an [issue](https://github.com/yossi123654/desktop-buddy/issues/new/choose).
- **Fix something**: comment on the issue so nobody does the same work twice, then open a pull request. Small fixes need no issue first.
- **Build something bigger**: open an issue before you start, so we can agree on the shape of it.
- **Found a security problem?** Do not open an issue. See [SECURITY.md](SECURITY.md).

Some places to start:

- Draw a character: an SVG in `assets/characters/` (see the ones there), listed next to the others in `src/main/main.ts`.
- Add a tool: see [Add a tool](README.md#add-a-tool).
- Try something from "Not yet verified anywhere" in [CLAUDE.md](CLAUDE.md) and report what happened. AMD and NVIDIA graphics, and PCs with 8 GB of memory, are especially useful.
- Automated tests: there are none yet. `reminders.ts`, `memory.ts` and `wake.ts` do not import Electron, so they are the easiest to start with.

## Set it up

You need Windows 10 or 11, [Node.js](https://nodejs.org) 22.12 or newer, and Git.

```powershell
git clone https://github.com/yossi123654/desktop-buddy.git
cd desktop-buddy
npm install
npm start
```

No API key is needed: the built-in brain is free (a one-time 2.5 GB download).

| Command | What it does |
| --- | --- |
| `npm start` | Builds, then starts the app |
| `npm run typecheck` | Checks the types without building |
| `npm run build` | Compiles into `dist/` |
| `npm run pack` | Makes the packaged app in `release/win-unpacked/`, without an installer |
| `npm run dist` | Makes the installer in `release/` |

If you also have the installed app, give your development copy its own data folder. It then runs beside the installed one and leaves your reminders and memory alone:

```powershell
$env:BUDDY_HOME="$env:TEMP\buddy-test"; npm start
```

Set `BUDDY_DEBUG=1` to see the windows' console output in the terminal.

## Find your way around

[How the code is laid out](README.md#how-the-code-is-laid-out) in the README is the short version. [CLAUDE.md](CLAUDE.md) is the detailed one: what each file does, the rules that are easy to break by accident, and what has and has not been tested. It is written for AI coding assistants, and is just as useful to people.

## Rules that keep users safe

This app can run commands on someone's computer, so a pull request must keep these:

- Every tool that touches the computer calls `ctx.ask(...)` first. `canAlways: true` is only for tools that read. Nothing may skip approval for `run_command`, `open` or `write_file`.
- API keys stay in the settings file. They are never logged, shown, or sent to a window.
- Windows stay sandboxed with `contextIsolation`. New abilities go through `src/preload/preload.ts`, and `main.ts` checks who is asking.
- The pages keep their strict content security policy, and replies are drawn as DOM nodes, never with `innerHTML`.
- Listening for the name stays off until the user turns it on.

**Never commit `.env`**, and remove keys and personal details from logs and screenshots before you post them. If a key does get out, revoke it at the service that issued it; deleting the commit is not enough.

## Send a pull request

1. Fork the repository and make a branch from `main`.
2. Keep it to one change. Match the style of the code around it.
3. Run `npm run build`, then try your change in the app. GitHub runs the same type check and build on every pull request.
4. If you changed what users see, update `README.md`. If you changed how a part works, or a rule, update `CLAUDE.md`.
5. Open the pull request, and say what changed, why, and how you tried it. A screenshot helps for anything visible.

AI-assisted contributions are fine. You are responsible for what you send, so read it, run it, and be ready to explain it.

By contributing, you agree that your work is shared under the project's [MIT License](LICENSE). Only add pictures, sounds and code that you made or that a compatible license lets you share.

## Be kind

Be patient and respectful, assume good intent, and criticize ideas rather than people. Harassment, insults and sharing someone's private information are not accepted; maintainers may remove such content and block the people who post it.
