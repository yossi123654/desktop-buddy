# Security

Desktop Buddy can run commands, open files and hold API keys, so security reports matter here.

## Report a problem

Please report it privately, not in a public issue: use [Report a vulnerability](https://github.com/yossi123654/desktop-buddy/security/advisories/new) on the repository's **Security** tab. Say what happens, how to reproduce it, and which version you used (**Settings › About**). Leave out real keys and personal data.

This is a volunteer project, so there is no guaranteed response time. Fixes go into the latest version only.

## Especially interesting

- A way to run a command, open something or write a file without the user pressing **Allow**, or with a card that shows something other than what runs.
- A way to get an API key out of the settings file, or to make `read_file` return a file that holds secrets.
- A page, file or message that gets code to run in one of the app's windows.
- The microphone being used, or what it heard being sent, when the README says it is not.

## Known limits

- A web page, file or screenshot can contain text that tries to steer the model. The model is told to ignore it, but the approval cards are the real safeguard. A report is useful when something happens *without* a card, or when the card is misleading.
- The installer is not signed. Only run one that you built yourself or got from this repository.
- API keys are kept as plain text in the settings file in your user folder, so programs running as you can read them.
