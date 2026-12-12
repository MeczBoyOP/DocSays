/**
 * One question, start to finish:
 *
 *   save the question -> rewrite a follow-up so it stands alone -> hybrid search over current
 *   versions -> rerank -> Gate 1 (nothing relevant: "I couldn't find this", no answering
 *   model) -> answer from numbered sources -> Gate 2 (every quote checked in code) ->
 *   save the checked answer with its citations -> send it.
 *
 * Nothing the model writes reaches the user before Gate 2: the stream carries stage events
 * while work is going on, then the checked sentences. Database transactions are never held
 * open across a model call (embedding, reranking or Groq). Logs carry ids, counts, scores
 * and timings only: never the question, the passages or the answer (CLAUDE.md invariant 7).
 */
import { NOT_FOUND_ANSWER, type AnswerEvent, type AnswerStatus, type MessageView } from '@docsays/shared';
import type { Embedder } from '../ai/embedder.js';
import { completeWithFallback } from '../ai/fallback.js';
import { LlmRateLimitedError, LlmUnavailableError, type Llm } from '../ai/llm.js';
import type { Reranker } from '../ai/reranker.js';
import * as chats from '../chats/repo.js';
import { withUser, type UserId } from '../db/index.js';
import type { Logger } from '../logger.js';
import { buildAnswerMessages, buildRewriteMessages, parseDraft, parseRewrite } from './prompt.js';
import {
  chatDocuments,
  embedQuestion,
  fuseRanks,
  isOverviewQuestion,
  openingPassages,
  rerank,
  searchPassages,
  suggestionPassages,
  type Candidate,
} from './retrieve.js';
import { correctQuestion } from './spelling.js';
import { verifyDraft, type Source, type VerifiedAnswer } from './verify.js';

export interface AnswerModels {
  embedder: Embedder;
  reranker: Reranker;
  llm: Llm;
}

export interface AnswerSettings {
  /** Tried in order (all free); the first is the main chat model. */
  chatModels: string[];
  /** Used to rewrite follow-up questions. */
  fastModel: string;
  minSimilarity: number;
  minRelevance: number;
  contextMinSimilarity: number;
  contextMinRelevance: number;
  contextChunks: number;
}

export interface AnswerDeps {
  models: AnswerModels;
  settings: AnswerSettings;
  logger: Logger;
}

export interface AskRequest {
  userId: UserId;
  chatId: string;
  question: string;
  signal: AbortSignal;
  requestId: string;
}

export const MESSAGES = {
  noModel: 'Answering needs a language model, and none is configured. Add a free GROQ_API_KEY to .env and restart.',
  busy: 'The free model quota is used up for now. Wait a minute and ask again.',
  failed: 'Something went wrong while answering. Ask again.',
  unreadable: 'The model replied in a form that could not be checked. Ask again.',
  stopped: 'The answer was stopped before it finished.',
} as const;

const ANSWER_MAX_TOKENS = 2400;
/** Reranker score above which a "not found" from the model gets a second look. */
export const SECOND_LOOK_RELEVANCE = 0.9;
const SECOND_LOOK =
  'Read every source again before deciding. If any source states what the question asks, even in other words or only in part, answer from it with exact quotes. Set "not_found" only if no source does.';
const REWRITE_MAX_TOKENS = 200;

type ContextSettings = Pick<AnswerSettings, 'contextChunks' | 'contextMinRelevance' | 'contextMinSimilarity'>;

/** Extra room for retrieved passages when a document's opening passages are also sent. */
const OPENING_EXTRA = 2;
const OPENING_PER_DOCUMENT = 2;
const OPENING_DOCUMENTS = 2;
/** For suggestions saved without evidence: how many of the opening passages are sent (best first). */
const SUGGESTION_PASSAGES = 3;

/**
 * Which passages the answering model reads. The reranker's order and the embedding
 * similarity order are merged by rank: on long, dense passages the reranker's scores can
 * all be near zero, and then similarity still tells the relevant ones apart. A passage
 * below both floors is never sent. A document's opening passages, when given (questions
 * about the whole document), come first.
 */
