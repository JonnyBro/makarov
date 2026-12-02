import { db } from "./db.js";
import { ROW_COLUMNS, type CorpusRow } from "./rows.js";
import { searchStems } from "./text.js";

export const CHANNEL_TYPES = ["channel", "common", "private"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const URL_RE = /https?:\/\/[^\s<>|]*[^\s<>|.,!?:;)\]'"]/g;

export function scopeOf(type: ChannelType, channelId: string) {
	return type === "channel" ? `channel:${channelId}` : type;
}

export function choice<T>(arr: readonly T[]): T {
	return arr[Math.floor(Math.random() * arr.length)];
}

export interface MessageMeta {
	messageId: string | null;
	guildId: string;
	scope: string;
	channelId: string | null;
	authorId: string | null;
	createdAt: number | null;
	nsfw: boolean;
	// Id of the message this one answers (an explicit reply or the previous message from someone else)
	replyTo: string | null;
}

export interface AttachmentRow {
	id: number;
	attachment_id: string | null;
	message_id: string | null;
	channel_id: string | null;
	kind: "image" | "file";
	image_hash: string | null;
	filename: string | null;
}

const q = {
	channelType: db
		.prepare<[string, string], string>("SELECT type FROM channels WHERE channel_id = ? AND guild_id = ?")
		.pluck(),
	setChannel: db.prepare(
		`INSERT INTO channels (channel_id, guild_id, type) VALUES (?, ?, ?)
		ON CONFLICT (channel_id) DO UPDATE SET guild_id = excluded.guild_id, type = excluded.type`,
	),
	removeChannel: db.prepare("DELETE FROM channels WHERE channel_id = ?"),
	guildChannels: db.prepare<[string], { channel_id: string; type: ChannelType }>(
		"SELECT channel_id, type FROM channels WHERE guild_id = ?",
	),
	getProgress: db.prepare<[string], { newest_id: string | null; oldest_id: string | null; done: number }>(
		"SELECT newest_id, oldest_id, done FROM history_progress WHERE channel_id = ?",
	),
	setProgress: db.prepare(
		`INSERT INTO history_progress (channel_id, newest_id, oldest_id, done) VALUES (?, ?, ?, ?)
		ON CONFLICT (channel_id) DO UPDATE
		SET newest_id = excluded.newest_id, oldest_id = excluded.oldest_id, done = excluded.done`,
	),

	messageExists: db.prepare<[string], number>("SELECT 1 FROM messages WHERE message_id = ?").pluck(),
	insertMessage: db.prepare(
		`INSERT OR IGNORE INTO messages
			(message_id, guild_id, scope, channel_id, author_id, created_at, content, reply_to, reactions)
		VALUES (@messageId, @guildId, @scope, @channelId, @authorId, @createdAt, @content, @replyTo, @reactions)`,
	),
	insertStems: db.prepare("INSERT INTO messages_fts (rowid, stems) VALUES (?, ?)"),
	deleteStems: db.prepare("DELETE FROM messages_fts WHERE rowid = ?"),
	forgetStems: db.prepare(
		"DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE guild_id = ? AND author_id = ?)",
	),
	// What people answered to messages similar to the query (bm25 ranks by shared rare words)
	replies: db
		.prepare<{ query: string; guildId: string; scope: string; authorId: string | null; limit: number }, string>(
			`SELECT r.content FROM messages_fts
			JOIN messages m ON m.id = messages_fts.rowid
			JOIN messages r ON r.reply_to = m.message_id
			WHERE messages_fts MATCH @query AND m.guild_id = @guildId AND m.scope = @scope AND r.scope = @scope
				AND (@authorId IS NULL OR r.author_id = @authorId) AND r.content <> ''
			ORDER BY bm25(messages_fts) LIMIT @limit`,
		)
		.pluck(),
	insertLink: db.prepare(
		`INSERT INTO links (message_id, guild_id, scope, author_id, nsfw, url)
		VALUES (@messageId, @guildId, @scope, @authorId, @nsfw, @url)`,
	),
	insertAttachment: db.prepare(
		`INSERT OR IGNORE INTO attachments
		(attachment_id, message_id, guild_id, scope, channel_id, author_id, created_at,
			nsfw, kind, image_hash, filename)
		VALUES (@attachmentId, @messageId, @guildId, @scope, @channelId, @authorId, @createdAt,
			@nsfw, @kind, @imageHash, @filename)`,
	),

	messageScope: db.prepare<[string], { id: number; guild_id: string; scope: string; content: string }>(
		"SELECT id, guild_id, scope, content FROM messages WHERE message_id = ?",
	),
	updateContent: db.prepare("UPDATE messages SET content = ? WHERE message_id = ?"),
	deleteMessage: db.prepare("DELETE FROM messages WHERE message_id = ?"),
	deleteLinks: db.prepare("DELETE FROM links WHERE message_id = ?"),
	messageImages: db
		.prepare<[string], string>("SELECT image_hash FROM attachments WHERE message_id = ? AND image_hash IS NOT NULL")
		.pluck(),
	deleteAttachments: db.prepare("DELETE FROM attachments WHERE message_id = ?"),

	authorScopes: db
		.prepare<[string, string], string>("SELECT DISTINCT scope FROM messages WHERE guild_id = ? AND author_id = ?")
		.pluck(),
	authorImages: db
		.prepare<[string, string], string>(
			"SELECT image_hash FROM attachments WHERE guild_id = ? AND author_id = ? AND image_hash IS NOT NULL",
		)
		.pluck(),
	forgetMessages: db.prepare("DELETE FROM messages WHERE guild_id = ? AND author_id = ?"),
	forgetLinks: db.prepare("DELETE FROM links WHERE guild_id = ? AND author_id = ?"),
	forgetAttachments: db.prepare("DELETE FROM attachments WHERE guild_id = ? AND author_id = ?"),

	topScopes: db.prepare<[number], { guildId: string; scope: string }>(
		"SELECT guild_id AS guildId, scope FROM messages GROUP BY guild_id, scope ORDER BY COUNT(*) DESC LIMIT ?",
	),
	rowsSinceByAuthor: db.prepare<[string, string, string, number], CorpusRow>(
		`SELECT ${ROW_COLUMNS} FROM messages
		WHERE guild_id = ? AND scope = ? AND author_id = ? AND id > ? ORDER BY id`,
	),
	rowsSince: db.prepare<[string, string, number], CorpusRow>(
		`SELECT ${ROW_COLUMNS} FROM messages WHERE guild_id = ? AND scope = ? AND id > ? ORDER BY id`,
	),
	countEmoji: db.prepare(
		`INSERT INTO reaction_stats (guild_id, emoji, count) VALUES (?, ?, 1)
		ON CONFLICT (guild_id, emoji) DO UPDATE SET count = count + 1`,
	),
	topEmojis: db.prepare<[string, number], { emoji: string; count: number }>(
		"SELECT emoji, count FROM reaction_stats WHERE guild_id = ? ORDER BY count DESC LIMIT ?",
	),
	addReactions: db.prepare("UPDATE messages SET reactions = MAX(0, reactions + ?) WHERE message_id = ?"),
	randomLinks: db
		.prepare<[string, string, number, number], string>(
			"SELECT url FROM links WHERE guild_id = ? AND scope = ? AND (nsfw = 0 OR ?) ORDER BY RANDOM() LIMIT ?",
		)
		.pluck(),
	// An image posted many times is picked as often as any other one
	randomImage: db
		.prepare<[string, string, number], string>(
			`SELECT image_hash FROM attachments
		WHERE guild_id = ? AND scope = ? AND kind = 'image' AND (nsfw = 0 OR ?)
		GROUP BY image_hash ORDER BY RANDOM() LIMIT 1`,
		)
		.pluck(),
	randomAttachment: db.prepare<[string, string, number], AttachmentRow>(
		`SELECT id, attachment_id, message_id, channel_id, kind, image_hash, filename FROM attachments
		WHERE id IN (
			SELECT MIN(id) FROM attachments WHERE guild_id = ? AND scope = ? AND (nsfw = 0 OR ?)
			GROUP BY COALESCE(image_hash, 'file:' || id)
		)
		ORDER BY RANDOM() LIMIT 1`,
	),
	deleteAttachmentById: db.prepare("DELETE FROM attachments WHERE id = ?"),
};

