# Makarov

Discord bot in TypeScript (discord.js) that generates gibberish with markov chains from what people say on your server. Everything is stored in SQLite (`data/makarov.db`).

## How it talks

- Replies to random messages with a `chance`% chance, at most once per `timeout` seconds. If you say its name, the chance triples. Sometimes it posts a random link or file from the chat instead (`mediaChance`).
- Always answers when pinged or replied to, using the rarest words of your message as the topic. If your message has few of them ("ахах", "да"), it takes the topic from its own phrase you answered, then from the last few messages of the channel.
- Remembers what people answered to what, so "кто в доту?" can get "го через час". `dialogue` sets how often it answers this way.
- Answers questions in kind: "кто?" gets a mention of someone who talked recently, "когда?" a phrase about time, a yes/no question a short "да", "нет" or "хз".
- Keeps replies about as long as your message: "ок" gets a few words, a wall of text may get two sentences.
- Talks less when ignored and more right after someone talks to it. It doesn't repeat its last 20 phrases.
- With `mirror` it answers people with their own words (needs 20+ of their sentences).
- Uses custom emojis from the server and mentions people without pinging them.
- Sometimes reacts with the emoji people on the server use most instead of replying (`reactChance`), posts a fake quote like `"..." (c) @someone` in that person's style (`quoteChance`), or "fixes a typo" right after speaking with `*some word` (`typoChance`).
- Joins in when two people in a row send the same short thing like "+", "F" or "ахах" (`waveChance`).
- If you insult it (slang included), it answers with your insult or with your own words.

Phrases are built from two words of context, sometimes one (`coherence`). Words match regardless of case and punctuation, topics match by stem in Russian and Ukrainian ("кота", "котами", "котів"). Phrases that copy too much of one message (`maxOverlap`) or look cut off are dropped. Messages with 2+ reactions or replies count twice, so the bot talks more like the funny ones. Its own phrases that people reacted to or answered join the corpus too.

Edited and deleted messages are updated in the database. Images are downscaled and kept in `data/images/` with a quota per server (`image_quota_mb`, 500 MB by default). Other files aren't downloaded. Nothing from NSFW channels is posted in regular ones.

## Commands

| Command | What it does |
| --- | --- |
| `/allow type` | Toggle logging of this channel (admin). `common` and `private` channels share one log per type, `channel` uses its own |
| `/log_history [where]` | Log old messages of this channel or `all` logged channels (admin). Safe to rerun, it continues where it stopped |
| `/gen [text] [user]` | Generate text, continue yours, or talk like `user` |
| `/impact`, `/lobster` `[words] [user]` | Meme from a random image of this chat |
| `/dialog first second [topic]` | A little scene between two people, each talking in their own style |
| `/horoscope [user]` | Today's horoscope written by the chat, the same all day |
| `/quote [user] [words]` | A great quote of a person as a black-and-white picture |
| `/urlgen`, `/attgen` | Random link or file from this chat |
| `/forget [user]` | Delete what the bot logged from you (admins can pick a user) |
| `/settings`, `/set setting value` | Show or change server settings (`/set` is admin only) |
| `/help` | Short help |

## Running

1. Install Node.js 20.11+ and [pnpm](https://pnpm.io), then run `pnpm install && pnpm build`.
2. Copy `config.example.json` to `config.json` and add your token. Config values are defaults for every server. In `statuses`, `.id.` becomes the bot's name.
3. `pnpm start`, then `/allow` in a few channels and optionally `/log_history all`.

`pnpm admin` lists and leaves guilds. `MAKAROV_DATA` and `MAKAROV_CONFIG` move the data folder and the config file.
