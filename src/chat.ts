import type { Message } from "discord.js";
import { client } from "./client.js";
import { historyRunning, storeBotPhrase } from "./collector.js";
import { generateText, hasEnoughFrom, quiet, randomMedia, type Payload } from "./content.js";
import type { ChannelContext } from "./context.js";
import { tokenize } from "./markov.js";
import { resolveEmojis } from "./emoji.js";
import { loggedContent, resolveMentions } from "./mentions.js";
import { getSettings } from "./settings.js";
import { correctLater, reactWithEmoji } from "./fun.js";
import { isInsult, signature } from "./text.js";

const NAME_CHANCE_MULTIPLIER = 3;
// Someone talked to the bot this recently: it's a conversation, keep it going
const CONVERSATION_MS = 3 * 60 * 1000;
const CONVERSATION_MULTIPLIER = 2;
const MIN_IGNORED_MULTIPLIER = 0.1;
// Being ignored is forgotten after this long, so a quiet chat doesn't silence the bot forever
const IGNORE_FORGET_MS = 60 * 60 * 1000;
const RECENT_PHRASES = 20;
// Phrases sent lately, to learn the ones people react to
const SENT_MEMORY = 200;
const THREAD_SIZE = 6;
// Older messages are a different conversation already
const THREAD_MS = 10 * 60 * 1000;
// Two people in a row sent the same short message ("+", "F", "ахах"): the bot may join in
const WAVE_MAX_LENGTH = 20;
const WAVE_MS = 2 * 60 * 1000;

const timeoutUntil = new Map<string, number>();

interface Engagement {
	lastBotMessage: string | null;
	// Before emoji and mention resolution; null if it was a link or a file
	lastBotText: string | null;
	lastBotAt: number;
	// Someone answered, pinged or reacted after the bot's last message
	answered: boolean;
	// Bot messages in a row that nobody reacted to
	ignoredStreak: number;
	lastEngagedAt: number;
	recent: string[];
	// People's messages in the channel, oldest first
	thread: { text: string; at: number; authorId: string }[];
	// Signature of the last wave the bot joined, so it joins each one once
	lastWave: string | null;
}

const engagement = new Map<string, Engagement>();
const sentPhrases = new Map<string, { text: string; ctx: ChannelContext; at: number }>();

// Someone reacted to a phrase of the bot or answered it: it was good, so it goes to the corpus
export function rememberHit(messageId: string) {
	const phrase = sentPhrases.get(messageId);
	if (!phrase) return;
	sentPhrases.delete(messageId);
	storeBotPhrase(phrase.ctx, messageId, phrase.text, phrase.at);
}

function stateOf(channelId: string): Engagement {
	let state = engagement.get(channelId);
	if (!state) {
		state = {
			lastBotMessage: null,
			lastBotText: null,
			lastBotAt: 0,
			answered: false,
			ignoredStreak: 0,
			lastEngagedAt: 0,
			recent: [],
			thread: [],
			lastWave: null,
		};
		engagement.set(channelId, state);
	}
	return state;
}

export function noteEngagement(channelId: string) {
	const state = stateOf(channelId);
	state.answered = true;
	state.ignoredStreak = 0;
	state.lastEngagedAt = Date.now();
}

export function isLastBotMessage(channelId: string, messageId: string) {
	return engagement.get(channelId)?.lastBotMessage === messageId;
}

// Ignored twice in a row: half the chance, three times: a quarter, and so on.
// Right after someone talked to the bot the chance is doubled.
function chanceMultiplier(channelId: string) {
	const state = stateOf(channelId);
	if (Date.now() - state.lastBotAt > IGNORE_FORGET_MS) state.ignoredStreak = 0;
	let multiplier = Math.max(MIN_IGNORED_MULTIPLIER, 0.5 ** Math.max(0, state.ignoredStreak - 1));
	if (Date.now() - state.lastEngagedAt < CONVERSATION_MS) multiplier *= CONVERSATION_MULTIPLIER;
	return multiplier;
}

