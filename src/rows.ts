// Shared by the main thread and the corpus worker, which has its own read-only connection

// Messages people reacted to or answered a lot are fed to the corpus twice, so phrases go through them more often.
// Most messages have one implicit reply (the next message), so it takes two.
export const ROW_COLUMNS = `id, content,
	(reactions >= 2 OR (SELECT COUNT(*) FROM messages r WHERE r.reply_to = messages.message_id) >= 2) AS lively`;

export interface CorpusRow {
	id: number;
	content: string;
	lively: number;
}

export function* corpusChunks(rows: Iterable<CorpusRow>, state: { lastId: number }) {
	for (const row of rows) {
		state.lastId = row.id;
		yield row.content;
		if (row.lively) yield row.content;
	}
}
