<p align="center">
  <a href="https://huggingface.co/spaces/yossi123654/desktop-buddy">
    <picture>
      <source media="(max-width: 600px)" srcset="docs/hero-phone.svg">
      <img src="docs/hero.svg" width="100%" alt="Zuzu lives on your Windows desktop. Ask for anything, by typing or speaking. It asks you before it touches your computer.">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/yossi123654/desktop-buddy/releases/latest/download/Desktop-Buddy-Setup.exe"><img src="docs/button-download.svg" height="60" alt="Download for Windows"></a>
  <a href="https://huggingface.co/spaces/yossi123654/desktop-buddy"><img src="docs/button-meet.svg" height="60" alt="Meet Zuzu in your browser"></a>
</p>

<h1 align="center">Desktop Buddy</h1>

A small animated character that lives on your Windows desktop. Click it (or press a hotkey), ask it anything by typing or speaking, and it can do things on your PC: run commands, open apps and pages, read and write files, and (with Claude or GPT) look at your screen and search the web. It asks before it acts.

It thinks with a free brain that runs on your own computer, or with Groq, Claude or GPT if you choose one of those in Settings.

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/app-phone.webp">
    <img src="docs/app.webp" width="100%" alt="The app in its dark look. In the chat bubble, Zuzu has set a reminder and asks before it runs a command. Beside it, the Settings window shows Zuzu's six colours and the other characters.">
  </picture>
</p>

This is a first working version, built to be read and extended. It is open source, and [contributions are welcome](CONTRIBUTING.md).

