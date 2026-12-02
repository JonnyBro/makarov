import {
	AttachmentBuilder,
	InteractionContextType,
	MessageFlags,
	PermissionFlagsBits,
	SlashCommandBuilder,
	type ChatInputCommandInteraction,
	type GuildTextBasedChannel,
	type Message,
} from "discord.js";
import { client } from "./client.js";
import { applyRemoval, historyRunning, logChannelHistory, type HistoryStats } from "./collector.js";
import { generateText, hasEnoughFrom, makeMeme, MIN_AUTHOR_SENTENCES, randomFile, randomUrl } from "./content.js";
import { contextFor, type ChannelContext } from "./context.js";
import { resolveEmojis, stripEmojis } from "./emoji.js";
import { genQuote } from "./images.js";
import { mentionsToNames, resolveMentions } from "./mentions.js";
import { logError } from "./logger.js";
import { getSettings, isSettingKey, setSetting, SETTINGS, type SettingKey } from "./settings.js";
import { forgetAuthor, getChannelType, guildChannels, setChannelType, type ChannelType } from "./storage.js";

type Interaction = ChatInputCommandInteraction<"cached">;

const NO_RIGHTS = "You have no rights, comrade. Ask an admin to do this command.";
const NOT_LOGGED = "This channel isn't logged. An admin can enable it with `/allow`.";
const PROGRESS_INTERVAL_MS = 30_000;
const noMentions = { allowedMentions: { parse: [] } } as const;
const ephemeral = MessageFlags.Ephemeral;

const HELP = [
	"Ping me or reply to my message and I'll answer using what was said in this chat. " +
		"I also reply to random messages sometimes.",
	"",
	"`/gen [text] [user]` - generate text, continuing yours if given, or in the style of `user`",
	"`/impact [words] [user]`, `/lobster [words] [user]` - meme from a random image of this chat",
	"`/dialog first second [topic]` - a little scene between two people",
	"`/horoscope [user]` - today's horoscope, `/quote [user] [words]` - a great quote as a picture",
	"`/urlgen`, `/attgen` - random link or file from this chat",
	"`/forget [user]` - delete everything I logged from you (admins can pick a user)",
	"`/settings` - this server's settings",
	"",
	"Admins: `/allow` to log this channel, `/log_history` to log old messages, `/set` to change settings.",
	"Channel types: **common** and **private** channels share logs within their type, " +
		"**channel** uses only its own logs.",
].join("\n");

const guildOnly = [InteractionContextType.Guild];
const admin = PermissionFlagsBits.Administrator;

export const commandData = [
	new SlashCommandBuilder()
		.setName("allow")
		.setDescription("Toggle logging of this channel")
		.addStringOption(o =>
			o
				.setName("type")
				.setDescription("Which logs this channel uses")
				.setRequired(true)
				.addChoices(
					{ name: "common: shared by all common channels", value: "common" },
					{ name: "private: shared by all private channels", value: "private" },
					{ name: "channel: only this channel", value: "channel" },
				),
		)
		.setDefaultMemberPermissions(admin)
		.setContexts(guildOnly),
	new SlashCommandBuilder()
		.setName("log_history")
		.setDescription("Log old messages (continues where it stopped last time)")
		.addStringOption(o =>
			o
				.setName("where")
				.setDescription("This channel or every logged channel of the server")
				.addChoices({ name: "this channel", value: "this" }, { name: "all logged channels", value: "all" }),
		)
		.setDefaultMemberPermissions(admin)
		.setContexts(guildOnly),
	new SlashCommandBuilder()
		.setName("gen")
		.setDescription("Generate text")
		.addStringOption(o => o.setName("text").setDescription("Beginning to continue"))
		.addUserOption(o => o.setName("user").setDescription("Talk like this person"))
		.setContexts(guildOnly),
	new SlashCommandBuilder()
		.setName("impact")
		.setDescription("Impact meme from a random image of this chat")
		.addStringOption(o => o.setName("words").setDescription("Topic of the caption"))
		.addUserOption(o => o.setName("user").setDescription("Captions in the style of this person"))
		.setContexts(guildOnly),
	new SlashCommandBuilder()
		.setName("lobster")
		.setDescription("Oldschool vk subtitled image from a random image of this chat")
		.addStringOption(o => o.setName("words").setDescription("Topic of the caption"))
		.addUserOption(o => o.setName("user").setDescription("Caption in the style of this person"))
		.setContexts(guildOnly),
	new SlashCommandBuilder()
		.setName("dialog")
		.setDescription("A little scene between two people of this chat")
		.addUserOption(o => o.setName("first").setDescription("Who starts").setRequired(true))
		.addUserOption(o => o.setName("second").setDescription("Who answers").setRequired(true))
		.addStringOption(o => o.setName("topic").setDescription("What they talk about"))
		.setContexts(guildOnly),
	new SlashCommandBuilder()
		.setName("horoscope")
		.setDescription("Today's horoscope, written by this chat")
		.addUserOption(o => o.setName("user").setDescription("For whom (you by default)"))
		.setContexts(guildOnly),
	new SlashCommandBuilder()
		.setName("quote")
		.setDescription("A great quote of a person from this chat, as a picture")
		.addUserOption(o => o.setName("user").setDescription("Whose quote (you by default)"))
		.addStringOption(o => o.setName("words").setDescription("Topic of the quote"))
		.setContexts(guildOnly),
	new SlashCommandBuilder().setName("urlgen").setDescription("Random link from this chat").setContexts(guildOnly),
	new SlashCommandBuilder().setName("attgen").setDescription("Random file from this chat").setContexts(guildOnly),
	new SlashCommandBuilder()
		.setName("forget")
		.setDescription("Delete everything the bot logged from you")
		.addUserOption(o => o.setName("user").setDescription("Someone else (admins only)"))
		.setContexts(guildOnly),
	new SlashCommandBuilder().setName("settings").setDescription("Show this server's settings").setContexts(guildOnly),
	new SlashCommandBuilder()
		.setName("set")
		.setDescription("Change a setting of this server")
		.addStringOption(o =>
			o
				.setName("setting")
				.setDescription("Setting")
				.setRequired(true)
				.addChoices(...Object.keys(SETTINGS).map(key => ({ name: key, value: key }))),
		)
		.addNumberOption(o => o.setName("value").setDescription("New value").setRequired(true))
		.setDefaultMemberPermissions(admin)
		.setContexts(guildOnly),
	new SlashCommandBuilder().setName("help").setDescription("What this bot does").setContexts(guildOnly),
].map(c => c.toJSON());

