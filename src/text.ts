const EDGE_PUNCT = /^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu;
const WORD = /^[\p{L}\p{N}]+$/u;
const CYRILLIC = /[а-яіїєґ]/;
const UKRAINIAN = /[іїєґ]/;
// "м'ясо", "м’ясо" and "мʼясо" are the same word
const INNER_APOSTROPHE = /(?<=\p{L})['’ʼ`](?=\p{L})/gu;

export function normalize(token: string): string {
	const lower = token.toLowerCase().replaceAll("ё", "е").replace(INNER_APOSTROPHE, "");
	return lower.replace(EDGE_PUNCT, "") || lower;
}

export function tokenize(text: string): string[] {
	return text.trim().split(/\s+/).filter(Boolean);
}

// Prepositions, conjunctions and particles: a phrase ending with one of them looks cut off,
// and they are useless as search terms
export const FUNCTION_WORDS = new Set(
	(
		"и а но или либо да же ли ни не бы в во на с со к ко по о об обо от до из у за над под при про для без " +
		"через между перед около вокруг что чтобы как если когда где куда откуда который которая которые " +
		"чем потому поэтому зато тоже также то ну вот это этот эта эти так ещё еще уже типа " +
		"і й та але або чи ані ж б ні з із зі під що як коли де від од про біля між навколо щоб якщо куди звідки " +
		"який яка яке які котрий ніж бо тому тож також теж от ось це цей ця ці ще вже типу аби адже хоча " +
		"the a an and or but to of in on at for with from by as that if than so"
	).split(" "),
);

// Fine at the end of a phrase, but say nothing about the topic
const PRONOUNS = new Set(
	(
		"я ты он она оно мы вы они мне меня мной тебя тебе тобой его ему им ее её ей их нас нам вас вам " +
		"там тут здесь все всё весь вся свой своя мой моя твой " +
		"ти він вона воно ми ви вони мені мною тобі тобою йому їм її їй їх всі свій мій твій наш ваш нього неї них " +
		"i you he she it we they me my your"
	).split(" "),
);

// Snowball stemmer for Russian (https://snowballstem.org/algorithms/russian/stemmer.html).
// Groups that require a preceding "а"/"я" use a lookbehind, so the letter stays in the stem.
const PERFECTIVE_GERUND = /((ив|ивши|ившись|ыв|ывши|ывшись)|((?<=[ая])(в|вши|вшись)))$/;
const REFLEXIVE = /(с[яь])$/;
const ADJECTIVE = /(ее|ие|ые|ое|ими|ыми|ей|ий|ый|ой|ем|им|ым|ом|его|ого|ему|ому|их|ых|ую|юю|ая|яя|ою|ею)$/;
const PARTICIPLE = /((ивш|ывш|ующ)|((?<=[ая])(ем|нн|вш|ющ|щ)))$/;
const VERB =
	/((ила|ыла|ена|ейте|уйте|ите|или|ыли|ей|уй|ил|ыл|им|ым|ен|ило|ыло|ено|ят|ует|уют|ит|ыт|ены|ить|ыть|ишь|ую|ю)|((?<=[ая])(ла|на|ете|йте|ли|й|л|ем|н|ло|но|ет|ют|ны|ть|ешь|нно)))$/;
const NOUN =
	/(а|ев|ов|ие|ье|е|иями|ями|ами|еи|ии|и|ией|ей|ой|ий|й|иям|ям|ием|ем|ам|ом|о|у|ах|иях|ях|ы|ь|ию|ью|ю|ия|ья|я)$/;
const RV = /^(.*?[аеиоуыэюя])(.*)$/;
const DERIVATIONAL_R2 = /[аеиоуыэюя][^аеиоуыэюя].*[аеиоуыэюя][^аеиоуыэюя].*ость?$/;

function stemRussian(word: string): string {
	const match = RV.exec(word);
	if (!match || !match[2]) return word;
	const head = match[1];
	let rv = match[2];

	let next = rv.replace(PERFECTIVE_GERUND, "");
	if (next === rv) {
		rv = rv.replace(REFLEXIVE, "");
		next = rv.replace(ADJECTIVE, "");
		if (next !== rv) rv = next.replace(PARTICIPLE, "");
		else {
			next = rv.replace(VERB, "");
			rv = next === rv ? rv.replace(NOUN, "") : next;
		}
	} else rv = next;

	rv = rv.replace(/и$/, "");
	if (DERIVATIONAL_R2.test(head + rv)) rv = rv.replace(/ость?$/, "");

	next = rv.replace(/ь$/, "");
	if (next === rv) rv = rv.replace(/ейше?$/, "").replace(/нн$/, "н");
	else rv = next;

	return head + rv;
}

// Light suffix stripper for Ukrainian: drops a reflexive ending, then the longest inflection that leaves
// at least the part up to the first vowel minus one letter. Cruder than Snowball, enough to group word forms.
const UK_HEAD = /^.*?[аеиоуюяіїє]/;
const UK_REFLEXIVE = /(ся|сь)$/;
const UK_ENDINGS = (
	"ати яти ити іти ути ть ти ила ило или ив ала ало али ав ула ули ув іла іли ла ло ли " +
	"еш єш емо ємо ете єте уть ють иш їш ить ять имо їмо ите їте ать йте іть " +
	"ою ею єю ам ям ами ями ах ях ів їв ей ові еві єві ом ем єм ого ому ій ий ої ім им их іх ими іми ую юю ая яя ее " +
	"а я о е є и і ї у ю ь"
)
	.split(" ")
	.sort((a, b) => b.length - a.length);

function stemUkrainian(word: string): string {
	const head = UK_HEAD.exec(word)?.[0];
	if (!head) return word;
	const minLength = Math.max(2, head.length - 1);
	let rest = word.length - (UK_REFLEXIVE.test(word) ? 2 : 0) >= minLength + 1 ? word.replace(UK_REFLEXIVE, "") : word;
	const ending = UK_ENDINGS.find(e => rest.endsWith(e) && rest.length - e.length >= minLength);
	if (ending) rest = rest.slice(0, -ending.length);
	return rest.replace(/ь$/, "");
}

// Endings Russian doesn't have: infinitives in -ти, 2nd person without ь, -ся after a vowel or "в"
const UKRAINIAN_ENDING = /(?:[аиуя]ти(?:ся|сь)?|[еи]ш(?:ся)?|[аеиоуюяв]ся)$/;

// Takes a normalized word; only Cyrillic words are stemmed. Words with і, ї, є, ґ or Ukrainian endings
// go to the Ukrainian stemmer, the rest to the Russian one, which handles shared forms like "кота" the same way.
export function stem(word: string): string {
	if (!CYRILLIC.test(word) || !WORD.test(word)) return word;
	return UKRAINIAN.test(word) || UKRAINIAN_ENDING.test(word) ? stemUkrainian(word) : stemRussian(word);
}

// A normalized word that can carry the topic of a message
export function isTopicWord(key: string) {
	return WORD.test(key) && /\p{L}/u.test(key) && !FUNCTION_WORDS.has(key) && !PRONOUNS.has(key);
}

// Content-word stems of a text, for full-text search
export function searchStems(text: string): string[] {
	const stems = new Set<string>();
	for (const token of tokenize(text)) {
		const key = normalize(token);
		if (isTopicWord(key)) stems.add(stem(key));
	}
	return [...stems];
}

// Case- and punctuation-insensitive form of a phrase, to notice repeats
export function signature(text: string) {
	return tokenize(text).map(normalize).join(" ");
}

const words = (list: string) => new Set(list.split(" "));
const WHO = words("кто кого кому кем ком хто ким кім who");
const WHEN = words("когда коли when");
// Any of these makes it an open question, not a yes/no one
const OTHER_QUESTION = words(
	"что чего чем чему зачем почему где куда откуда как какой какая какое какие сколько чей чья чьё чье " +
		"що чого чому навіщо де куди звідки як який яка яке які скільки чий чия чиє чиї " +
		"what why where how which whose",
);

export type QuestionKind = "who" | "when" | "yesno";

export function questionKind(text: string): QuestionKind | null {
	if (!text.includes("?")) return null;
	const keys = tokenize(text).map(normalize);
	if (keys.some(k => WHO.has(k))) return "who";
	if (keys.some(k => WHEN.has(k))) return "when";
	return keys.some(k => OTHER_QUESTION.has(k)) ? null : "yesno";
}

const TIME_WORDS = (
	"завтра сегодня послезавтра вечером утром ночью днем потом позже скоро никогда щас сейчас " +
	"неделю месяц год выходных понедельник пятницу часов минут " +
	"сьогодні ввечері вранці вночі вдень потім пізніше ніколи зараз тиждень місяць рік вихідних понеділок " +
	"п'ятницю годин хвилин"
).split(" ");
const ANSWER_WORDS = (
	"да нет неа ага хз конечно наверное возможно естественно разумеется канеш ясен " +
	"так ні звісно мабуть можливо авжеж напевно"
).split(" ");

// Stems to build an answer around, for questions that have a typical kind of answer
export function answerStems(kind: "when" | "yesno"): string[] {
	return (kind === "when" ? TIME_WORDS : ANSWER_WORDS).map(w => stem(normalize(w)));
}

// Beginnings of words people use to insult the bot, in Russian, Ukrainian and English
const INSULT_STEMS = (
	"дурак дурач дурн дурен дурил тупой тупая тупые тупиц тупорыл тупий тупоголов идиот ідіот дебил дебіл " +
	"даун аутист лошар лошок чмо чмыр придур кретин урод уродин заткн заткні ебан еблан еблиш уеб уёб пидор пидр " +
	"підор педик мудак мудил мудень говн гівн гімн сучар бездар долбо довбо бесполез безглузд бестолоч " +
	"хуесос хуйл хуепл пиздабол пиздобол пиздюк мразь мрази падла падлюк гнида гниды тварь твари скотин " +
	"ничтожеств нікчем неудачник лузер задрот школот школьнич душнил душніл токсик чушпан чепуш чухан " +
	"балбес олух бовдур телепн йолоп покидьок вилупок засранец засранц засранець лайно бездарн нубас нубяр " +
	"идиотин stupid idiot moron retard dumbass asshole loser"
).split(" ");
// Short or ambiguous ones only count as whole words ("соси" but not "сосиска")
const INSULT_WORDS = words(
	"дура лох лохи лошара тупа нуб нубы клоун клоуна клоуны баран козел козёл свин свинья сука суки курва " +
		"соси сосни отсоси завали стули замовкни відвали отвали нахуй нахер нафиг нахрен тролль бездарь овощ " +
		"dumb noob trash stfu fuck clown",
);

export function isInsult(text: string): boolean {
	const keys = tokenize(text).map(normalize);
	if (keys.some(k => k.length >= 3 && INSULT_STEMS.some(prefix => k.startsWith(prefix)))) return true;
	// "клоун" in a long story is just a word, "ты клоун" is not
	const exact = keys.filter(k => INSULT_WORDS.has(k)).length;
	return exact >= 2 || (exact === 1 && keys.length <= 3);
}