// Earlier messages of the conversation, newest first, and everyone who wrote them or the current one.
// The current message is added after reading.
function takeThread(message: Message<true>, text: string) {
	const state = stateOf(message.channelId);
	const now = Date.now();
	const fresh = state.thread.filter(m => now - m.at < THREAD_MS);
	const thread = fresh.map(m => m.text).reverse();
	const people = [...new Set([...fresh.map(m => m.authorId), message.author.id])];
	if (text.trim()) state.thread.push({ text, at: now, authorId: message.author.id });
	if (state.thread.length > THREAD_SIZE) state.thread.shift();
	return { thread, people };
}

// The bot's phrase this message answers: the one it replies to, or the bot's last phrase if it was just said
async function answeredBotPhrase(message: Message<true>): Promise<string | null> {
	const state = stateOf(message.channelId);
	const refId = message.reference?.messageId;
	if (refId && message.mentions.repliedUser?.id === client.user!.id) {
		if (refId === state.lastBotMessage) return state.lastBotText;
		const ref = await message.fetchReference().catch(() => null);
		return ref?.cleanContent ?? null;
	}
	if (refId) return null;
	return Date.now() - state.lastBotAt < CONVERSATION_MS ? state.lastBotText : null;
}

function joinsWave(channelId: string, chance: number): boolean {
	const state = stateOf(channelId);
	const [prev, last] = state.thread.slice(-2);
	if (!prev || !last || prev.authorId === last.authorId || last.at - prev.at > WAVE_MS) return false;
	const sig = signature(last.text);
	if (!sig || sig.length > WAVE_MAX_LENGTH || sig !== signature(prev.text) || sig === state.lastWave) return false;
	state.lastWave = sig;
	return Math.random() * 100 < chance;
}

// A phrase in the style of someone from the chat, signed with their name
async function fakeQuote(ctx: ChannelContext, context: string, people: string[]): Promise<string | null> {
	for (const id of [...people].sort(() => Math.random() - 0.5).slice(0, 3)) {
		if (!(await hasEnoughFrom(ctx, id))) continue;
		const text = await generateText(ctx, { context, authorId: id, chat: true });
		if (text) return `"${text}" (c) <@${id}>`;
	}
	return null;
}

