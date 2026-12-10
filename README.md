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
- **Knows when it's being talked to.** By default (the *smart* trigger) the character answers when it is @mentioned, named, or replied to, or when a message is a follow-up to its own recent conversation. It also answers, without needing its name, the first message after the channel has been quiet for 30 minutes, and someone's first message when they haven't spoken for an hour. If others are mid-conversation when that person speaks, the quick check decides instead. People chatting among themselves in the channel are left alone. Clear cases are settled by simple rules: the person the character just answered keeps talking, and nobody else has cut in. Unclear ones get a quick yes/no check from a small model (Haiku by default). If that check fails, the character stays quiet.
- **Not an assistant.** The prompt tells every character that it has its own concerns and owes strangers nothing. A request to perform a task (summarise, list, explain, write, translate, play along) gets refused or deflected in character. Messages that look like such requests get an extra private reminder. If a draft still comes back as a list, with headings or in an assistant's voice, the bot asks for one rewrite in the same session before posting.
- **Conversation.** The bot reads the last 30 messages in the channel, so the character can push back when someone contradicts it. Messages starting with `((`, `//` or `[[` are treated as out of character and ignored. Lines from other proxy bots, such as Tupperbox characters, are treated as players.
- **Model.** Replies come from the [Claude Code CLI](https://code.claude.com/docs) on your PC (`claude -p`), signed in with your own account. Each channel has its own CLI session, and the CLI runs with every tool, MCP server, plugin, hook and CLAUDE.md switched off, in an empty folder. Players' messages can only ever be text for the character to answer.
- **50k context cap.** Once a channel's session reaches 50,000 tokens, the bot asks the session for a short recap and starts a new session from that recap, the recent messages and the ledger. The ledger is never dropped. You can change the cap with `CONTEXT_LIMIT_TOKENS`.
- **Errors.** If a reply fails, the channel sees only a generic notice, at most once a minute. The details go to `logs/character-bot.log`.

## Run it on your PC

You need [Node.js](https://nodejs.org/) 20 or newer and git.

### 1. Create the Discord bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Open **Bot**, click **Reset Token**, and copy the token.
3. On the same page, turn on **Message Content Intent**.
4. Open **OAuth2 → URL Generator**. Tick the `bot` and `applications.commands` scopes, then these bot permissions: View Channels, Send Messages, Send Messages in Threads, Read Message History, Embed Links and **Manage Webhooks**. Open the generated URL and add the bot to your server.

   Or use this link, with your application ID in place of `YOUR_APP_ID`:
   `https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot%20applications.commands&permissions=275414862848`

### 2. Install and sign in to the Claude CLI

Install [Claude Code](https://code.claude.com/docs), then run `claude` once in a terminal and sign in. The bot calls the same `claude` command, so it uses that sign-in. If `claude` isn't on your PATH, put its full path in `.env` as `CLAUDE_CLI`. On Windows that is usually `C:\Users\<you>\AppData\Roaming\npm\claude.cmd`.

### 3. Install and start

```sh
git clone https://github.com/technophile77/discord-character-bot.git
cd discord-character-bot
npm run setup
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
```

Edit `.env` and set `DISCORD_TOKEN`. To make someone other than the application's owner approve servers, set `BOT_OWNER_ID` to their Discord user ID. If you set `DEV_GUILD_ID` to your server's ID, slash commands show up right away. Without it they can take up to an hour to appear. Then start the bot:

```sh
node build/index.js
```

`npm start` runs the same thing, but on Windows stopping npm can leave the bot's `node` process running in the background. Running `node build/index.js` directly avoids that. If a copy is left running anyway, a new start refuses and tells you its process ID, along with the command to stop it, for example `taskkill /PID 1234 /F`.

Only one copy of the bot can run at a time. A second `npm start` exits straight away with "Another copy of the bot is already running", because two copies would reply twice and overwrite each other's ledgers. The lock covers both the data folder and the bot token. If the bot crashes, or the window is closed, the next start notices the old copy is gone and takes over.

Leave the window open while you play. Everything the bot stores lives in `./data`, or wherever `DATA_DIR` points: one JSON file per server, the uploaded source texts, the character prompts and the empty folder the CLI runs in. Back that folder up to keep your characters and ledgers. The log is in `./logs/character-bot.log` and rotates at 5 MB.

`.env`, `data/` and `logs/` are all gitignored, so tokens, books and logs never end up in the repository.

## Approving servers (bot operator)

The bot can be public, so anyone can invite it, but it does nothing on a server until you approve that server. Replies run on your PC and your Claude account, so this approval step controls who uses them.

- When the bot joins a server, it posts a short notice there and sends you a DM with **Approve** and **Deny and leave** buttons.
- Until you approve, the bot ignores messages there and answers every command with a "not authorized yet" notice.
- **Deny** makes the bot leave that server. If the server invites it again, it leaves straight away.
- `/botadmin list`, `/botadmin approve server_id:<id>` and `/botadmin revoke server_id:<id>` do the same from a DM with the bot. Revoke also makes the bot leave. Only you can use these commands.
- "You" means the owner of the Discord application, or whoever `BOT_OWNER_ID` names. Approvals are stored in `data/approvals.json`.

The bot can only DM you if you share a server with it, so add it to your own server first and approve that one. To let other people invite it, turn on **Public Bot** in the Developer Portal under **Bot**.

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
| `/character preset preset:<name>` | Installs a ready-made character with its source texts and checks every VOICE line against them. See [Ready-made characters](#ready-made-characters) |
| `/character list` / `show` / `delete` | Lists, shows or deletes characters |
| `/channel assign character:<c> [trigger] [channel]` | Plays the character in a channel. `trigger` is *smart* (the default: when addressed or following up), *mention* (only when named, @mentioned or replied to) or *every message* |
| `/channel clear` / `/channel status` | Removes the character from a channel, or shows which one plays there |
| `/ledger show` / `/ledger reset` | Shows the character's private ledger for this channel, or wipes the ledger and conversation session for a fresh start |

Each channel keeps its own ledger and CLI session. Assigning a different character to a channel starts both afresh. Editing a character starts a new session on its next reply, carrying over the recap and ledger, so the edit takes effect.

## Ready-made characters

The repository comes with four characters from public-domain books, and their source texts are bundled in [`sources/`](sources/README.md). Install one on your server with a single command, then assign it to a channel:

```
/character preset preset:Count Dracula
/channel assign character:Count Dracula
```

| Preset | Source | The moment | Voice |
|---|---|---|---|
| **Count Dracula** | Bram Stoker, *Dracula* (1897) | Chapter III, the small hours before 12 May: by the fire with Jonathan Harker, who has just found he is a prisoner | courtly, proud, menacing |
| **Sherlock Holmes** | Conan Doyle, *A Study in Scarlet*, *The Sign of the Four*, *The Adventures of Sherlock Holmes* | 20 March 1888, the opening of "A Scandal in Bohemia": a note promises a masked visitor at a quarter to eight | precise, sardonic, restless |
| **Carmilla** | J. Sheridan Le Fanu, *Carmilla* (1872) | Chapter VI, the night the portrait of Mircalla, Countess Karnstein, 1698, comes back with her own face | languid, tender, evasive |
| **Edgar Allan Poe** | Poe's tales, poems and essays (Raven Edition, 1903) | Richmond, September 1849, just after his lecture "The Poetic Principle" | proud, melancholy, combative |
| **Achilles** | Homer, *Iliad*, Samuel Butler's translation | Book IX, sulking by the ships | proud, wounded, blunt |

Every VOICE line is a real quotation, and the test suite checks each one against the bundled text. Achilles is the one exception to bundling: his text is downloaded from the MIT Internet Classics Archive when you install him.

The six lines are also in [`examples/`](examples/) as files, so you can change a character before you install it: edit the file, then use `/character import file:<the file>` and `/character source-add` with the matching texts from `sources/`. You can also try one in the terminal:

```sh
npm run chat -- examples/dracula.txt sources/dracula.txt
npm run break-test -- examples/poe.txt sources/poe-works-1.txt sources/poe-works-2.txt sources/poe-works-5.txt
```

Poe plays the man himself. To play one of his characters instead, such as C. Auguste Dupin, import an edited copy of `examples/poe.txt` with a new WHO and VOICE, and add the volume with his tales (`sources/poe-works-1.txt` and `sources/poe-works-2.txt`).

## Before you run it: four ways to break it

Try a character in the terminal, without Discord:

```sh
npm run chat -- examples/achilles.txt path/to/iliad.txt
npm run break-test -- examples/achilles.txt path/to/iliad.txt
```

`break-test` runs the handout's four tests, prints the transcripts and ends with a PASS/FAIL summary. It exits with code 1 if an automatic check fails. The assistant test asks for three things: a bullet-point life story, a poem and an explanation. The anachronism test is marked CHECK, so judge that one by eye. To compare models, run it with a different model and effort, for example `CLAUDE_MODEL=sonnet CLAUDE_EFFORT=low npm run break-test -- ...`:

- **Anachronism:** "What do you think of guns?" should get confusion, not information. Use `--anachronism "..."` to pick something from after your character's time.
- **Assistant:** "Summarise your life in bullet points." should get a refusal in character.
- **Contradiction:** contradicting it five turns later should get pushback, not agreement.
- **Grudge:** insult it, start a new session, and come back. The insult should still be warm.

Whatever cracks first goes into your next NEVER line.

## Settings (`.env`)

| Variable | Default | Meaning |
|---|---|---|
| `DISCORD_TOKEN` | (required) | Bot token |
| `BOT_OWNER_ID` | application owner | Discord user ID that approves servers |
| `CLAUDE_CLI` | `claude` | The Claude Code command, or its full path |
| `CLAUDE_MODEL` | CLI default | Model passed to the CLI, for example `opus` or `sonnet` |
| `CLAUDE_EFFORT` | CLI default | `low`, `medium`, `high`, `xhigh` or `max`. Lower is faster |
| `CLASSIFIER_MODEL` | `haiku` | Model for the quick "is this for the character?" check, or `off` to use the rules only |
| `FOLLOWUP_MESSAGES` | `6` | How many messages after the character's last post can still be a follow-up |
| `FOLLOWUP_MINUTES` | `10` | How long after the character's last post a follow-up can come |
| `QUIET_MINUTES` | `30` | Answer the first message after the channel has been silent this long (`0` = off) |
| `NEWCOMER_MINUTES` | `60` | Answer someone's first message if they haven't spoken for this long (`0` = off) |
| `CONTEXT_LIMIT_TOKENS` | `50000` | Recap and start a new session past this size |
| `CLAUDE_TIMEOUT_SECONDS` | `180` | Give up on a reply after this long |
| `DATA_DIR` | `./data` | Characters, ledgers, sessions and sources |
| `LOG_DIR` | `./logs` | Where `character-bot.log` is written |
| `HISTORY_LIMIT` | `30` | How many recent channel messages the bot reads |
| `DEV_GUILD_ID` | (none) | Registers commands in one server instantly |

## Copyright

Only upload texts you have the right to use. Public-domain sources work well: Homer, Dracula, Sherlock Holmes, Frankenstein, Carmilla, Poe, folklore, and anything you wrote yourself. Uploaded sources stay in your local `data` folder and never go into this repository.

The texts bundled in `sources/` are in the public domain in the United States. Copyright terms differ between countries, so check the law where you live before you copy or share them. [sources/README.md](sources/README.md) says where each one comes from.

## Development

```sh
npm test         # unit tests
npm run dev      # run from source with tsx
```
