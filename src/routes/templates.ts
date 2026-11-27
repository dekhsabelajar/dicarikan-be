import { Router } from 'express';
import { TemplateKind } from '@prisma/client';
import { z } from 'zod';
import { defaultTemplates } from '../lib/config.js';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { sendSuccess } from '../utils/http.js';

export const templatesRouter = Router();
templatesRouter.use(requireAuth);

const kindParamSchema = z.object({
  kind: z.nativeEnum(TemplateKind)
});

const putTemplateSchema = z.object({
  body: z.string().trim().min(1, 'Isi template wajib diisi').max(2000)
});

templatesRouter.get('/templates', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const saved = await prisma.messageTemplate.findMany({
      where: { userId }
    });

    const map = new Map(saved.map((t) => [t.kind, t.body]));
    const templates = {
      intro: map.get('intro') ?? defaultTemplates.intro,
      reminder_1: map.get('reminder_1') ?? defaultTemplates.reminder_1,
      reminder_2: map.get('reminder_2') ?? defaultTemplates.reminder_2
    };

    sendSuccess(res, {
      templates,
      defaults: defaultTemplates
    });
  } catch (err) {
    next(err);
  }
});

templatesRouter.put('/templates/:kind', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const { kind } = kindParamSchema.parse(req.params);
    const { body } = putTemplateSchema.parse(req.body);

    const updated = await prisma.messageTemplate.upsert({
      where: {
        userId_kind: { userId, kind }
      },
      create: { userId, kind, body },
      update: { body }
    });

    sendSuccess(res, {
      kind: updated.kind,
      body: updated.body
    });
  } catch (err) {
    next(err);
  }
});
