import { parentPort, workerData } from "node:worker_threads";
import Database from "better-sqlite3";
import { Corpus } from "./corpus.js";
import { corpusChunks, ROW_COLUMNS, type CorpusRow } from "./rows.js";

interface Job {
	dbPath: string;
	guildId: string;
	scope: string;
}

const { dbPath, guildId, scope } = workerData as Job;
const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const rows = db
	.prepare<[string, string], CorpusRow>(
		`SELECT ${ROW_COLUMNS} FROM messages WHERE guild_id = ? AND scope = ? ORDER BY id`,
	)
	.iterate(guildId, scope);

const progress = { lastId: 0 };
const corpus = Corpus.fromChunks(corpusChunks(rows, progress));
const lastId = progress.lastId;
db.close();
const state = corpus.toState();
parentPort!.postMessage({ state, lastId }, Corpus.transferList(state));
