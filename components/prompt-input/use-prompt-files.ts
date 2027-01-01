'use client';

import { useEffect, useRef, useState } from 'react';

import {
  type ChatFilePart,
  isSupportedChatAttachmentType,
  MAX_CHAT_ATTACHMENTS_SIZE,
} from '@/lib/assets';
import { countLines, errorMessage, randomUuid } from '@/lib/utils';

import { formatBytes } from './text';

export interface PromptFile {
  id: string;
  file: File;
  name: string;
  size: number;
  state: 'uploading' | 'done' | 'error';
  preview?: string;
  progress?: number;
  error?: string;
  retryable?: boolean;
  pasted?: { text: string; lines: number };
  result?: ChatFilePart;
}

/** Home defers uploads until a project exists. Session chats upload on selection. */
export interface PromptFileOptions {
  maxFiles: number;
  maxFileSize: number;
  upload?: (
    file: File,
    options: { signal: AbortSignal; onProgress: (progress: number) => void },
  ) => Promise<ChatFilePart>;
}

interface DraftFile extends PromptFile {
  controller?: AbortController;
}

export function uploadError(files: PromptFile[]) {
  if (files.some(file => file.state === 'uploading')) {
    return 'Waiting for files to finish uploading';
  }
  if (files.some(file => file.retryable)) {
    return 'Retry or remove the files that didn’t upload';
  }
  const bytes = files.reduce(
    (total, file) => (file.state === 'done' ? total + file.size : total),
    0,
  );
  if (bytes > MAX_CHAT_ATTACHMENTS_SIZE) {
    return `Attachments can add up to ${formatBytes(MAX_CHAT_ATTACHMENTS_SIZE)}`;
  }
  return null;
}

function createPreview(file: File) {
  return file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined;
}

function release(entry: DraftFile) {
  entry.controller?.abort();
  if (entry.preview) {
    URL.revokeObjectURL(entry.preview);
  }
}

export function usePromptFiles({
  maxFiles,
  maxFileSize,
  upload,
  announce,
}: PromptFileOptions & { announce: (message: string) => void }) {
  const [files, setFiles] = useState<DraftFile[]>([]);
  const draft = useRef(files);
  useEffect(
    () => () => {
      for (const entry of draft.current) {
        release(entry);
      }
    },
    [],
  );

  // Upload callbacks and user actions can both run before the next render.
  function replace(next: DraftFile[]) {
    draft.current = next;
    setFiles(next);
  }

  async function start(entry: DraftFile) {
    const { controller, file } = entry;
    if (!controller || !upload) {
      return;
    }
    const { signal } = controller;
    function update(change: Partial<DraftFile>) {
      const index = draft.current.findIndex(
        item => item.controller === controller,
      );
      if (index < 0 || signal.aborted) {
        return;
      }
      const item = draft.current[index];
      replace(draft.current.with(index, { ...item, ...change }));
    }

    const finished = { controller: undefined, progress: undefined };
    let progress = 0;
    try {
      const result = await upload(file, {
        signal,
        onProgress: next => {
          if (next !== progress && next < 100) {
            progress = next;
            update({ progress });
          }
        },
      });
      update({ ...finished, state: 'done', result });
    } catch (error) {
      update({
        ...finished,
        state: 'error',
        error: errorMessage(error, 'Upload failed'),
        retryable: true,
      });
    }
  }

  function add(incoming: File[], pasted?: string) {
    if (!incoming.length) {
      return;
    }
    const accepted: DraftFile[] = [];
    const rejected: DraftFile[] = [];
    const used = draft.current.filter(
      item => item.state !== 'error' || item.retryable,
    ).length;
    for (const file of incoming) {
      const base = {
        id: randomUuid(),
        file,
        name: file.name || 'Untitled',
        size: file.size,
      };
      let error: string | undefined;
      if (!isSupportedChatAttachmentType(file.type)) {
        error = 'This file type isn’t supported';
      } else if (file.size > maxFileSize) {
        error = `Larger than ${formatBytes(maxFileSize)}`;
      } else if (used + accepted.length >= maxFiles) {
        error = `You can attach up to ${maxFiles} files`;
      }
      if (error) {
        rejected.push({ ...base, state: 'error', error });
        announce(`${base.name} not added. ${error}.`);
        continue;
      }
      accepted.push({
        ...base,
        state: upload ? 'uploading' : 'done',
        controller: upload ? new AbortController() : undefined,
        progress: upload ? 0 : undefined,
        preview: createPreview(file),
        pasted:
          pasted === undefined
            ? undefined
            : { text: pasted, lines: countLines(pasted) },
      });
    }
    replace([...draft.current, ...accepted, ...rejected]);
    for (const entry of accepted) {
      void start(entry);
    }
    if (accepted.length) {
      announce(
        pasted !== undefined
          ? 'Long paste added as an attachment'
          : `${accepted.length} ${accepted.length === 1 ? 'file' : 'files'} attached`,
      );
    }
  }

  return {
    files,
    add,
    hasReady: files.some(file => file.state === 'done'),
    blockedReason: uploadError(files),

    remove(id: string) {
      const entry = draft.current.find(item => item.id === id);
      if (entry) {
        release(entry);
        replace(draft.current.filter(item => item !== entry));
      }
    },

    retry(id: string) {
      const index = draft.current.findIndex(item => item.id === id);
      const entry = draft.current[index];
      if (!entry?.retryable) {
        return;
      }
      const next: DraftFile = {
        ...entry,
        state: 'uploading',
        controller: new AbortController(),
        progress: 0,
        error: undefined,
        retryable: undefined,
      };
      replace(draft.current.with(index, next));
      void start(next);
    },

    take() {
      const sent: PromptFile[] = [];
      for (const entry of draft.current) {
        release(entry);
        if (entry.state === 'done') {
          sent.push({ ...entry, preview: undefined });
        }
      }
      replace([]);
      return sent;
    },

    restore(entries: PromptFile[]) {
      if (draft.current.length) {
        return false;
      }
      replace(
        entries.map(entry => ({
          ...entry,
          preview: createPreview(entry.file),
        })),
      );
      return true;
    },
  };
}