function isAdmin(i: Interaction) {
	return i.memberPermissions.has(admin);
}

async function requireContext(i: Interaction): Promise<ChannelContext | null> {
	const ctx = i.channel ? contextFor(i.channel) : null;
	if (!ctx) await i.reply({ content: NOT_LOGGED, flags: ephemeral });
	return ctx;
}

async function allow(i: Interaction) {
	if (!i.channel) return;
	const type = i.options.getString("type", true) as ChannelType;
	const current = getChannelType(i.guildId, i.channelId);
	if (current && current !== type) {
		await i.reply({
			content: `This channel is already **${current}**. Remove it from **${current}** first.`,
			flags: ephemeral,
		});
		return;
	}
	setChannelType(i.guildId, i.channelId, current ? null : type);
	await i.reply(current ? `Stopped logging this channel (**${type}**).` : `Now logging this channel as **${type}**.`);
}

async function historyTargets(i: Interaction): Promise<GuildTextBasedChannel[]> {
	if (i.options.getString("where") !== "all") return i.channel && contextFor(i.channel) ? [i.channel] : [];

	const channels: GuildTextBasedChannel[] = [];
	for (const row of guildChannels(i.guildId)) {
		const channel = await client.channels.fetch(row.channel_id).catch(() => null);
		if (channel?.isTextBased() && !channel.isDMBased() && channel.guildId === i.guildId) channels.push(channel);
	}
	return channels;
}

async function runHistory(channels: GuildTextBasedChannel[], status: Message) {
	const stats: HistoryStats = { messages: 0, attachments: 0 };
	const problems: string[] = [];
	let current = "";
	let lastUpdate = Date.now();

	const render = () =>
		`Logging history: ${current}\n${stats.messages} new messages, ${stats.attachments} attachments.`;
	const update = () => {
		if (Date.now() - lastUpdate < PROGRESS_INTERVAL_MS) return;
		lastUpdate = Date.now();
		status.edit({ content: render(), ...noMentions }).catch(() => {});
	};

	for (const [index, channel] of channels.entries()) {
		const ctx = contextFor(channel);
		if (!ctx) continue;
		const perms = channel.permissionsFor(client.user!);
		if (!perms?.has(["ViewChannel", "ReadMessageHistory"])) {
			problems.push(`<#${channel.id}>: no access to the history`);
			continue;
		}
		current = `<#${channel.id}> (${index + 1}/${channels.length})`;
		try {
			await logChannelHistory(channel, ctx, stats, update);
		} catch (e) {
			logError(`log_history failed in ${channel.id}`, e);
			problems.push(`<#${channel.id}>: ${e instanceof Error ? e.message : e}`);
		}
	}

	const summary = [
		`History logged from ${channels.length} channel(s): ` +
			`${stats.messages} new messages, ${stats.attachments} attachments.`,
		...problems.map(p => `⚠️ ${p}`),
	].join("\n");
	await status.edit({ content: summary, ...noMentions }).catch(() => {});
}

