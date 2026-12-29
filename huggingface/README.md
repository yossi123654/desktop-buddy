---
title: Desktop Buddy
emoji: 🧡
colorFrom: yellow
colorTo: red
sdk: static
app_file: index.html
header: mini
pinned: false
license: mit
short_description: A small AI companion that lives on your Windows desktop
tags:
  - windows
  - desktop-app
  - ai-assistant
  - local-llm
  - open-source
---

# Desktop Buddy

Zuzu is a small animated character that lives on your Windows desktop. Click it and ask for anything, by typing or speaking. It can run commands, open apps, write files and keep your reminders, and it asks before it touches your computer. Its brain is free and runs on your own computer, or you can connect Groq, Claude or GPT.

This Space is the app's web page. The chat on it is a written-out sample: no AI runs here, and nothing you do on the page is sent anywhere.

- Download: https://github.com/yossi123654/desktop-buddy/releases/latest
- Code: https://github.com/yossi123654/desktop-buddy

The page has no build step. `index.html` holds the words and Zuzu's drawing, `style.css` the looks and movements, and `zuzu.js` what Zuzu does. The drawing and its movements are copies of the app's own (`src/renderer/pet.html` and `pet.css`).