export function pickContext(candidates: Candidate[], settings: ContextSettings, opening: Omit<Candidate, 'score'>[] = []): Source[] {
  const usable = candidates.filter(
    (c) => c.score >= settings.contextMinRelevance || c.similarity >= settings.contextMinSimilarity,
  );
  const byRerank = [...usable].sort((a, b) => b.score - a.score).map((c) => c.chunkId);
  const bySimilarity = [...usable].sort((a, b) => b.similarity - a.similarity).map((c) => c.chunkId);
  const byId = new Map<string, Omit<Candidate, 'score'>>(usable.map((c) => [c.chunkId, c]));
  const limit = settings.contextChunks + (opening.length > 0 ? OPENING_EXTRA : 0);
  const picked: Omit<Candidate, 'score'>[] = [];
  for (const row of [...opening, ...fuseRanks([byRerank, bySimilarity]).map((id) => byId.get(id)!)]) {
    if (picked.length >= limit) break;
    if (!picked.some((p) => p.chunkId === row.chunkId)) picked.push(row);
  }
  return picked.map((c, i) => ({
      id: i + 1,
      chunkId: c.chunkId,
      documentId: c.documentId,
      documentName: c.documentName,
      versionId: c.versionId,
      versionNumber: c.versionNumber,
      section: c.section,
      pageStart: c.pageStart,
      pageEnd: c.pageEnd,
      content: c.content,
    }));
}

/**
 * Answers one question in a chat the caller has already checked belongs to the user.
 * Every outcome, including failures, ends with one saved assistant message and a `done`
 * event, except an unexpected error, which ends with an `error` event.
 */
