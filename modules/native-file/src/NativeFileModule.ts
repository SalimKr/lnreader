import { requireNativeModule } from 'expo-modules-core';

export type ReadDirResult = {
  name: string;
  path: string;
  isDirectory: boolean;
};

export type DirectorySelection = {
  uri: string;
  name: string;
};

export type FileCopyResult = {
  uri: string;
  size: number;
};

type NativeFileModule = {
  opdsPage?(address: string): Promise<{ url: string; body: string }>;
  transferBook?(
    key: string,
    source: string,
    reference: string,
    format: string,
  ): Promise<string>;
  interruptBook?(key: string, discard: boolean): Promise<void>;
  addListener?(
    event: 'BookTransferProgress',
    listener: (data: { key: string; bytes: number; total: number }) => void,
  ): { remove(): void };
  preserveEpub?(uri: string): Promise<string>;
  preserveDocument?(uri: string, format: string): Promise<string>;
  preparePdf?(
    path: string,
    output: string,
  ): Promise<{
    title: string;
    author: string;
    pages: number;
    images: number[];
  }>;
  translateDescription?(text: string, target: string): Promise<string>;
  bookPreview?(path: string, fields: Record<string, string>): Promise<string>;
  DocumentDirectoryPath: string;
  ExternalDirectoryPath: string;
  ExternalCachesDirectoryPath: string;
  createDocument(filename: string, mimeType: string): Promise<string>;
  pickDocument(mimeType: string): Promise<string>;
  pickDirectory(): Promise<DirectorySelection>;
  writeFile(path: string, content: string): Promise<void>;
  readFile(path: string): Promise<string>;
  fileSize(path: string): Promise<number>;
  copyFile(filepath: string, destPath: string): Promise<void>;
  copyFileToDirectory(
    sourcePath: string,
    directoryUri: string,
    fileName: string,
    mimeType: string,
    replace: boolean,
  ): Promise<FileCopyResult>;
  moveFile(filepath: string, destPath: string): Promise<void>;
  exists(filepath: string): Promise<boolean>;
  mkdir(filepath: string): Promise<void>;
  unlink(filepath: string): Promise<void>;
  readDir(directory: string): Promise<ReadDirResult[]>;
  downloadFile(
    url: string,
    destPath: string,
    method: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<void>;
};

export default requireNativeModule<NativeFileModule>('NativeFile');
