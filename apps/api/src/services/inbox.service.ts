import prisma from '../db/prisma';
import { AppError } from '../middleware/error-handler';
import { createLogger } from '../logger';
import {
  ConversationDto,
  ConversationListQueryDto,
  UpdateConversationDto,
  MessageDto,
  InboxSummaryDto,
  ConversationStatus,
  ConversationPhase,
  MessageDirection,
  MessageKind,
  GeoCheckResult,
} from '@whatres/shared';
import { Prisma } from '@prisma/client';
import { whatsappProviderService } from './whatsapp-provider.service';
import { whatsappConfigService } from './whatsapp-config.service';
import { billingService } from './billing.service';

const logger = createLogger();

export class InboxService {
  // ==================== CONVERSATIONS ====================

  async getConversations(
    tenantId: string,
    query: ConversationListQueryDto
  ): Promise<{ conversations: ConversationDto[]; total: number }> {
    const where: Prisma.ConversationWhereInput = {
      tenantId,
    };

    if (query.status) {
      where.status = query.status;
    }

    if (query.q) {
      where.OR = [
        { customerPhone: { contains: query.q, mode: 'insensitive' } },
        { customerName: { contains: query.q, mode: 'insensitive' } },
      ];
    }

    const [conversations, total] = await Promise.all([
      prisma.conversation.findMany({
        where,
        orderBy: { lastMessageAt: 'desc' },
        take: query.limit || 50,
        skip: query.offset || 0,
        include: {
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      }),
      prisma.conversation.count({ where }),
    ]);

    // Waiting "person please" requests first (oldest first), then by last
    // message — on the first unfiltered page, also those outside the newest 50
    // (review 28.11: a waiting conversation further down was never shown).
    let all = conversations;
    if (!query.offset && !query.status && !query.q) {
      const waitingRows = await prisma.conversation.findMany({
        where: { tenantId, humanRequestedAt: { not: null }, humanRepliedAt: null, humanClosedAt: null },
        orderBy: { humanRequestedAt: 'asc' },
        take: 50,
        include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } },
      });
      const seen = new Set(conversations.map((c) => c.id));
      all = [...waitingRows.filter((w) => !seen.has(w.id)), ...conversations];
    }
    const mapped = all.map((c) => this.mapConversationToDto(c));
    const waiting = mapped.filter((c) => c.humanWaitingSince).sort((a, b) => a.humanWaitingSince!.localeCompare(b.humanWaitingSince!));
    return {
      conversations: [...waiting, ...mapped.filter((c) => !c.humanWaitingSince)],
      total,
    };
  }

  async getConversation(tenantId: string, conversationId: string): Promise<ConversationDto> {
    const conversation = await prisma.conversation.findFirst({
      where: { id: conversationId, tenantId },
      include: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!conversation) {
      throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    }

    return this.mapConversationToDto(conversation);
  }

  async updateConversation(
    tenantId: string,
    conversationId: string,
    dto: UpdateConversationDto
  ): Promise<ConversationDto> {
    const existing = await prisma.conversation.findFirst({
      where: { id: conversationId, tenantId },
    });

    if (!existing) {
      throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    }

    const conversation = await prisma.conversation.update({
      where: { id: conversationId },
      data: {
        status: dto.status,
        customerName: dto.customerName,
        // A conversation closed by staff closes its open "person please" request
        ...(dto.status === 'CLOSED' && existing.humanRequestedAt && !existing.humanRepliedAt && !existing.humanClosedAt
          ? { humanClosedAt: new Date() }
          : {}),
      },
      include: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    return this.mapConversationToDto(conversation);
  }

  async getOrCreateConversation(
    tenantId: string,
    customerPhone: string,
    customerName?: string
  ): Promise<ConversationDto> {
    let conversation = await prisma.conversation.findUnique({
      where: {
        tenantId_customerPhone: { tenantId, customerPhone },
      },
      include: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!conversation) {
      conversation = await prisma.conversation.create({
        data: {
          tenantId,
          customerPhone,
          customerName,
          status: 'OPEN',
        },
        include: {
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      });
    } else if (conversation.status === 'CLOSED') {
      // Reopen closed conversation on new incoming message
      conversation = await prisma.conversation.update({
        where: { id: conversation.id },
        data: { status: 'OPEN' },
        include: {
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      });
    }

    return this.mapConversationToDto(conversation);
  }

  // ==================== MESSAGES ====================

  async getMessages(
    tenantId: string,
    conversationId: string,
    limit = 100,
    before?: string
  ): Promise<MessageDto[]> {
    const conversation = await prisma.conversation.findFirst({
      where: { id: conversationId, tenantId },
    });

    if (!conversation) {
      throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    }

    const where: Prisma.MessageWhereInput = {
      conversationId,
      tenantId,
    };

    if (before) {
      const beforeMessage = await prisma.message.findUnique({ where: { id: before } });
      if (beforeMessage) {
        where.createdAt = { lt: beforeMessage.createdAt };
      }
    }

    const messages = await prisma.message.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        sender: {
          select: { id: true, name: true },
        },
      },
    });

    // Return in chronological order
    return messages.reverse().map((m) => this.mapMessageToDto(m));
  }

  async createMessage(
    tenantId: string,
    conversationId: string,
    direction: MessageDirection,
    kind: MessageKind,
    text: string | null,
    payloadJson?: Record<string, unknown>,
    senderUserId?: string,
    externalId?: string
  ): Promise<MessageDto> {
    const conversation = await prisma.conversation.findFirst({
      where: { id: conversationId, tenantId },
    });

    if (!conversation) {
      throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    }

    const [message] = await prisma.$transaction([
      prisma.message.create({
        data: {
          tenantId,
          conversationId,
          direction,
          kind,
          text,
          payloadJson: (payloadJson ?? undefined) as Prisma.InputJsonValue | undefined,
          senderUserId,
          externalId,
        },
        include: {
          sender: {
            select: { id: true, name: true },
          },
        },
      }),
      prisma.conversation.update({
        where: { id: conversationId },
        data: {
          lastMessageAt: new Date(),
        },
      }),
    ]);

    // Count outbound messages toward the tenant's monthly message quota.
    // Fire-and-forget: never block or fail message creation on the counter.
    if (direction === 'OUT') {
      billingService.incrementMessageUsage(tenantId).catch((error) => {
        logger.error({ error, tenantId }, 'Failed to increment message usage counter');
      });
    }

    return this.mapMessageToDto(message);
  }

  async replyToConversation(
    tenantId: string,
    conversationId: string,
    text: string,
    senderUserId: string,
  ): Promise<MessageDto> {
    // 0. Marked answered BEFORE anything is written / sent: the busy-notice
    // claim can no longer win in between (review 28.11)
    // A staff reply answers an open "person please" request: no busy notice,
    // the panel alert stops (human-handoff.service; inline to avoid a cycle).
    await prisma.conversation
      .updateMany({
        where: { id: conversationId, tenantId, humanRequestedAt: { not: null }, humanRepliedAt: null, humanClosedAt: null },
        data: { humanRepliedAt: new Date(), humanSeenAt: new Date() },
      })
      .catch((error: unknown) => logger.warn({ error, tenantId, conversationId }, 'Could not mark the person request answered'));

    // 1. Save the message to DB
    const message = await this.createMessage(tenantId, conversationId, 'OUT', 'TEXT', text, undefined, senderUserId);


    // 2. Actually send it via WhatsApp — this was previously missing,
    //    causing messages to appear in the inbox but never reach the customer.
    try {
      const conversation = await prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { customerPhone: true },
      });

      if (!conversation?.customerPhone) {
        logger.warn({ tenantId, conversationId }, 'Cannot send WhatsApp reply: no customer phone');
        return message;
      }

      const waConfig = await whatsappConfigService.getDecryptedConfig(tenantId);
      if (!waConfig) {
        logger.warn({ tenantId, conversationId }, 'Cannot send WhatsApp reply: no WhatsApp config');
        return message;
      }

      const result = await whatsappProviderService.sendTextWithConfig(
        conversation.customerPhone,
        text,
        { phoneNumberId: waConfig.phoneNumberId, accessToken: waConfig.accessToken },
      );

      // Update message with the WhatsApp message ID
      await prisma.message.update({
        where: { id: message.id },
        data: { externalId: result.messageId },
      });

      logger.info(
        { tenantId, conversationId, messageId: message.id, waMessageId: result.messageId },
        'Inbox reply sent via WhatsApp',
      );
    } catch (error) {
      logger.error(
        { tenantId, conversationId, messageId: message.id, error },
        'Failed to send inbox reply via WhatsApp — message saved but not delivered',
      );
    }

    return message;
  }

  // ==================== PHASE MANAGEMENT ====================

  async updateConversationPhase(
    tenantId: string,
    conversationId: string,
    phase: ConversationPhase,
    activeOrderId?: string | null,
  ): Promise<void> {
    await prisma.conversation.update({
      where: { id: conversationId, tenantId },
      data: {
        phase,
        ...(activeOrderId !== undefined ? { activeOrderId } : {}),
      },
    });
  }

  async getConversationRaw(tenantId: string, conversationId: string) {
    return prisma.conversation.findFirst({
      where: { id: conversationId, tenantId },
    });
  }

  // ==================== GEO CHECK ====================

  async updateConversationGeoCheck(
    tenantId: string,
    conversationId: string,
    geoCheck: GeoCheckResult,
    customerLocation?: { lat: number; lng: number },
  ): Promise<void> {
    await prisma.conversation.update({
      where: { id: conversationId, tenantId },
      data: {
        isWithinService: geoCheck.isWithinServiceArea,
        nearestStoreId: geoCheck.nearestStore?.id || null,
        geoCheckJson: geoCheck as unknown as Prisma.InputJsonValue,
        ...(customerLocation ? {
          customerLat: customerLocation.lat,
          customerLng: customerLocation.lng,
        } : {}),
      },
    });
  }

  async getConversationGeoCheck(
    tenantId: string,
    conversationId: string
  ): Promise<GeoCheckResult | null> {
    const conversation = await prisma.conversation.findFirst({
      where: { id: conversationId, tenantId },
      select: { geoCheckJson: true },
    });

    if (!conversation?.geoCheckJson) {
      return null;
    }

    return conversation.geoCheckJson as unknown as GeoCheckResult;
  }

  // ==================== SUMMARY ====================

  async getSummary(tenantId: string): Promise<InboxSummaryDto> {
    const [total, open, pendingAgent, closed] = await Promise.all([
      prisma.conversation.count({ where: { tenantId } }),
      prisma.conversation.count({ where: { tenantId, status: 'OPEN' } }),
      prisma.conversation.count({ where: { tenantId, status: 'PENDING_AGENT' } }),
      prisma.conversation.count({ where: { tenantId, status: 'CLOSED' } }),
    ]);

    return { total, open, pendingAgent, closed };
  }

  // ==================== HELPERS ====================

  private mapConversationToDto(conversation: any): ConversationDto {
    return {
      id: conversation.id,
      tenantId: conversation.tenantId,
      customerPhone: conversation.customerPhone,
      customerName: conversation.customerName,
      status: conversation.status as ConversationStatus,
      phase: (conversation.phase as ConversationPhase) || 'IDLE',
      activeOrderId: conversation.activeOrderId || null,
      lastMessageAt: conversation.lastMessageAt.toISOString(),
      createdAt: conversation.createdAt.toISOString(),
      lastMessage: conversation.messages?.[0]
        ? this.mapMessageToDto(conversation.messages[0])
        : undefined,
      customerLat: conversation.customerLat,
      customerLng: conversation.customerLng,
      isWithinService: conversation.isWithinService,
      nearestStoreId: conversation.nearestStoreId,
      humanWaitingSince:
        conversation.humanRequestedAt && !conversation.humanRepliedAt && !conversation.humanClosedAt
          ? new Date(conversation.humanRequestedAt).toISOString()
          : null,
      humanSeen: !!conversation.humanSeenAt,
    };
  }

  private mapMessageToDto(message: any): MessageDto {
    return {
      id: message.id,
      tenantId: message.tenantId,
      conversationId: message.conversationId,
      direction: message.direction as MessageDirection,
      kind: message.kind as MessageKind,
      text: message.text,
      payloadJson: message.payloadJson as Record<string, unknown> | null,
      senderUserId: message.senderUserId,
      senderName: message.sender?.name,
      externalId: message.externalId,
      createdAt: message.createdAt.toISOString(),
    };
  }
}

export const inboxService = new InboxService();