export function getChannelType(guildId: string, channelId: string): ChannelType | null {
	return (q.channelType.get(channelId, guildId) as ChannelType | undefined) ?? null;
}

export function setChannelType(guildId: string, channelId: string, type: ChannelType | null) {
	if (type) q.setChannel.run(channelId, guildId, type);
	else q.removeChannel.run(channelId);
}

export function messageExists(messageId: string): boolean {
	return !!q.messageExists.get(messageId);
}

function indexStems(rowId: number | bigint, content: string) {
	const stems = searchStems(content).join(" ");
	if (stems) q.insertStems.run(rowId, stems);
}

export function insertMessage(meta: MessageMeta, content: string, reactions = 0): boolean {
	const { nsfw: _nsfw, ...row } = meta;
	const result = q.insertMessage.run({ ...row, content, reactions });
	if (!result.changes) return false;
	indexStems(result.lastInsertRowid, content);
	return true;
}

export function insertLink(meta: MessageMeta, url: string) {
	q.insertLink.run({
		messageId: meta.messageId,
		guildId: meta.guildId,
		scope: meta.scope,
		authorId: meta.authorId,
		nsfw: +meta.nsfw,
		url,
	});
}

export function insertAttachment(
	meta: MessageMeta,
	att: { attachmentId: string | null; kind: "image" | "file"; imageHash: string | null; filename: string | null },
) {
	const { nsfw, ...row } = meta;
	q.insertAttachment.run({ ...row, ...att, nsfw: +nsfw });
}

