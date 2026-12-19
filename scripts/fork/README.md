# Keeping the translation PR and personal APK separate

[PR #1860](https://github.com/lnreader/lnreader/pull/1860) follows `SalimKr:translation`.
A push to this branch updates the existing review. The fork's homepage lives on
`master`. Push `personal-apk` to build and publish the signed APK.

## Routine updates

Bring upstream changes into `translation` first. Test that branch, then merge it
into `personal-apk` when publishing. Keep APK-only work on `personal-apk` and
merge in one direction. Check the run and release after each personal push.
The remaining instructions document the original transition for recovery.

## Rehearse the split

From the repository root on the combined branch, run the following commands.
Choose a fresh output directory outside the checkout.

```sh
git fetch upstream master
git merge-tree --write-tree --name-only HEAD upstream/master
node scripts/fork/prepare-upstream.cjs ../lnreader-pr-review
```

The helper reads committed HEAD by default. For a reviewed, uncommitted snapshot
based on HEAD, a second argument may specify a Git tree ID. The helper never
stages files in the working index, checks out a branch, commits, or publishes.
It uses a temporary index and verifies the proposed trees by applying the patches.
If application fails, resolve the upstream overlap before preparing a fresh set.

Read `review.json` and inspect the included and excluded files. In particular,
changes in updater screens, project build settings, localization and workflows
can mix shared and personal work. Review any new changes to those paths manually.
The patches are alternatives with different starting trees.

| File                      | Starting tree                  | Result                                                          |
| ------------------------- | ------------------------------ | --------------------------------------------------------------- |
| `upstream.patch`          | Recorded upstream master       | Full feature diff for review                                    |
| `clean-translation.patch` | Exact combined source snapshot | Same feature work with upstream updater and build settings      |
| `personal-apk.patch`      | Clean translation tree         | Personal settings and release workflow targeting `personal-apk` |
| `restore-personal.patch`  | Clean translation tree         | Exact combined source with the original trigger                 |

## One-time transition after review

1. Preserve the combined source in a local backup branch or checkpoint.
   Confirm that its tree matches `source` in the report. Include all the new
   feature modules. Keep unrelated files out of the snapshot.
2. Prepare the clean tree on a local branch descending from the PR head.
   Use `git apply --check` before applying the cleanup patch. Verify the tree
   against `clean`, run the checks, and record a normal follow-up commit.
3. Base `personal-apk` on that clean commit and apply only `personal-apk.patch`.
   Verify the tree against `release`. The release keeps the workflow path,
   version formula, signing configuration, package ID and download filename.
4. Verify a successful release on the personal branch before switching the PR
   branch to its clean commit. Check the version code exceeds the installed
   version, the signing certificate matches, and the permanent link works.
   Update the homepage badge's branch parameter on the fork's `master`.
   Keep both updates fast-forward and recheck the remote PR head first.
