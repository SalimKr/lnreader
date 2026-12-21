// IDs are opaque and scoped to a source. Search rows represent actual editions.
// Session data and temporary download links stay in the native host.
export interface BookReference {
  id: string;
}
export interface BookEdition extends BookReference {
  title: string;
  format: string;
  author?: string;
  language?: string;
  edition?: string;
  publisher?: string;
  year?: string;
  size?: string;
  cover?: string;
  description?: string;
  identifier?: string;
}

export interface BookSource<
  R extends BookReference,
  E extends BookEdition & R,
> {
  readonly id: string;
  readonly version: number;
  readonly formats: readonly string[];
  search(query: string, page?: number): Promise<E[]>;
  details(reference: R): Promise<E>;
  session?(): Promise<void>;
  /** Returns an app-private file, never a remote URL. */
  download(edition: E): Promise<string>;
}