export interface Removal {
	scopes: { guildId: string; scope: string }[];
	imageHashes: string[];
}

export const updateMessageContent = (messageId: string, content: string) => {
	const row = q.messageScope.get(messageId);
	if (!row || row.content === content) return null;
	q.updateContent.run(content, messageId);
	q.deleteStems.run(row.id);
	indexStems(row.id, content);
	return { guildId: row.guild_id, scope: row.scope };
};

export const deleteMessages = db.transaction((messageIds: string[]): Removal => {
	const removal: Removal = { scopes: [], imageHashes: [] };
	for (const id of messageIds) {
		const row = q.messageScope.get(id);
		if (row) {
			removal.scopes.push({ guildId: row.guild_id, scope: row.scope });
			q.deleteStems.run(row.id);
		}
		removal.imageHashes.push(...q.messageImages.all(id));
		q.deleteMessage.run(id);
		q.deleteLinks.run(id);
		q.deleteAttachments.run(id);
	}
	return removal;
});

export const forgetAuthor = db.transaction((guildId: string, authorId: string) => {
	const scopes = q.authorScopes.all(guildId, authorId).map(scope => ({ guildId, scope }));
	const imageHashes = q.authorImages.all(guildId, authorId);
	q.forgetStems.run(guildId, authorId);
	const messages = q.forgetMessages.run(guildId, authorId).changes;
	q.forgetLinks.run(guildId, authorId);
	const attachments = q.forgetAttachments.run(guildId, authorId).changes;
	return { scopes, imageHashes, messages, attachments };
});

export function rowsSince(guildId: string, scope: string, afterId: number, authorId?: string) {
	if (authorId) return q.rowsSinceByAuthor.iterate(guildId, scope, authorId, afterId);
	return q.rowsSince.iterate(guildId, scope, afterId);
}

export function addReactions(messageId: string, delta: number) {
	q.addReactions.run(delta, messageId);
}

// emoji is a custom emoji id or a unicode emoji
export function countEmoji(guildId: string, emoji: string) {
	q.countEmoji.run(guildId, emoji);
}

export function topEmojis(guildId: string, limit: number) {
	return q.topEmojis.all(guildId, limit);
}

export function randomLinks(guildId: string, scope: string, allowNsfw: boolean, limit: number): string[] {
	return q.randomLinks.all(guildId, scope, +allowNsfw, limit);
}

export function randomImageHash(guildId: string, scope: string, allowNsfw: boolean): string | null {
	return q.randomImage.get(guildId, scope, +allowNsfw) ?? null;
}

export function randomAttachmentRow(guildId: string, scope: string, allowNsfw: boolean): AttachmentRow | null {
	return q.randomAttachment.get(guildId, scope, +allowNsfw) ?? null;
}

export function deleteAttachmentRow(id: number) {
	q.deleteAttachmentById.run(id);
}

export function guildChannels(guildId: string) {
	return q.guildChannels.all(guildId);
}

export interface HistoryProgress {
	newestId: string | null;
	oldestId: string | null;
	done: boolean;
}

export function getHistoryProgress(channelId: string): HistoryProgress {
	const row = q.getProgress.get(channelId);
	return { newestId: row?.newest_id ?? null, oldestId: row?.oldest_id ?? null, done: !!row?.done };
}

export function setHistoryProgress(channelId: string, progress: HistoryProgress) {
	q.setProgress.run(channelId, progress.newestId, progress.oldestId, +progress.done);
}

export function topScopes(limit: number) {
	return q.topScopes.all(limit);
}

const SEARCH_TERM = /^[\p{L}\p{N}]+$/u;

// Replies people gave to messages similar to `text`; with authorId only replies written by that person
export function findReplies(guildId: string, scope: string, text: string, authorId: string | null, limit = 60) {
	const terms = searchStems(text).filter(s => SEARCH_TERM.test(s));
	if (!terms.length) return [];
	const query = terms.map(t => `"${t}"`).join(" OR ");
	return q.replies.all({ query, guildId, scope, authorId, limit });
}
