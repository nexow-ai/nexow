@AGENTS.md

Architecture reference: docs/architecture.md (Nuxt 4 SPA on Cloudflare Workers, Supabase backend).

## Workflow rules (every session, including background jobs)

- Follow everything in AGENTS.md, always.
- Never reference Claude or AI agents anywhere in git history or pull requests: no `Co-Authored-By: Claude`, no "🤖 Generated with Claude Code" footers, no agent mentions in commit messages, PR titles, or PR bodies.
- Never open a pull request unless the user explicitly asks for one. When a branch is ready, ask what to do with it (usually merge it into the branch the user designates, e.g. the current feature branch).