async function logHistory(i: Interaction) {
	if (!i.channel) return;
	if (historyRunning.has(i.guildId)) {
		await i.reply({ content: "History logging is already running on this server.", flags: ephemeral });
		return;
	}
	const channels = await historyTargets(i);
	if (!channels.length) {
		await i.reply({ content: NOT_LOGGED, flags: ephemeral });
		return;
	}

	await i.reply(
		`Logging history of ${channels.length} channel(s). Random replies are paused until it's done. ` +
			"Progress will be posted below.",
	);
	const status = await i.channel.send({ content: "Starting...", ...noMentions });
	historyRunning.add(i.guildId);
	runHistory(channels, status)
		.catch(e => logError("log_history crashed", e))
		.finally(() => historyRunning.delete(i.guildId));
}

interface StyleTarget {
	id: string;
	name: string;
}

function styleTarget(i: Interaction, option = "user"): StyleTarget | null {
	const user = i.options.getUser(option);
	if (!user) return null;
	return { id: user.id, name: i.options.getMember(option)?.displayName ?? user.displayName };
}

function selfTarget(i: Interaction): StyleTarget {
	return { id: i.user.id, name: i.member.displayName };
}

async function render(i: Interaction, text: string) {
	return i.channel ? resolveEmojis(await resolveMentions(text, i.guild), i.channel) : text;
}

// The reply is already deferred. false means there isn't enough material and the user has been told so
async function checkStyleTarget(i: Interaction, ctx: ChannelContext, target: StyleTarget | null) {
	if (!target || (await hasEnoughFrom(ctx, target.id))) return true;
	await i.editReply({
		content:
			`I don't know enough messages from **${target.name}** in this chat yet ` +
			`(need at least ${MIN_AUTHOR_SENTENCES} sentences).`,
		...noMentions,
	});
	return false;
}

async function gen(i: Interaction) {
	const ctx = await requireContext(i);
	if (!ctx) return;
	await i.deferReply();
	const target = styleTarget(i);
	if (!(await checkStyleTarget(i, ctx, target))) return;

	const generated = await generateText(ctx, {
		prefix: i.options.getString("text") ?? undefined,
		authorId: target?.id,
	});
	const text = generated && (await render(i, generated));
	if (!text) return void (await i.editReply("I have nothing to say yet."));
	await i.editReply({ content: target ? `**${target.name}**: ${text}` : text, ...noMentions });
}

async function meme(i: Interaction, kind: "impact" | "lobster") {
	const ctx = await requireContext(i);
	if (!ctx) return;
	await i.deferReply();
	const target = styleTarget(i);
	if (!(await checkStyleTarget(i, ctx, target))) return;

	const buf = await makeMeme(ctx, kind, i.options.getString("words") ?? "", target?.id);
	if (!buf) return void (await i.editReply("Not enough images or text in this chat yet."));
	await i.editReply({ files: [new AttachmentBuilder(buf, { name: `${kind}.jpg` })] });
}

const DIALOG_LINES = [4, 7];

async function dialog(i: Interaction) {
	const ctx = await requireContext(i);
	if (!ctx) return;
	await i.deferReply();
	const speakers = [styleTarget(i, "first")!, styleTarget(i, "second")!];
	for (const target of speakers) if (!(await checkStyleTarget(i, ctx, target))) return;

	const lines: string[] = [];
	// Each line answers the previous one, so they stay more or less on topic
	let context = i.options.getString("topic") ?? undefined;
	const count = DIALOG_LINES[0] + Math.floor(Math.random() * (DIALOG_LINES[1] - DIALOG_LINES[0] + 1));
	for (let n = 0; n < count; n++) {
		const speaker = speakers[n % 2];
		const text = await generateText(ctx, { context, authorId: speaker.id, chat: true, dialogue: true });
		if (!text) continue;
		lines.push(`**${speaker.name}**: ${await render(i, text)}`);
		context = text;
	}
	if (!lines.length) return void (await i.editReply("They have nothing to say to each other."));
	await i.editReply({ content: lines.join("\n"), ...noMentions });
}

const HOROSCOPE = [
	["❤️", "Love"],
	["💼", "Work"],
	["💰", "Money"],
	["🍀", "Advice"],
];
// Same person, same day, same stars
const horoscopes = new Map<string, string>();

