# Gemibo

![gemibo](img/gemibo.png)

Gemibo mod for Claude Code. Status line with usage display included.

## Screenshots

![preview](img/preview.png)

## Usage

Gemibo activates automatically with a random chance (default `20`), set in the options. You can also customize text colors and turn the status line on or off.

Gemibo can be activated manually with `/gemibo`, or with phrases such as "gemibo, do x" or "make no mistakes".

## Cache refresh

Gemibo can keep the prompt cache warm while a session is idle, by sending a short background request 10 minutes before the cache expires. Idle compaction is skipped until refreshes stop.

To enable for one session:

```
/gemibo cache on
```

To enable for every session, turn on Gemibo cache refresh in the options. Refreshes stop after 4 in a row with no new prompt; limit is set in the options.

## Lines of code

To count lines of code in the git repo, by language:

```
/loc
```

Only tracked files are counted; blank lines and comments are left out. Requires Python 3.10 or later.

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