function avoidSet(channelId: string) {
	return new Set(stateOf(channelId).recent);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function typingDelay(text: string) {
	return Math.min(4000, 700 + text.length * 35) * (0.8 + Math.random() * 0.4);
}

async function send(message: Message<true>, ctx: ChannelContext, payload: Payload, asReply: boolean) {
	const original = payload.content;
	if (original) {
		const content = resolveEmojis(await resolveMentions(original, message.guild), message.channel);
		if (!content && !payload.files) return;
		payload = { ...payload, content };
	}
	await message.channel.sendTyping().catch(() => {});
	await sleep(typingDelay(payload.content ?? ""));
	const sent = asReply ? await message.reply(payload) : await message.channel.send(payload);

	const state = stateOf(message.channelId);
	if (state.lastBotMessage && !state.answered) state.ignoredStreak++;
	state.lastBotMessage = sent.id;
	state.lastBotText = original ?? null;
	state.lastBotAt = Date.now();
	state.answered = false;
	// The generator compares its own phrases, so the text before emoji resolution is remembered
	if (original) {
		state.recent.push(signature(original));
		if (state.recent.length > RECENT_PHRASES) state.recent.shift();
		if (!/https?:\/\//.test(original)) {
			sentPhrases.set(sent.id, { text: original, ctx, at: sent.createdTimestamp });
			if (sentPhrases.size > SENT_MEMORY) sentPhrases.delete(sentPhrases.keys().next().value!);
		}
	}
}

// Message text without the bot's ping if the message is addressed to the bot (ping or reply to it), otherwise null
export function getAddress(message: Message<true>): string | null {
	const botId = client.user!.id;
	if (!message.mentions.users.has(botId) && message.mentions.repliedUser?.id !== botId) return null;
	return loggedContent(message.content.replace(new RegExp(`<@!?${botId}>`, "g"), " "), message.channel).trim();
}

function mentionsBotName(message: Message<true>): boolean {
	const content = message.content.toLowerCase();
	const names = [client.user!.username, message.guild.members.me?.displayName]
		.filter((n): n is string => !!n && n.length >= 3)
		.map(n => n.toLowerCase());
	return names.some(n => content.includes(n));
}

// Mirror mode: with mirror% probability the bot answers a person with their own words.
// If the person has too few messages, it replies as usual.
async function mirrorTarget(message: Message<true>, ctx: ChannelContext): Promise<string | undefined> {
	if (Math.random() * 100 >= getSettings(ctx.guildId).mirror) return undefined;
	return (await hasEnoughFrom(ctx, message.author.id)) ? message.author.id : undefined;
}

export async function autoReply(message: Message<true>, ctx: ChannelContext) {
	const { thread, people } = takeThread(message, message.cleanContent);
	// The corpus is incomplete while log_history runs, so stay quiet
	if (historyRunning.has(ctx.guildId)) return;
	const settings = getSettings(ctx.guildId);
	if (joinsWave(ctx.channelId, settings.waveChance)) {
		timeoutUntil.set(ctx.guildId, Date.now() + settings.timeout * 1000);
		return send(message, ctx, { content: message.content, ...quiet }, false);
	}
	if ((timeoutUntil.get(ctx.guildId) ?? 0) > Date.now()) return;
	let chance = settings.chance * chanceMultiplier(ctx.channelId);
	if (mentionsBotName(message)) chance *= NAME_CHANCE_MULTIPLIER;
	if (Math.random() * 100 >= chance) return;
	timeoutUntil.set(ctx.guildId, Date.now() + settings.timeout * 1000);

	if (Math.random() * 100 < settings.reactChance) return reactWithEmoji(message);
	if (Math.random() * 100 < settings.mediaChance) {
		const media = await randomMedia(ctx);
		if (media) return send(message, ctx, media, false);
	}
	if (Math.random() * 100 < settings.quoteChance) {
		const quote = await fakeQuote(ctx, message.cleanContent, people);
		if (quote) return send(message, ctx, { content: quote, ...quiet }, false);
	}

	const text = await generateText(ctx, {
		context: message.cleanContent,
		thread,
		people,
		chat: true,
		allowSecondSentence: true,
		authorId: await mirrorTarget(message, ctx),
		dialogue: true,
		avoid: avoidSet(ctx.channelId),
	});
	if (!text) return;
	await send(message, ctx, { content: text, ...quiet }, false);
	if (Math.random() * 100 < settings.typoChance) correctLater(message.channel, ctx, text);
}

// "No, you": half the time the insult goes back as is, otherwise the answer is made of the person's own words
async function noYou(message: Message<true>, ctx: ChannelContext, context: string) {
	const own = Math.random() < 0.5 && (await hasEnoughFrom(ctx, message.author.id));
	const text = own ? await generateText(ctx, { context, authorId: message.author.id, chat: true }) : null;
	await send(message, ctx, { content: text ?? context, ...quiet }, true);
}

export async function directReply(message: Message<true>, ctx: ChannelContext, context: string) {
	noteEngagement(ctx.channelId);
	const { thread, people } = takeThread(message, context);
	const botPhrase = await answeredBotPhrase(message);
	// Its own phrase goes first, so the bot keeps the topic it brought up
	if (botPhrase) thread.unshift(botPhrase);
	if (isInsult(context)) return noYou(message, ctx, context);
	if (!tokenize(context).length && Math.random() * 100 < getSettings(ctx.guildId).mediaChance) {
		const media = await randomMedia(ctx);
		if (media) return send(message, ctx, media, true);
	}
	const text = await generateText(ctx, {
		context,
		thread,
		people,
		chat: true,
		allowSecondSentence: true,
		authorId: await mirrorTarget(message, ctx),
		dialogue: true,
		avoid: avoidSet(ctx.channelId),
	});
	if (text) await send(message, ctx, { content: text, ...quiet }, true);
}
