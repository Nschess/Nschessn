# NsChess workspace identity

This repository is **NsChess**, rooted at `C:\Users\palo\Desktop\Nschessn`. TEKA is an independent site at `C:\Users\palo\Desktop\TEKA`; do not edit, build, test, or package TEKA from this repository.

Before any automated development, test, build, or release command, run the project guard from this directory with the intended output area:

```powershell
node scripts/workspace-guard.cjs --project nschess --output .
```

Use `--output dist` before the static build and `--output e2e-artifacts` before browser tests. Release archives must go under `releases`. If the guard rejects the project, current directory, Git root, markers, or output path, stop and switch to the correct project workspace. Do not bypass the guard or write through a path that resolves outside this repository.

The guard resolves existing paths and checks symlink/junction destinations. NsChess's static build writes only to its own `dist` directory.

## Workspace and privacy boundary

All development and testing must stay inside this NsChess workspace and its
authorized isolated execution environment.

- Never use Computer Use, desktop automation, or personal browser/application
  control. Do not access the user's screen, mouse, keyboard, or desktop.
- Never access files outside this workspace, install system software, modify
  Windows settings, or request administrator privileges.
- Use workspace-contained tooling and automated tests only. An already
  available headless browser may be used for isolated local testing.
- Generate any visual evidence internally; do not capture the user's desktop.
- Use only free tooling and preserve the project's existing security and
  privacy restrictions.

If a task cannot be completed within these boundaries, report the limitation
and choose the safest workspace-contained alternative. These requirements
apply to every future Codex session working on NsChess.
