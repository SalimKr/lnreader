# Book source packages

The personal APK reads this directory on SalimKr/lnreader's `personal-apk` branch. The separate Android preview reads `feature/book-sources`. In **Books → Manage book sources**, refresh the list and install individual packages. Refreshing the list leaves installed versions unchanged. The device keeps the active package and one previous version so you can switch versions offline. Removing a catalog keeps downloaded files and queued editions.

## Publish an update

1. Edit the relevant JSON file. Keep its ID and increment its integer version. For a new public OPDS 1.2 catalog, copy `unglue.json`, choose a unique lowercase ID and match the filename to the ID. Use an anonymous HTTPS feed without credentials. Check a real EPUB acquisition link and the feed’s usage conditions.
2. Run `node scripts/books/index.cjs` and `node scripts/books/index.cjs --check`. Run `pnpm test --selectProjects rn --runInBand --testPathPatterns="services/books/|services/bookPreview/"`.
3. Publish the descriptor and generated index together on `feature/book-sources`. Refresh the list on a preview device, install the version and test rollback when a previous version exists.
4. Promote the tested descriptor to `personal-apk`. Regenerate and verify the index there so it lists only stable packages. Publish both files together. Use `[skip ci]` only for package-only updates that need no APK changes.

The fork is the trusted publisher. SHA-256 checks detect inconsistent files and stale caches. They do not independently authenticate the publisher. The app computes the digest over UTF-8 JSON with CRLF normalized to LF and outer whitespace trimmed. It rejects invalid or incompatible packages and refuses automatic downgrades.

The host controls all authenticated Z-Library requests. A package can change supported field mappings and pagination settings. New protocols, authentication flows, trusted login hosts, or file formats require host support. Catalog packages contain data only and have no access to sign-in cookies.
