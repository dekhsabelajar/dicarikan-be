import { Router } from 'express';
import { ContactStatus, LeadEventType, ReactionLabel } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { hasCustomWebsite } from '../utils/domain.js';
import { AppError, sendSuccess } from '../utils/http.js';

export const leadsRouter = Router();
leadsRouter.use(requireAuth);

const patchLeadSchema = z.object({
  contact_status: z.nativeEnum(ContactStatus).optional(),
  reaction_label: z.nativeEnum(ReactionLabel).optional(),
  notes: z.string().max(1000, 'Catatan maksimal 1.000 karakter').nullable().optional(),
  do_not_contact: z.boolean().optional(),
  follow_up_at: z.string().datetime().nullable().optional()
});

leadsRouter.get('/leads/:leadId', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const { leadId } = req.params;

    const lead = await prisma.lead.findUnique({
      where: { id: leadId },
      include: {
        business: true,
        events: {
          orderBy: { createdAt: 'desc' }
        },
        batchLeads: {
          where: { batch: { userId } },
          include: {
            batch: {
              select: {
                id: true,
                keyword: true,
                location: true,
                createdAt: true
              }
            }
          }
        }
      }
    });

    if (!lead) {
      throw new AppError(404, 'LEAD_NOT_FOUND', 'Lead tidak ditemukan');
    }
    if (lead.userId !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki akses ke lead ini');
    }

    sendSuccess(res, {
      id: lead.id,
      contact_status: lead.contactStatus,
      reaction_label: lead.reactionLabel,
      notes: lead.notes,
      do_not_contact: lead.doNotContact,
      follow_up_at: lead.followUpAt,
      last_contacted_at: lead.lastContactedAt,
      updated_at: lead.updatedAt,
      business: {
        id: lead.business.id,
        gmaps_place_id: lead.business.gmapsPlaceId,
        name: lead.business.name,
        category: lead.business.category,
        rating: lead.business.rating,
        reviews_count: lead.business.reviewsCount,
        phone_raw: lead.business.phoneRaw,
        phone_e164: lead.business.phoneE164,
        phone_is_mobile: lead.business.phoneIsMobile,
        website: lead.business.website,
        has_custom_website: hasCustomWebsite(lead.business.website),
        gmaps_url: lead.business.gmapsUrl,
        district: lead.business.district,
        city: lead.business.city,
        full_address: lead.business.fullAddress,
        latitude: lead.business.latitude,
        longitude: lead.business.longitude,
        scraped_at: lead.business.scrapedAt
      },
      events: lead.events.map((e) => ({
        id: e.id,
        type: e.type,
        old_value: e.oldValue,
        new_value: e.newValue,
        created_at: e.createdAt
      })),
      batches: lead.batchLeads.map((bl) => bl.batch)
    });
  } catch (err) {
    next(err);
  }
});

leadsRouter.patch('/leads/:leadId', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const { leadId } = req.params;
    const body = patchLeadSchema.parse(req.body);

    const existing = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!existing) {
      throw new AppError(404, 'LEAD_NOT_FOUND', 'Lead tidak ditemukan');
    }
    if (existing.userId !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki akses ke lead ini');
    }

    const eventsToCreate: Array<{
      leadId: string;
      type: LeadEventType;
      oldValue: string | null;
      newValue: string | null;
    }> = [];

    let nextContactStatus = existing.contactStatus;
    let nextReactionLabel = existing.reactionLabel;
    let nextLastContactedAt = existing.lastContactedAt;

    if (body.contact_status !== undefined && body.contact_status !== existing.contactStatus) {
      eventsToCreate.push({
        leadId: existing.id,
        type: LeadEventType.status_changed,
        oldValue: existing.contactStatus,
        newValue: body.contact_status
      });
      nextContactStatus = body.contact_status;

      if (body.contact_status !== ContactStatus.Belum_Dihubungi) {
        nextLastContactedAt = new Date();
        if (
          existing.contactStatus === ContactStatus.Belum_Dihubungi &&
          body.reaction_label === undefined
        ) {
          nextReactionLabel = ReactionLabel.Belum_Dijawab;
        }
      }
    }

    if (body.reaction_label !== undefined && body.reaction_label !== existing.reactionLabel) {
      eventsToCreate.push({
        leadId: existing.id,
        type: LeadEventType.reaction_changed,
        oldValue: existing.reactionLabel,
        newValue: body.reaction_label
      });
      nextReactionLabel = body.reaction_label;
    }

    if (body.notes !== undefined && body.notes !== existing.notes) {
      eventsToCreate.push({
        leadId: existing.id,
        type: LeadEventType.note_changed,
        oldValue: existing.notes,
        newValue: body.notes
      });
    }

    if (body.do_not_contact !== undefined && body.do_not_contact !== existing.doNotContact) {
      eventsToCreate.push({
        leadId: existing.id,
        type: LeadEventType.dnc_changed,
        oldValue: String(existing.doNotContact),
        newValue: String(body.do_not_contact)
      });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const saved = await tx.lead.update({
        where: { id: existing.id },
        data: {
          contactStatus: nextContactStatus,
          reactionLabel: nextReactionLabel,
          notes: body.notes !== undefined ? body.notes : existing.notes,
          doNotContact:
            body.do_not_contact !== undefined ? body.do_not_contact : existing.doNotContact,
          followUpAt:
            body.follow_up_at !== undefined
              ? body.follow_up_at
                ? new Date(body.follow_up_at)
                : null
              : existing.followUpAt,
          lastContactedAt: nextLastContactedAt
        }
      });

      if (eventsToCreate.length > 0) {
        await tx.leadEvent.createMany({ data: eventsToCreate });
      }

      return saved;
    });

    sendSuccess(res, {
      id: updated.id,
      contact_status: updated.contactStatus,
      reaction_label: updated.reactionLabel,
      notes: updated.notes,
      do_not_contact: updated.doNotContact,
      follow_up_at: updated.followUpAt,
      last_contacted_at: updated.lastContactedAt,
      updated_at: updated.updatedAt
    });
  } catch (err) {
    next(err);
  }
});
