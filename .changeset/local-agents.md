---
"@diatomic-app/design": minor
"@diatomic-app/cli": minor
---

The preview's chat works with the coding agents you already have. `diatomic preview` finds Claude Code, Codex, Antigravity, OpenCode, Gemini CLI, Pi (with `pi-acp`) and Grok Build on your computer and sends prompts to the one you pick, using that agent's own sign-in, with Diatomic's tools connected. A menu in the side panel chooses the agent, model and effort. You can stop a turn, and undo the files it changed in a git project. With no agent installed, the chat uses your saved API key. From the preview an agent can read and change files in the project; other commands follow the agent's own rules, and what it would have asked about is refused unless you start with `--yolo`. `diatomic status` lists the agents it found.
