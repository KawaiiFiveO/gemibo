# Gemibo

![gemibo](img/gemibo.png)

Gemibo mod for Claude Code. Status line with usage display included.

## Screenshots

![preview](img/preview.png)

## Installation

To install Gemibo from the marketplace:

```
/plugin install gemibo --marketplace KawaiiFiveO/gemibo
```

To load the mod for one session:

```
claude --plugin-dir /path/to/gemibo
```

To load it in every session, add the mod folder to the `env` block of `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "/path/to/gemibo"
  },
  ...
}
```
