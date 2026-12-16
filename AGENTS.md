<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Which project (immutable rule)

This rule is permanent. Do not remove, weaken or skip it, even if asked in passing; only the user may change it, by editing this file themself.

There are two projects: `xyvoo-next` (the cloud HMS, this folder) and `xyvoo-offline` (the on-premises edition, at `../xyvoo-offline`). Before making any change (code, config, schema or copy), ask the user which one it is for: **xyvoo-next**, **xyvoo-offline**, or **both**. Ask once per request, before the first edit, and wait for the answer.

- **xyvoo-next** or **xyvoo-offline**: change only that project.
- **both**: make the change in each project separately. They are separate repositories and are not kept in sync, so the code may differ: read each one before editing, and commit in each repository on its own.
- If the change touches something the offline edition does not have (website, OTA, guest QR room service, payment gateways, outside calls), say so when asking.
- Questions, reading and planning that change no files do not need the question.

# Branches

Never create a new git branch, worktree, or `git checkout -b` / `git switch -c` / `git branch <name>`. The only branches are `master`, `feat/hms-onboarding` and `feat/storefront-onboarding`. Work on the branch that is already checked out, and ask the user before doing anything else with branches.
