import type { GuildTextBasedChannel, Message } from "discord.js";
import type { ChannelContext } from "./context.js";
import { logError } from "./logger.js";
import { getCorpus } from "./markov.js";
import { choice, topEmojis } from "./storage.js";
import { isTopicWord, normalize, tokenize } from "./text.js";

const FALLBACK_EMOJIS = ["😂", "💀", "🗿", "🤡", "👍", "😭", "🤔"];
const TOP_EMOJIS = 20;
const CORRECTION_DELAY_MS = [1500, 5000];

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// The emoji people on this server react with most, picked by how often they use it
function pickEmoji(guildId: string): string {
	const top = topEmojis(guildId, TOP_EMOJIS);
	let r = Math.random() * top.reduce((sum, e) => sum + e.count, 0);
	for (const e of top) if ((r -= e.count) < 0) return e.emoji;
	return choice(FALLBACK_EMOJIS);
}

export async function reactWithEmoji(message: Message<true>) {
	// A custom emoji may be gone or belong to a server the bot isn't in
	await message.react(pickEmoji(message.guildId)).catch(() => message.react(choice(FALLBACK_EMOJIS)).catch(() => {}));
}

// Sometimes the bot "fixes a typo" right after speaking: "*<some word from the chat>"
export function correctLater(channel: GuildTextBasedChannel, ctx: ChannelContext, text: string) {
	if (!tokenize(text).some(t => isTopicWord(normalize(t)))) return;
	const [min, max] = CORRECTION_DELAY_MS;
	void (async () => {
		await sleep(min + Math.random() * (max - min));
		const word = (await getCorpus(ctx.guildId, ctx.scope)).randomWord();
		if (word) await channel.send({ content: `*${word}`, allowedMentions: { parse: [] } });
	})().catch(e => logError("correction failed", e));
}
