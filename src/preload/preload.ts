// Runs in every window before its page loads. It is the only bridge between
// the pages (which have no Node access) and the main process, which checks
// for each message that it came from the window allowed to send it.
import { contextBridge, ipcRenderer } from 'electron';
import type { BuddyApi, ChatEvent, PermissionDecision, PetCue, PetView, SettingsEvent } from '../shared/types';

const api: BuddyApi = {
  petHover: (over) => ipcRenderer.send('pet:hover', over),
  petClick: () => ipcRenderer.send('pet:click'),
  petDragStart: () => ipcRenderer.send('pet:drag-start'),
  petDragEnd: () => ipcRenderer.send('pet:drag-end'),
  petMenu: () => ipcRenderer.send('pet:menu'),
  onPetView: (cb) => {
    ipcRenderer.on('pet:view', (_e, view: PetView) => cb(view));
  },
  onPetEyes: (cb) => {
    ipcRenderer.on('pet:eyes', (_e, x: number, y: number) => cb(x, y));
  },
  onPetCue: (cb) => {
    ipcRenderer.on('pet:cue', (_e, cue: PetCue) => cb(cue));
  },
  onPetImage: (cb) => {
    ipcRenderer.on('pet:image', (_e, dataUrl: string | null) => cb(dataUrl));
  },
  onPetTheme: (cb) => {
    ipcRenderer.on('pet:theme', (_e, theme: string) => cb(theme));
  },

  chatReady: () => ipcRenderer.send('chat:ready'),
  send: (text) => ipcRenderer.send('chat:send', text),
  stop: () => ipcRenderer.send('chat:stop'),
  newChat: () => ipcRenderer.send('chat:new'),
  hideChat: () => ipcRenderer.send('chat:hide'),
  answerPermission: (id: string, decision: PermissionDecision) =>
    ipcRenderer.send('chat:permission', id, decision),
  openExternal: (url) => ipcRenderer.send('chat:open-external', url),
  openSettings: () => ipcRenderer.send('chat:open-settings'),
  downloadBrain: () => ipcRenderer.send('chat:download-brain'),
  setSpeaking: (speaking) => ipcRenderer.send('chat:speaking', speaking),
  voiceState: (on) => ipcRenderer.send('chat:voice-state', on),
  setListening: (listening) => ipcRenderer.send('chat:listening', listening),
  reminderAction: (id, action) => ipcRenderer.send('chat:reminder', id, action),
  copyText: (text) => ipcRenderer.send('chat:copy', text),
  transcribe: (pcm) => ipcRenderer.invoke('chat:transcribe', pcm),
  wakeCheck: (pcm) => ipcRenderer.invoke('chat:wake-check', pcm),
  prepareVoice: () => ipcRenderer.send('chat:prepare-voice'),
  speakNeural: (text) => ipcRenderer.invoke('chat:speak', text),
  onChatEvent: (cb) => {
    ipcRenderer.on('chat:event', (_e, event: ChatEvent) => cb(event));
  },

  settings: (request) => ipcRenderer.invoke('settings:request', request),
  lookPreviews: () => ipcRenderer.invoke('settings:previews'),
  voiceSample: (voice) => ipcRenderer.invoke('settings:voice-sample', voice),
  onSettingsEvent: (cb) => {
    ipcRenderer.on('settings:event', (_e, event: SettingsEvent) => cb(event));
  },
};

contextBridge.exposeInMainWorld('buddy', api);
