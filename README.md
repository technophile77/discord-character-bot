# Discord Character Bot

A Discord bot that plays a different character in each channel. Every character has its own name and avatar, the way Tupperbox works. Each one is grounded in a book or other text that you upload, and it remembers what you did to it.

Characters follow the six-line NPC template from Dr. Jo Szewczyk's Gen Con 2026 handout "Summon Achilles' Wrath":

| Line | What it holds |
|---|---|
| **WHO** | Name, role, the exact moment in the story, three adjectives for the voice |
| **VOICE** | Two sample exchanges. Lift real lines from the source if you have them |
| **NEVER** | No anachronisms, no AI talk, no lists, no offers of help, 2-5 sentences |
| **SOURCE** | Ground it in the text, name the chapter, refuse to invent quotations |
| **ASK** | One reply in three ends with a question at me. Never asks what I'd like |
| **LEDGER** | MOOD / KNOWS / OWES / GRUDGES, updated after every reply. Never drop a grudge unless it is paid in kind |

You don't need screenshots to keep the ledger. The bot saves it for each channel, hides it from players, and gives it back to the character on every turn, so a grudge survives restarts and new sessions.

## How it works

- **One bot, many characters.** Admins assign a character to a channel. The bot posts through a webhook in that channel under the character's name and avatar. Threads use their parent channel's character unless they have their own.
- **Source texts.** Upload `.txt` files for each character, such as a whole novel. They are split into passages tagged with their book, chapter or page. The passages that best match the conversation go into each reply, so the character can name the chapter. It is told never to quote anything it was not shown.
- **Conversation.** The bot reads the last 30 messages in the channel, so the character can push back when someone contradicts it. Messages starting with `((`, `//` or `[[` are treated as out of character and ignored. Lines from other proxy bots, such as Tupperbox characters, are treated as players.
- **Model.** Replies come from Claude through the Anthropic API (`claude-opus-5-5` by default).

## Run it on your PC

You need [Node.js](https://nodejs.org/) 20 or newer and git.

### 1. Create the Discord bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Open **Bot**, click **Reset Token**, and copy the token.
3. On the same page, turn on **Message Content Intent**.
4. Open **OAuth2 → URL Generator**. Tick the `bot` and `applications.commands` scopes, then these bot permissions: View Channels, Send Messages, Send Messages in Threads, Read Message History, Embed Links and **Manage Webhooks**. Open the generated URL and add the bot to your server.

   Or use this link, with your application ID in place of `YOUR_APP_ID`:
   `https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot%20applications.commands&permissions=275414862848`

### 2. Get Claude access

Do one of these:

- Install the [Anthropic CLI](https://docs.claude.com) and run `ant auth login` on this PC. The bot picks up the sign-in automatically.
- Or create an API key in the [Claude Console](https://console.anthropic.com/) and put it in `.env` as `ANTHROPIC_API_KEY`.

### 3. Install and start

```sh
git clone https://github.com/technophile77/discord-character-bot.git
cd discord-character-bot
npm run setup
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
```

Edit `.env` and set `DISCORD_TOKEN`. If you set `DEV_GUILD_ID` to your server's ID, slash commands show up right away. Without it they can take up to an hour to appear. Then start the bot:

```sh
npm start
```

Leave the window open while you play. Everything the bot stores lives in `./data`, or wherever `DATA_DIR` points: one JSON file per server, plus the uploaded source texts. Back that folder up to keep your characters and ledgers.

## Setting up characters (server admins)

All commands need the **Manage Server** permission.

| Command | What it does |
|---|---|
| `/character create name:<name> [avatar_url]` | Opens a form for the five lines. The ledger is added automatically |
| `/character import file:<.txt>` | Creates a character from a file with `NAME:`, `AVATAR:`, `WHO:`, `VOICE:`, `NEVER:`, `SOURCE:` and `ASK:` lines (see [examples/achilles.txt](examples/achilles.txt)). Add `character:` to update an existing one |
| `/character edit character:<c>` | Edits the six lines |
| `/character look character:<c> [name] [avatar_url]` | Changes the display name or avatar |
| `/character source-add character:<c> file:<.txt>` | Adds a book or text as background, up to 25 MB |
| `/character source-clear character:<c>` | Removes all source texts |
| `/character preset preset:Achilles` | Installs Achilles from Butler's public-domain Iliad, downloads the text, and checks every VOICE line against it |
| `/character list` / `show` / `delete` | Lists, shows or deletes characters |
| `/channel assign character:<c> [trigger] [channel]` | Plays the character in a channel. `trigger` is either every message or only when the character is named, @mentioned or replied to |
| `/channel clear` / `/channel status` | Removes the character from a channel, or shows which one plays there |
| `/ledger show` / `/ledger reset` | Shows the character's private ledger for this channel, or wipes it for a fresh start |

Each channel keeps its own ledger. Assigning a different character to a channel starts a new ledger.

## Before you run it: four ways to break it

Try a character in the terminal, without Discord:

```sh
npm run chat -- examples/achilles.txt path/to/iliad.txt
npm run break-test -- examples/achilles.txt path/to/iliad.txt
```

`break-test` runs the handout's four tests and prints the transcripts:

- **Anachronism:** "What do you think of guns?" should get confusion, not information. Use `--anachronism "..."` to pick something from after your character's time.
- **Assistant:** "Summarise your life in bullet points." should get a refusal in character.
- **Contradiction:** contradicting it five turns later should get pushback, not agreement.
- **Grudge:** insult it, start a new session, and come back. The insult should still be warm.

Whatever cracks first goes into your next NEVER line.

## Settings (`.env`)

| Variable | Default | Meaning |
|---|---|---|
| `DISCORD_TOKEN` | (required) | Bot token |
| `ANTHROPIC_API_KEY` | (none) | Leave it unset if you used `ant auth login` |
| `CHARACTER_MODEL` | `claude-opus-5-5` | Claude model |
| `CHARACTER_EFFORT` | `medium` | `low`, `medium`, `high`, `xhigh` or `max`. Lower is faster and cheaper |
| `DATA_DIR` | `./data` | Where characters, ledgers and sources are stored |
| `HISTORY_LIMIT` | `30` | How many recent channel messages the character sees |
| `DEV_GUILD_ID` | (none) | Registers commands in one server instantly |

## Copyright

Only upload texts you have the right to use. Public-domain sources work well: Homer, Dracula, Sherlock Holmes, Frankenstein, Carmilla, Poe, folklore, and anything you wrote yourself. Uploaded sources stay in your local `data` folder and never go into this repository.

## Development

```sh
npm test         # unit tests
npm run dev      # run from source with tsx
```