async function horoscope(i: Interaction) {
	const ctx = await requireContext(i);
	if (!ctx) return;
	await i.deferReply();
	const target = styleTarget(i) ?? selfTarget(i);
	const day = new Date().toISOString().slice(0, 10);
	const key = `${ctx.guildId}|${ctx.scope}|${target.id}|${day}`;

	let text = horoscopes.get(key);
	if (!text) {
		const lines = [];
		for (const [emoji, label] of HOROSCOPE) {
			const line = await generateText(ctx, {});
			if (line) lines.push(`${emoji} **${label}:** ${line}`);
		}
		if (!lines.length) return void (await i.editReply("The stars are silent, I have nothing to say yet."));
		text = `🔮 Horoscope for **${target.name}**, ${day}\n${lines.join("\n")}`;
		if (horoscopes.size > 1000) horoscopes.clear();
		horoscopes.set(key, text);
	}
	await i.editReply({ content: await render(i, text), ...noMentions });
}

async function quote(i: Interaction) {
	const ctx = await requireContext(i);
	if (!ctx) return;
	await i.deferReply();
	const target = styleTarget(i) ?? selfTarget(i);
	if (!(await checkStyleTarget(i, ctx, target))) return;

	const text = await generateText(ctx, { context: i.options.getString("words") ?? undefined, authorId: target.id });
	if (!text) return void (await i.editReply("I have nothing to say yet."));
	const avatarOf = (who: { displayAvatarURL(o: object): string }) =>
		who.displayAvatarURL({ extension: "png", size: 512 });
	const member = i.guild.members.cache.get(target.id);
	const avatar = member ? avatarOf(member) : avatarOf(await client.users.fetch(target.id));
	const buf = await genQuote(avatar, await mentionsToNames(stripEmojis(text), i.guild), target.name);
	await i.editReply({ files: [new AttachmentBuilder(buf, { name: "quote.jpg" })] });
}

async function urlgen(i: Interaction) {
	const ctx = await requireContext(i);
	if (!ctx) return;
	await i.deferReply();
	await i.editReply((await randomUrl(ctx)) ?? "No working links found.");
}

async function attgen(i: Interaction) {
	const ctx = await requireContext(i);
	if (!ctx) return;
	await i.deferReply();
	await i.editReply((await randomFile(ctx)) ?? "No files found.");
}

async function forget(i: Interaction) {
	const target = i.options.getUser("user");
	if (target && target.id !== i.user.id && !isAdmin(i)) {
		await i.reply({ content: NO_RIGHTS, flags: ephemeral });
		return;
	}
	const userId = target?.id ?? i.user.id;
	const result = forgetAuthor(i.guildId, userId);
	applyRemoval(result, true);
	await i.reply({
		content: `Forgot ${result.messages} messages and ${result.attachments} files from <@${userId}>.`,
		flags: ephemeral,
	});
}

async function showSettings(i: Interaction) {
	const settings = getSettings(i.guildId);
	const lines = (Object.keys(SETTINGS) as SettingKey[]).map(
		key => `${key} = ${settings[key]}  (${SETTINGS[key].min}-${SETTINGS[key].max}, ${SETTINGS[key].description})`,
	);
	await i.reply({ content: `\`\`\`${lines.join("\n")}\`\`\``, flags: ephemeral });
}

async function changeSetting(i: Interaction) {
	if (!isAdmin(i)) return void (await i.reply({ content: NO_RIGHTS, flags: ephemeral }));
	const key = i.options.getString("setting", true);
	if (!isSettingKey(key)) return void (await i.reply({ content: "Unknown setting.", flags: ephemeral }));
	const error = setSetting(i.guildId, key, i.options.getNumber("value", true));
	await i.reply(error ? { content: error, flags: ephemeral } : `Set **${key}** to ${getSettings(i.guildId)[key]}.`);
}

export async function handleCommand(i: Interaction) {
	switch (i.commandName) {
		case "allow":
			return allow(i);
		case "log_history":
			return logHistory(i);
		case "gen":
			return gen(i);
		case "impact":
		case "lobster":
			return meme(i, i.commandName);
		case "dialog":
			return dialog(i);
		case "horoscope":
			return horoscope(i);
		case "quote":
			return quote(i);
		case "urlgen":
			return urlgen(i);
		case "attgen":
			return attgen(i);
		case "forget":
			return forget(i);
		case "settings":
			return showSettings(i);
		case "set":
			return changeSetting(i);
		case "help":
			return i.reply({ content: HELP, flags: ephemeral });
	}
}