export async function answerQuestion(deps: AnswerDeps, request: AskRequest, emit: (event: AnswerEvent) => void): Promise<void> {
  const { models, settings, logger } = deps;
  const { userId, chatId, signal } = request;
  const started = Date.now();
  const log: Record<string, unknown> = { requestId: request.requestId, chatId };

  const finish = async (input: {
    status: AnswerStatus;
    content: string;
    verified?: VerifiedAnswer;
  }): Promise<MessageView> => {
    const message = await withUser(userId, async (db) => {
      const id = await chats.insertAssistantMessage(db, {
        chatId,
        status: input.status,
        content: input.content,
        sentences: input.verified?.sentences ?? [],
        citations: input.verified?.citations ?? [],
      });
      return (await chats.getMessage(db, id))!;
    });
    log.messageId = message.id;
    log.status = input.status;
    log.ms = Date.now() - started;
    logger.info(log, 'answer finished');
    return message;
  };

  try {
    const { question, turns } = await withUser(userId, async (db) => {
      const id = await chats.insertUserMessage(db, {
        chatId,
        question: request.question,
      });
      return {
        question: (await chats.getMessage(db, id))!,
        turns: await chats.recentTurns(db, chatId, id),
      };
    });
    const questionId = question.id;
    log.questionId = questionId;
    emit({ type: 'question', message: question });

    // 1. A follow-up ("and in 2023?") is rewritten to stand alone, or search finds nothing.
    let standalone = request.question;
    if (turns.length > 0 && models.llm.available) {
      emit({ type: 'stage', stage: 'rewriting' });
      standalone = await rewrite(models.llm, settings, turns, request.question, signal);
      log.rewritten = standalone !== request.question;
      if (standalone !== request.question) {
        await withUser(userId, (db) => chats.setStandaloneQuestion(db, questionId, standalone));
      }
    }

    // 2. Hybrid search over current versions, then rerank. A misspelt word ("deploment")
    // is searched as the closest word the user's documents contain ("deployment"); the
    // full-text search keeps the typed words too. The answering model still gets the
    // question as asked, so a wrong correction can only cost recall, never words.
    // Only this chat's documents are read: each chat has its own.
    emit({ type: 'stage', stage: 'searching' });
    const spelled = await withUser(userId, (db) => correctQuestion(db, { question: standalone, chatId }));
    const searchText = spelled.text;
    if (spelled.corrections.length > 0) {
      log.corrections = spelled.corrections.length;
      const updated = await withUser(userId, async (db) => {
        await chats.setStandaloneQuestion(db, questionId, searchText);
        return chats.getMessage(db, questionId);
      });
      if (updated) emit({ type: 'question', message: updated });
    }
    const queryVector = await embedQuestion(models.embedder, searchText);
    signal.throwIfAborted();
    const rows = await withUser(userId, (db) =>
      searchPassages(db, {
        question: spelled.corrections.length > 0 ? `${standalone} ${searchText}` : standalone,
        queryVector,
        chatId,
      }),
    );
    emit({ type: 'stage', stage: 'reading' });
    const candidates = await rerank(models.reranker, searchText, rows);
    signal.throwIfAborted();
    const best = candidates[0]?.score ?? 0;
    const bestSimilarity = Math.max(-1, ...candidates.map((c) => c.similarity));
    log.candidates = candidates.length;
    log.bestScore = Number(best.toFixed(4));
    log.bestSimilarity = Number(bestSimilarity.toFixed(4));

    // A question about a document as a whole is answered from its opening passages: no
    // single passage "answers" it, so its search scores say little. Which documents: all
    // of the chat's when there are few, else those the search ranked closest.
    let opening: Awaited<ReturnType<typeof openingPassages>> = [];
    if (isOverviewQuestion(request.question) || isOverviewQuestion(searchText)) {
      opening = await withUser(userId, async (db) => {
        const inChat = await chatDocuments(db, chatId);
        const documents =
          inChat.length <= OPENING_DOCUMENTS
            ? inChat
            : [...new Set([...candidates].sort((a, b) => b.similarity - a.similarity).map((c) => c.documentId))].slice(
                0,
                OPENING_DOCUMENTS,
              );
        return openingPassages(db, { documentIds: documents, queryVector, perDocument: OPENING_PER_DOCUMENT });
      });
      log.overview = true;
    }

    // A question DocSays suggested for a document in this chat is sent with the passage
    // that answers it (recorded when the suggestion was made): the search scores of a long
    // PDF must not refuse a question we offered. Gate 2 still checks every quote.
    const offered = await withUser(userId, (db) =>
      suggestionPassages(db, { chatId, question: request.question, queryVector }),
    );
    if (offered.evidence.length > 0 || offered.excerpt.length > 0) {
      const ranked = (await rerank(models.reranker, searchText, offered.excerpt)).slice(0, SUGGESTION_PASSAGES);
      const have = new Set(opening.map((row) => row.chunkId));
      const add = [...offered.evidence, ...ranked].filter((row) => !have.has(row.chunkId) && have.add(row.chunkId));
      opening = [...add, ...opening];
      log.suggested = true;
    }

    // 3. Gate 1: nothing relevant enough means no answer, and no answering model.
    const relevant = opening.length > 0 || bestSimilarity >= settings.minSimilarity || best >= settings.minRelevance;
    if (!relevant) {
      log.gate = 'relevance';
      emit({ type: 'done', message: await finish({ status: 'not_found', content: NOT_FOUND_ANSWER }) });
      return;
    }
    if (!models.llm.available) {
      emit({ type: 'done', message: await finish({ status: 'error', content: MESSAGES.noModel }) });
      return;
    }

    // 4. Answer from numbered sources.
    const sources = pickContext(candidates, settings, opening);
    log.sources = sources.length;
    emit({ type: 'stage', stage: 'answering' });
    let reply: string;
    try {
      const result = await completeWithFallback(models.llm, settings.chatModels, {
        messages: buildAnswerMessages(standalone, sources),
        maxTokens: ANSWER_MAX_TOKENS,
        json: true,
        temperature: 0,
        signal,
      });
      reply = result.reply;
      log.model = result.model;
    } catch (err) {
      if (signal.aborted) throw err;
      if (err instanceof LlmRateLimitedError) {
        emit({ type: 'done', message: await finish({ status: 'error', content: MESSAGES.busy }) });
        return;
      }
      if (err instanceof LlmUnavailableError) {
        emit({ type: 'done', message: await finish({ status: 'error', content: MESSAGES.noModel }) });
        return;
      }
      throw err;
    }
    let draft = parseDraft(reply);

    // A second look. The model sometimes says "not found" at random when a passage plainly
    // answers (seen in about 1 of 5 runs on one question, with identical sources). When the
    // reranker is near certain a passage answers, a refusal gets one more try with a nudge
    // to read again. Gate 2 checks the second draft exactly like the first, so this can only
    // turn a refusal into a checked answer, never let an unchecked one through.
    if (draft?.notFound && best >= SECOND_LOOK_RELEVANCE) {
      log.secondLook = true;
      try {
        const again = await completeWithFallback(models.llm, settings.chatModels, {
          messages: [...buildAnswerMessages(standalone, sources), { role: 'user', content: SECOND_LOOK }],
          maxTokens: ANSWER_MAX_TOKENS,
          json: true,
          temperature: 0,
          signal,
        });
        const second = parseDraft(again.reply);
        if (second && !second.notFound) draft = second;
      } catch (err) {
        if (signal.aborted) throw err;
        // The first draft stands: a refusal is a safe answer.
      }
    }

    if (!draft) {
      log.gate = 'unparseable';
      emit({ type: 'done', message: await finish({ status: 'error', content: MESSAGES.unreadable }) });
      return;
    }

    // 5. Gate 2: check every quote against the passages, in code.
    emit({ type: 'stage', stage: 'verifying' });
    const verified = verifyDraft(draft, sources, `${request.question} ${standalone}`);
    log.removedSentences = verified.removedSentences;
    log.removedCitations = verified.removedCitations;

    // 6. Save, but only what still comes from a current version: a newer version may have
    //    replaced a source while the model was answering (CLAUDE.md invariant 4).
    const message = await withUser(userId, async (db) => {
      const current = await chats.stillCurrent(db, [...new Set(verified.citations.map((c) => c.source.versionId))]);
      const checked = verified.citations.every((c) => current.has(c.source.versionId))
        ? verified
        : verifyDraft(draft, sources.filter((s) => current.has(s.versionId)), `${request.question} ${standalone}`);
      if (checked !== verified) log.droppedReplaced = true;
      const status = checked.status;
      const id = await chats.insertAssistantMessage(db, {
        chatId,
        status,
        content: status === 'not_found' ? NOT_FOUND_ANSWER : '',
        sentences: checked.sentences,
        citations: checked.citations,
      });
      return (await chats.getMessage(db, id))!;
    });
    log.messageId = message.id;
    log.status = message.status;
    log.citations = message.citations.length;
    log.ms = Date.now() - started;
    logger.info(log, 'answer finished');

    for (const sentence of message.sentences) {
      emit({
        type: 'sentence',
        sentence,
        citations: message.citations.filter((c) => sentence.citations.includes(c.n)),
      });
    }
    emit({ type: 'done', message });
  } catch (err) {
    if (signal.aborted) {
      log.stopped = true;
      // Keep the chat whole: a question is always followed by a reply.
      if (log.questionId !== undefined) await finish({ status: 'error', content: MESSAGES.stopped }).catch(() => undefined);
      return;
    }
    logger.error({ ...log, err: err instanceof Error ? err.name : 'NonError' }, 'answer failed');
    let message: MessageView | null = null;
    if (log.questionId !== undefined) {
      message = await finish({ status: 'error', content: MESSAGES.failed }).catch(() => null);
    }
    if (message) {
      emit({ type: 'done', message });
    } else {
      emit({ type: 'error', error: { code: 'INTERNAL', message: MESSAGES.failed, requestId: request.requestId } });
    }
  }
}

async function rewrite(
  llm: Llm,
  settings: AnswerSettings,
  turns: { question: string; answer: string }[],
  question: string,
  signal: AbortSignal,
): Promise<string> {
  try {
    const models = [...new Set([settings.fastModel, ...settings.chatModels])];
    const { reply } = await completeWithFallback(llm, models, {
      messages: buildRewriteMessages(turns, question),
      maxTokens: REWRITE_MAX_TOKENS,
      json: true,
      temperature: 0,
      signal,
    });
    return parseRewrite(reply) ?? question;
  } catch (err) {
    if (signal.aborted) throw err;
    // Rewriting only helps search; without it the original question is still searched.
    return question;
  }
}
