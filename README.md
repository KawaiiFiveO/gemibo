# Gemibo

![gemibo](img/gemibo.png)

Gemibo mod for Claude Code. Status line with usage display included.

## Screenshots

![preview](img/preview.png)

## Usage

Gemibo activates automatically with a random chance (default `20`), set in the options. You can also customize text colors and turn the status line on or off.

Gemibo can be activated manually with `/gemibo`, or with phrases such as "gemibo, do x" or "make no mistakes".

## Installation

To install Gemibo from the marketplace:

```
/plugin install gemibo --marketplace KawaiiFiveO/gemibo
```

To update, manage plugins with `/plugin` -> Installed -> gemibo -> Update now.

To load the mod locally for one session:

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
