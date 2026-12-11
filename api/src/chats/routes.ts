import { Router } from 'express';
import {
  askSchema,
  createChatSchema,
  type AnswerEvent,
  type ChatDetailResponse,
  type ChatListResponse,
  type ChatView,
} from '@docsays/shared';
import { answerQuestion, type AnswerDeps } from '../answer/answer.js';
import { currentUser, requireUser } from '../auth/sessions.js';
import type { Config } from '../config.js';
import { withUser } from '../db/index.js';
import { errors } from '../errors.js';
import { inFlightLimit } from '../http/in-flight.js';
import { createRateLimiter } from '../http/rate-limit.js';
import { idParam, parse } from '../http/validate.js';
import * as repo from './repo.js';

export interface ChatsRouterDeps {
  config: Config;
  answering: AnswerDeps;
}

const HEARTBEAT_MS = 15_000;

export function createChatsRouter({ config, answering }: ChatsRouterDeps): Router {
  const router = Router();
  router.use(requireUser(config));

  const perUserQuestions = createRateLimiter({
    ...config.chatRateLimit,
    keyGenerator: (req) => `user:${currentUser(req.res!).userId}`,
  });
  // Answering uses the CPU models and the shared free quota: two at a time per user.
  const answerSlots = inFlightLimit(2, 20, 'Wait for the answer being written to finish, then ask again.');

  router.get('/', async (_req, res) => {
    const chats = await withUser(currentUser(res).userId, (db) => repo.listChats(db));
    const body: ChatListResponse = { chats };
    res.json(body);
  });

  router.post('/', async (req, res) => {
    const input = parse(createChatSchema, req.body ?? {});
    const chat: ChatView = await withUser(currentUser(res).userId, (db) => repo.createChat(db, input.title ?? 'New chat'));
    res.status(201).json({ chat });
  });

  router.get('/:id', async (req, res) => {
    const id = idParam(req, 'id');
    const body = await withUser(currentUser(res).userId, async (db): Promise<ChatDetailResponse | null> => {
      const chat = await repo.getChat(db, id);
      if (!chat) return null;
      return { chat, messages: await repo.listMessages(db, id) };
    });
    if (!body) throw errors.notFound();
    res.json(body);
  });

  router.delete('/:id', async (req, res) => {
    const id = idParam(req, 'id');
    const deleted = await withUser(currentUser(res).userId, (db) => repo.deleteChat(db, id));
    if (!deleted) throw errors.notFound();
    res.status(204).end();
  });

  /**
   * Ask a question. The reply is a stream of server-sent events (AnswerEvent): the saved
   * question, stage updates, then the checked sentences and `done`. Everything that can be
   * refused (validation, unknown chat or documents) is refused before the stream starts,
   * with the normal error shape.
   */
  router.post('/:id/messages', perUserQuestions, answerSlots, async (req, res) => {
    const chatId = idParam(req, 'id');
    const input = parse(askSchema, req.body);
    const documentIds = [...new Set((input.documentIds ?? []).map((id) => id.toLowerCase()))];
    const { userId } = currentUser(res);

    const found = await withUser(userId, async (db) => {
      if (!(await repo.getChat(db, chatId))) return false;
      // Another user's document is "not found", exactly like one that never existed.
      return (await repo.unknownDocuments(db, documentIds)).length === 0;
    });
    if (!found) throw errors.notFound();

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    const send = (event: AnswerEvent): void => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    // Comments keep proxies from closing a quiet connection while the models work.
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(': keep-alive\n\n');
    }, HEARTBEAT_MS);

    try {
      await answerQuestion(
        answering,
        {
          userId,
          chatId,
          question: input.question,
          documentIds,
          signal: controller.signal,
          requestId: String(res.locals.requestId ?? 'unknown'),
        },
        send,
      );
    } finally {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
  });

  return router;
}
