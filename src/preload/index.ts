// Runs in the sandboxed preload world. The only bridge between the window and the main
// process: one command channel and a fixed list of events. No Node access reaches the page.
import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { EVENT_NAMES, IPC_COMMAND, IPC_EVENT, IPC_FLUSHED } from '../shared/api.ts';
import type { NotesBridge } from '../shared/api.ts';

const bridge: NotesBridge = {
  invoke: (name, input) => ipcRenderer.invoke(IPC_COMMAND, name, input),
  on: (event, handler) => {
    if (!EVENT_NAMES.includes(event)) throw new Error(`unknown event: ${String(event)}`);
    const listener = (_e: IpcRendererEvent, payload: unknown): void => {
      (handler as (p: unknown) => void)(payload);
    };
    const channel = `${IPC_EVENT}:${event}`;
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  },
  flushed: (round, saved) => ipcRenderer.send(IPC_FLUSHED, round, saved === true),
};

contextBridge.exposeInMainWorld('notes', bridge);
