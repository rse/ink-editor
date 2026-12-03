
ChangeLog
=========

0.9.2 (2026-12-03)
------------------

- BUGFIX: use `.js` extensions on all relative imports, so the emitted
  type declarations resolve under the `nodenext` module resolution, too

0.9.1 (2026-12-03)
------------------

- BUGFIX: drop the leading `./` from the `bin` path in `package.json`,
  so NPM accepts the `ink-editor` executable entry on publishing

0.9.0 (2026-12-03)
------------------

(first rough cut of editor application and library)

