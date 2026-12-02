import { cleanContent, type Guild, type GuildMember, type GuildTextBasedChannel } from "discord.js";
import { client } from "./client.js";

const USER_MENTION = /<@!?(\d{17,20})>/g;
// Private-use characters that cleanContent leaves alone, so user mentions survive it
const HOLD_OPEN = "\uE000";
const HOLD_CLOSE = "\uE001";
const HELD = new RegExp(`${HOLD_OPEN}(\\d+)${HOLD_CLOSE}`, "g");
const NAME_START = /(?<![\p{L}\p{N}_<])@(?=[\p{L}\p{N}_.])/gu;
const NAME_END = /^(?:$|[^\p{L}\p{N}_])/u;
const MISS_TTL_MS = 60 * 60 * 1000;

const misses = new Map<string, number>();

// cleanContent that keeps people's mentions as "<@id>". The bot's own ping becomes plain text,
// otherwise it would keep mentioning itself.
export function loggedContent(content: string, channel: GuildTextBasedChannel): string {
	const held = content.replace(USER_MENTION, (whole, id: string) =>
		id === client.user!.id ? whole : `${HOLD_OPEN}${id}${HOLD_CLOSE}`,
	);
	return cleanContent(held, channel).replace(HELD, "<@$1>");
}

function namesOf(member: GuildMember): string[] {
	const names = [member.nickname, member.user.globalName, member.user.username, member.displayName];
	return [...new Set(names.filter((n): n is string => !!n).map(n => n.toLowerCase()))];
}

function matchName(members: Iterable<GuildMember>, rest: string): { member: GuildMember; length: number } | null {
	const lower = rest.toLowerCase();
	let best: { member: GuildMember; length: number } | null = null;
	for (const member of members) {
		if (member.user.bot) continue;
		for (const name of namesOf(member)) {
			if (name.length <= (best?.length ?? 0) || !lower.startsWith(name)) continue;
			if (NAME_END.test(rest.slice(name.length))) best = { member, length: name.length };
		}
	}
	return best;
}

async function findMember(guild: Guild, rest: string) {
	const cached = matchName(guild.members.cache.values(), rest);
	if (cached) return cached;

	const word = rest.split(/\s/)[0].toLowerCase();
	const key = `${guild.id}|${word}`;
	if ((misses.get(key) ?? 0) > Date.now()) return null;
	// Without the GuildMembers intent the cache only has people seen recently, so ask Discord
	const found = await guild.members.search({ query: word, limit: 10 }).catch(() => null);
	const match = found ? matchName(found.values(), rest) : null;
	if (!match) misses.set(key, Date.now() + MISS_TTL_MS);
	return match;
}

async function isMember(guild: Guild, id: string) {
	if (guild.members.cache.has(id)) return true;
	const key = `${guild.id}|<${id}>`;
	if ((misses.get(key) ?? 0) > Date.now()) return false;
	const member = await guild.members.fetch(id).catch(() => null);
	if (!member) misses.set(key, Date.now() + MISS_TTL_MS);
	return !!member;
}

async function plainName(guild: Guild, id: string) {
	const member = guild.members.cache.get(id);
	if (member) return member.displayName;
	const user = client.users.cache.get(id) ?? (await client.users.fetch(id).catch(() => null));
	return user?.displayName ?? null;
}

// Old logs have mentions as "@Display Name", so they're matched to members. People who left become plain names.
// Callers send with allowedMentions off, so nobody gets pinged.
export async function resolveMentions(text: string, guild: Guild): Promise<string> {
	let out = "";
	let last = 0;
	for (const match of text.matchAll(NAME_START)) {
		const start = match.index + 1;
		if (start < last) continue;
		const found = await findMember(guild, text.slice(start));
		if (!found) continue;
		out += text.slice(last, match.index) + `<@${found.member.id}>`;
		last = start + found.length;
	}
	text = out + text.slice(last);

	const ids = new Set([...text.matchAll(USER_MENTION)].map(m => m[1]));
	for (const id of ids) {
		if (await isMember(guild, id)) continue;
		const name = await plainName(guild, id);
		text = text.replace(new RegExp(`<@!?${id}>`, "g"), name ? `@${name}` : "");
	}
	return text;
}

// Mentions can't be drawn on images
export async function mentionsToNames(text: string, guild: Guild): Promise<string> {
	const ids = new Set([...text.matchAll(USER_MENTION)].map(m => m[1]));
	for (const id of ids) {
		const name = await plainName(guild, id);
		text = text.replace(new RegExp(`<@!?${id}>`, "g"), name ? `@${name}` : "");
	}
	return text.replace(/[ \t]{2,}/g, " ").trim();
}
