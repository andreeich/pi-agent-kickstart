# Pi Setup

A portable, repository-friendly [Pi](https://github.com/badlogic/pi-mono) configuration with extensions, skills, prompts, themes, and safe defaults.

## Included

- `extensions/` — custom Pi extensions, including web tools and permission gating
- `skills/` — reusable workflows and coding guidance
- `prompts/` — reusable command prompts
- `themes/` — custom TUI themes
- `settings.json`, `models.json`, `keybindings.json` — Pi configuration
- `permissions.json` — configurable tool and path permissions

Credentials, OAuth tokens, sessions, caches, logs, and local overrides are intentionally excluded.

## Use

Copy or link the configuration files into your Pi config directory, then install dependencies:

```sh
npm install
```

Set provider credentials through environment variables or Pi's local `auth.json`; never commit them. Adjust `models.json`, `mcp.json`, and `permissions.json` for your environment.

## Development

```sh
npm test
npm run check
npm run format:check
```