[![Build](https://img.shields.io/github/actions/workflow/status/yossi123654/desktop-buddy/build.yml?branch=main&label=build&labelColor=34110f)](https://github.com/yossi123654/desktop-buddy/actions/workflows/build.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-b5623a?labelColor=34110f)](LICENSE)

## Download

You need Windows 10 or 11.

- **[Desktop Buddy](https://github.com/yossi123654/desktop-buddy/releases/latest/download/Desktop-Buddy-Setup.exe)** (197 MB): everything, including the free built-in brain. No account or key needed.
- **[Desktop Buddy Lite](https://github.com/yossi123654/desktop-buddy/releases/latest/download/Desktop-Buddy-Lite-Setup.exe)** (124 MB): for a smaller computer. It needs a key, and Groq's is free. See [The light version](#the-light-version).

1. Run the installer. It installs for your user only (no admin prompt) and starts the buddy.
2. The installer is not signed yet, so Windows may say "Windows protected your PC". Choose **More info › Run anyway**. If you would rather check the file first, the [release page](https://github.com/yossi123654/desktop-buddy/releases/latest) lists the SHA-256 of each one.
3. The character appears at the bottom of the screen. Click it.
4. It offers to download its free brain, once (2.5 GB). Press **Download**: the progress shows in the bubble, and it answers as soon as the download is done. Or press **Other brains…** to use Groq, Claude or GPT instead (see [Choose its brain](#choose-its-brain)). Lite has no built-in brain, so it asks for a key.

You can also [build it yourself](#build-it-yourself).

### Good to know

- It installs to `%LOCALAPPDATA%\Programs\desktop-buddy` (Lite to `desktop-buddy-lite`, beside it), with Start menu and desktop shortcuts. What it remembers, your reminders and its settings are kept in `%APPDATA%\desktop-buddy`.
- To update, download the new installer and run it. It closes the buddy, replaces the program, and keeps your data, your settings and Start with Windows. **Settings › About** shows which version you have.
- Uninstall it from Settings › Apps. Your data folder stays, in case you install it again.

### The light version

Desktop Buddy Lite is the same Zuzu with the same tools, reminders, memory and morning briefing, without the parts that run big models on your computer.

| | Full | Lite |
| --- | --- | --- |
| Installer | 197 MB | 124 MB |
| On disk | 625 MB, plus about 3 GB of downloaded models if you use them all | 376 MB, nothing more to download |
| Memory | About 0.5 GB at rest, 1.5 to 1.9 GB once its voice and speech recognition are loaded, and 3.3 GB more for the built-in brain | About 0.5 to 0.7 GB |
| Brains | Built-in, Groq, Claude, GPT | Groq, Claude, GPT (each needs a key; Groq's is free) |
| Reads replies aloud | A natural voice for English, Windows voices for the rest | Windows voices |
| Microphone button, listening for its name | Yes | No. To speak instead of typing, click in the message box and press `Win+H`, Windows' own voice typing |

Lite installs beside the full app, with its own shortcuts and its own **Start with Windows**. The two share the data folder, so your key, memory, reminders and look are the same in both, and only one runs at a time: starting the second opens the first one's bubble. If the full app uses the built-in brain, Lite uses Claude, Groq or GPT instead, whichever has a key, so what you ask goes to that service. The full app's own choice stays as it was.

## Choose its brain

**Settings › General › Brain** chooses who does the thinking. You can switch at any time; a new chat starts when you do. What it remembers and your reminders stay, whichever brain you use.

| Brain | Cost | Your messages go to | Good to know |
| --- | --- | --- | --- |
| **Built-in** (the default) | Free | Nowhere: it runs on your computer | A one-time 2.5 GB download. Works without the internet. Slower than the others, and it cannot search the web or see the screen. |
| **Groq** | Free account | Groq | Cleverer and quick. Make a free key at [console.groq.com](https://console.groq.com/keys) (**Create API Key**) and paste it in Settings. The free plan allows a set amount each minute and each day: when Groq asks it to wait a few seconds, the bubble says so and carries on. It cannot search the web or see the screen. |
| **Claude** | Your API key, billed by use | Anthropic | Searches the web and can look at the screen. Create a key in the [Claude Console](https://platform.claude.com/); usage is billed to that Console account, separately from a Claude app subscription. |
| **GPT** | Your API key, billed by use | OpenAI | Searches the web and can look at the screen. Create a key at [platform.openai.com](https://platform.openai.com/api-keys); usage is billed to that OpenAI account. |

For Groq, Claude and GPT, paste the key in **Settings › General** and press **Save**: it checks the key right away and tells you if something is wrong. Each key is kept in the settings file on your computer and sent only to its own service. A setup that already had a Claude key keeps using Claude until you choose another brain.

**The built-in brain** is Qwen3 4B Instruct (by Alibaba, Apache 2.0 licence), run by [llama.cpp](https://github.com/ggml-org/llama.cpp). The download is checked before it is used, and a download that stops carries on from where it was. It runs on the graphics chip when it can (Vulkan), otherwise on the processor; **Settings › General** shows which. On a laptop with an Intel Iris Xe chip, the first answer after starting takes half a minute to a minute, because the model has to load (it starts when you open the bubble); after that, a short answer takes a few seconds and one that uses a tool 10–20 seconds. **Stop** works at any point, also while it is waking up. It needs about 4 GB of free memory while it runs, and lets go of it after 20 minutes without a question. **Delete from this computer** in Settings removes the download.

## Use it

| Do this | What happens |
| --- | --- |
| Click the character | Opens or closes the chat bubble |
| `Ctrl + Alt + B` | Same, from anywhere |
| Copy some text, then `Ctrl + Alt + C` | Opens the bubble with that text, ready to **Translate**, **Fix**, **Summarize** or **Reply** |
| Drag the character | Carries it; let go and it drops back to the taskbar |
| Right-click it (or its tray icon) | Menu: sleep, hide for an hour, reminders, what it remembers, morning briefing, walking, character, new chat, settings, listen for its name, start with Windows, quit |
| Microphone button | Click, speak, click again; your words are sent |
| Say "Zuzu, …" | After you turn on **Listen for "Zuzu"**: opens the bubble and sends what you said |
| Speaker button | Turns reading replies aloud on or off |
| Settings button (the sliders) | Opens **Settings**; see [Settings](#settings) |
| **Copy** under a reply | Copies the reply as plain text |
| `Esc` | Hides the bubble |

You can see what it is doing: green sound waves while it listens, dots while it thinks, a moving mouth while it talks, and a `?` when it waits for your answer. A `!` means it finished while the bubble was closed. It falls asleep after a few minutes alone.

## What it can do

| Tool | What it does | Asks first |
| --- | --- | --- |
| `run_command` | Runs a PowerShell command and reads the output | Every time |
| `open` | Opens a web page, file, folder, app or settings page | Every time |
| `write_file` | Creates or replaces a text file | Every time |
| `read_file` | Reads a text file or lists a folder | Yes; can be allowed for the session |
| `look_at_screen` | Takes a screenshot so it can see what you see (Claude and GPT) | Yes; can be allowed for the session |
| `web_search` | Looks things up on the web (Claude and GPT; runs on Anthropic's or OpenAI's side) | No |
| `set_reminder`, `list_reminders`, `cancel_reminder` | Keeps its list of reminders | No; they change only that list |
| `remember`, `forget` | Keeps its list of things about you | No; they change only that list |

It chains these on its own until the task is done. It cannot click or type inside other apps yet.

## Reminders

Ask in your own words: "remind me in 20 minutes to take the pasta off", "remind me tomorrow at 9 to call the bank", "every weekday at 8:30 remind me to stand up". Reminders can repeat every day, every weekday or every week.

When one is due, the character hops, the bubble opens with the reminder and a chime, and it is read aloud if the speaker is on. Press **Snooze 10 min** or **Done**. Reminders are kept when you quit; one that came due while the app was closed is shown the next time it starts, marked "Missed while I was off". Right-click › **Reminders** lists what is set; each entry has **Cancel this reminder**. You can also ask "what reminders do I have?" or "cancel the bank one".

## Memory

Tell it things worth keeping ("remember that my sister is Dana", "I like short answers") and it remembers them in new chats and after a restart. It also notes useful things on its own, and says so when it does. Ask it to forget something and it removes it.

Right-click › **What I remember…** opens **Settings › Memory**: the list, a box to add something, and an ✕ beside each fact to forget it. **Open the file** shows the list as a text file (`memory.txt`): one fact per line, and you can change or delete anything there too. It refuses to save passwords, keys, codes and card numbers.

## Ask about copied text

Copy text anywhere (`Ctrl + C`), then press `Ctrl + Alt + C`. The bubble opens with the text attached and four buttons: **Translate** (into English; English text goes into the other language in your Windows language list, or the one you pick in **Settings › Every day › Translate to**), **Fix** (spelling and grammar, same language), **Summarize** and **Reply**. Or type your own question about it. Press **Copy** under the answer to take it back to where you were working. The ✕ on the strip leaves the copied text out.

## Morning briefing

Once a day, the first time you are at the computer between 5:00 and noon, the bubble opens with a short briefing: the date, today's reminders, the weather where you live and three headlines. It is read aloud if the speaker is on. The first time, it asks which city you live in and remembers it. Tell it how you like it ("leave the news out of my briefing", "brief me in Hebrew") and it remembers that too.

Right-click › **Morning briefing** › **Brief me now** gives you one at any time; untick **Every morning** to stop them. Both are also in **Settings › Every day**. The weather and news come from a web search, so each briefing uses a little more of your API account than a plain question. The built-in brain and Groq cannot search the web, so with them the briefing has a thought for the day instead of the weather and the news.

## Calling it by name

Right-click › **Listen for "Zuzu"** (or the switch in **Settings › Voice and listening**) turns this on (it is off until you do). Then say "Zuzu, what's the weather?" from across the room, and the bubble opens and sends the question. Or say just "Zuzu", wait for "Yes? I'm listening…", then ask.

- While this is on, the microphone stays open: Windows shows its microphone icon in the taskbar, and a green dot sits on the bubble's microphone button.
- What it hears is turned into text on your computer by the same speech model as the microphone button. A sentence that does not start with its name is thrown away; only a sentence that does is sent, like a typed message.
- It does not listen while it is hidden, while the screen is locked, or while it is answering or reading aloud.
- It answers to its name, which you can change in **Settings › General**. An unusual name works best; the speech model spells "Zuzu" in different ways ("Zoo zoo", "Suzu"), and those count too. The question after the name can be in another language; for Hebrew, choosing **Hebrew** under **The language you speak** (see Voice) makes it more reliable.
- Each sentence it hears takes about a second of work to check, so with a TV or a conversation nearby it keeps the computer a little busier.

## Quiet time and starting with Windows

- Right-click › **Hide for an hour** hides the character and the bubble. To bring it back early, press `Ctrl + Alt + B` or click its tray icon. A reminder that comes due also brings it back.
- Right-click › **Start with Windows** (or the switch in **Settings › Every day**) starts it when you sign in. Untick it to stop.
- The **Walking** choice and the **Character** are remembered between restarts.

## Safety

- Every action on the computer shows a card with the exact command, path or address, and waits for **Allow**. "Always allow this session" exists only for reading and screenshots, and is forgotten when you start a new chat or quit.
- `read_file` refuses files that normally hold secrets (`.env`, SSH keys, browser password stores).
- The model is told to treat text in files, web pages and screenshots as information, not instructions. That lowers the risk of a web page talking it into something, but the approval cards are the real safeguard, so read them.
- With the built-in brain, your messages and tool results stay on your computer. With Groq, Claude or GPT, they are sent to that company's API, with any screenshot you allow. Voice is turned into text on your own computer, and replies are read aloud on your own computer too.
- Your API keys are kept in the settings file on your computer, and each is sent only to its own service. The settings window can replace them but never shows them.
- What it remembers about you and your list of reminders are kept on your computer, in `memory.txt` and `reminders.json` in `%APPDATA%\desktop-buddy`. Both lists go to the brain with each message so it can use them (with the built-in brain, they stay on your computer). Copied text goes only when you send it.
- Listening for its name is off until you turn it on. When it is on, what the microphone hears stays on your computer unless it starts with the buddy's name.

## Voice

**Reading aloud**: English replies are read by Kokoro, a natural-sounding voice that runs on your computer. The first reply read aloud downloads it (about 310 MB); after that it works offline. Pick another voice in **Settings › Voice and listening** (American and British, women and men; **Try it** plays a sample), or **The Windows voices only** for the built-in ones. Other languages use the voices installed in Windows; to hear Hebrew, add the Hebrew voice in Windows Settings › Time & language › Speech.

**The microphone** (and listening for its name) uses a Whisper speech model that runs locally. The first use downloads it (about 80 MB for the default); after that it works offline. For better Hebrew, choose the **Small** speech model and **Hebrew** as the language you speak, in **Settings › Voice and listening**. If Windows blocks the microphone, allow desktop apps in Settings › Privacy & security › Microphone.

## Your own character

<p align="center">
  <img src="docs/looks.svg" width="100%" alt="Zuzu, the cat, the robot, the ghost, the penguin and the frog side by side">
</p>

Right-click the character › **Character** to pick a look, or open **Settings › Character** to see them all side by side:

- **Zuzu** in Sunset (the default), Sky blue, Purple, Mint, Bubblegum or Sunny, with all its animations.
- A ready-made **Cat, Robot, Ghost, Penguin or Frog** (drawn in `assets/characters/`).
- **Your own picture**, see below.

The choice is saved in `choices.json` in the app's data folder (`%APPDATA%\desktop-buddy`).

**Character › Choose a picture…** (in Settings, the **Choose a picture…** tile) lets you pick a PNG, JPG, GIF or WebP (up to 8 MB). It replaces Zuzu on the desktop and still breathes, walks, sleeps and falls; the face animations and the arms are Zuzu's own, so they go away. The signs beside the head (sound waves, dots, `?` and `!`) stay. A picture with a transparent background looks best. The same goes for the ready-made characters, which blink as well. Pick a Zuzu colour to switch back; your picture stays in the list as **My picture**.

Right-click › **Walking** (or **Settings › Character**) chooses how it moves: wander around, go to the left or right side and stay, or stand still. This choice is saved too.

## Settings

Right-click › **Settings…**, or the sliders button in the bubble, opens the settings window. Everything is in one place:

| Page | What is there |
| --- | --- |
| **General** | The brain (built-in, Groq, Claude or GPT). For the built-in one: its download, and what it runs on. For the others: the key (**Check the key** says whether it works) and the model. And the character's name |
| **Character** | The look (colours, characters, your own picture) and how it walks |
| **Voice and listening** | Reading replies aloud, the voice (**Try it**), the speech model, the language you speak, and listening for its name |
| **Every day** | The morning briefing and **Brief me now**, the language for **Translate**, Start with Windows, and the reminders that are set (✕ cancels one) |
| **Shortcuts** | The two keyboard shortcuts: press **Change**, then the new keys together. It tells you when Windows or another app already uses them |
| **Memory** | What it remembers: add something, or forget it |
| **About** | The version, and where the settings file and the data folder are |

Changes take effect right away. The window can replace your API keys but never shows them.

The settings are saved in `.env` (created on first start from `.env.example`) and `choices.json`. You can still edit `.env` by hand: those changes apply on the next message, and the shortcuts on the next start. **About** shows which `.env` is in use: the one in the project folder for the copy started with `start.bat`, `%APPDATA%\desktop-buddy\.env` for the installed app.

## Build it yourself

You need Windows 10 or 11 and [Node.js](https://nodejs.org) 22.12 or newer.

1. Get the code: `git clone https://github.com/yossi123654/desktop-buddy.git`, or **Code › Download ZIP** on GitHub and extract it.
2. Double-click `start.bat`. The first run installs everything, which takes a few minutes. (Or in a terminal: `npm install`, then `npm start`.)

`npm run dist` makes the installer, `release\Desktop Buddy Setup 0.4.1.exe`, and `npm run dist:lite` makes the one for Lite, `release\lite\Desktop Buddy Lite Setup 0.4.1.exe`. The number is the `version` in `package.json`.

The copy started from the project keeps its settings file in the project folder. It shares the data folder with the installed app: what it remembers, reminders, the look, the built-in brain and the downloaded voice and speech models. Only one of the two runs at a time; starting the second just opens the first one's bubble. To try a change without quitting the installed app, give the project copy a data folder of its own: in PowerShell, `$env:BUDDY_HOME="$env:TEMP\buddy-test"; npm start`. It then has its own settings file, memory and reminders, and downloads the voice and speech models again when it needs them.

## How the code is laid out

```
src/
  main/
    main.ts         windows, tray, hotkey, and the wiring between everything
    pet-motion.ts   walking, sleeping, dragging, falling
    brain.ts        the brain: one request at a time, the instructions, and the parts all brains share
    brain-claude.ts   Claude (Messages API, web search, screenshots)
    brain-openai.ts   GPT (Responses API, web search, screenshots)
    brain-groq.ts     Groq (Chat Completions; waits out the free plan's limits)
    local-brain.ts    the built-in brain: the download, and the process that runs it
    llm-worker.ts     that process: llama.cpp (node-llama-cpp) and the model
    tools.ts        the tools (add yours here)
    reminders.ts    reminders: the list, the timer and their tools
    memory.ts       what it remembers: memory.txt and its tools
    choices.ts      the choices kept between restarts (look, walking, briefing, listening)
    permissions.ts  the ask-before-acting cards
    stt.ts          microphone audio to text (local Whisper)
    wake.ts         finding its name at the start of what was heard
    tts.ts          replies read aloud (local Kokoro voice)
    config.ts       reads .env, and saves what the settings window changes
  preload/preload.ts   the only bridge between the windows and the main process
  renderer/
    pet.html/.css/.ts       the character (one SVG, animated with CSS classes)
    chat.html/.css/.ts      the chat bubble, and listening for its name
    settings.html/.css/.ts  the settings window
  shared/types.ts        messages that cross between processes
build/installer.nsh      an extra step for the installer (see "build" in package.json)
huggingface/             the web page where you can meet Zuzu in your browser
```

### Add a tool

In `src/main/tools.ts`, add an object with three parts and include it in the list returned by `createTools`:

```ts
const myTool: LocalTool = {
  def: { name: 'my_tool', description: 'When and how to use it…', input_schema: { type: 'object', properties: {} } },
  label: () => 'Doing my thing',
  async run(input, ctx) {
    if (!(await ctx.ask({ tool: 'my_tool', title: 'Do my thing?', detail: '…', canAlways: false }))) return DENIED;
    return { content: 'What happened, in words the model can use.' };
  },
};
```

### Change the character

The character is the SVG in `src/renderer/pet.html`. Its states are CSS classes on the `<svg>`: `m-idle`, `m-walk`, `m-sleep`, `m-busy`, `m-drag`, `m-fall` for the body and `a-listening`, `a-thinking`, `a-talking`, `a-asking`, `a-done` for the mind. Restyle or redraw it in `pet.css` and `pet.html` without touching the logic.

## Not in this version yet

- Clicking and typing inside other apps.
- A signed installer and automatic updates. For a new version, download the new installer and run it; it replaces the old one and keeps your data.

## Buy me a beer

Desktop Buddy is free. If it makes your day a little easier, you can buy me a beer.

<a href="https://buymeacoffee.com/yossipardo"><img src="docs/button-beer.svg" height="60" alt="Buy me a beer"></a>

## Contributing

Bug reports, ideas, new characters and code are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the setup, good places to start, and the safety rules every change keeps. Report security problems privately, as [SECURITY.md](SECURITY.md) explains.

## License

[MIT](LICENSE). The packages it uses, and the voice, speech and language models it downloads, come under their own licenses.
