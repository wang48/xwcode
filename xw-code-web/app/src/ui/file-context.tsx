import { createContext, useContext, type ReactNode } from 'react'
import type { RemoteClient } from '../lib/types.js'

export interface FileContextValue {
  client?: RemoteClient
  sessionId?: string
  workspacePath?: string
  cwd?: string
}

export const FileContext = createContext<FileContextValue>({})

export function useFileContext(): FileContextValue {
  return useContext(FileContext)
}

export function FileContextProvider({
  value,
  children,
}: {
  value: FileContextValue
  children: ReactNode
}) {
  return <FileContext.Provider value={value}>{children}</FileContext.Provider>
}

export interface FilePreviewContextValue {
  openPreview: (path: string, imageUrl?: string) => void
}

export const FilePreviewContext = createContext<FilePreviewContextValue>({
  openPreview: () => undefined,
})

export function useFilePreview(): FilePreviewContextValue {
  return useContext(FilePreviewContext)
}
