import prisma from '../db/prisma';
import { AppError } from '../middleware/error-handler';
import { createLogger } from '../logger';
import {
  OrderDto,
  OrderStatus,
  ConfirmOrderDto,
  OrderListQueryDto,
  PrintJobPayload,
} from '@whatres/shared';
import { Prisma } from '@prisma/client';
import { chatbotService } from './chatbot.service';
import { whatsappService } from './whatsapp.service';
import { whatsappProviderService } from './whatsapp-provider.service';
import { whatsappConfigService } from './whatsapp-config.service';
import { TEMPLATES, TYPED_ADDRESS_NOTE } from './message-templates';
import { orderPaymentService } from './order-payment.service';
import { posIntegrationService } from './pos-integration.service';
import { inboxService } from './inbox.service';
import { billingService } from './billing.service';

const logger = createLogger();

export class OrderService {
  // ==================== CRUD ====================

  async getOrders(
    tenantId: string,
    query: OrderListQueryDto
  ): Promise<{ orders: OrderDto[]; total: number }> {
    const where: Prisma.OrderWhereInput = { tenantId };

    if (query.status) {
      where.status = query.status;
    }
    if (query.conversationId) {
      where.conversationId = query.conversationId;
    }

    const [orders, total] = await Promise.all([
      prisma.order.findMany({
        where,
        include: {
          items: true,
          store: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: query.limit || 50,
        skip: query.offset || 0,
      }),
      prisma.order.count({ where }),
    ]);

    return {
      orders: orders.map((o) => this.mapToDto(o)),
      total,
    };
  }

  async getOrder(tenantId: string, orderId: string): Promise<OrderDto> {
    const order = await prisma.order.findFirst({
      where: { id: orderId, tenantId },
      include: {
        items: true,
        store: { select: { id: true, name: true } },
      },
    });

    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    return this.mapToDto(order);
  }

  async getOrderByConversation(
    tenantId: string,
    conversationId: string,
    status?: OrderStatus
  ): Promise<OrderDto | null> {
    const where: Prisma.OrderWhereInput = {
      tenantId,
      conversationId,
    };

    if (status) {
      where.status = status;
    }

    const order = await prisma.order.findFirst({
      where,
      include: {
        items: true,
        store: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return order ? this.mapToDto(order) : null;
  }

  // ==================== PENDING CONFIRMATION ====================

  /**
   * Move order to PENDING_CONFIRMATION status (customer submitted, awaiting restaurant approval).
   * Called by conversation flow after payment is completed.
   */
  async setPendingConfirmation(
    tenantId: string,
    orderId: string,
    dto: ConfirmOrderDto,
  ): Promise<OrderDto> {
    const order = await prisma.order.findFirst({
      where: { id: orderId, tenantId },
      include: {
        items: true,
        conversation: true,
      },
    });

    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    if (order.status !== 'DRAFT') {
      throw new AppError(400, 'INVALID_STATUS', `Cannot set pending for order with status ${order.status}`);
    }

    // Get next order number
    const orderNumber = await this.getNextOrderNumber(tenantId);

    // Determine storeId
    let storeId = order.storeId;
    if (!storeId) {
      if (order.conversation.nearestStoreId) {
        storeId = order.conversation.nearestStoreId;
      } else {
        const defaultStore = await prisma.store.findFirst({
          where: { tenantId, isActive: true },
          orderBy: { createdAt: 'asc' },
        });
        storeId = defaultStore?.id || null;
      }
    }

    const updatedOrder = await prisma.order.update({
      where: { id: orderId },
      data: {
        status: 'PENDING_CONFIRMATION',
        orderNumber,
        storeId,
        paymentMethod: dto.paymentMethod || order.paymentMethod,
        deliveryAddress: dto.deliveryAddress || order.deliveryAddress,
        notes: dto.notes || order.notes,
        customerPhone: order.conversation.customerPhone,
        customerName: order.conversation.customerName,
      },
      include: {
        items: true,
        store: { select: { id: true, name: true } },
      },
    });

    logger.info(
      { tenantId, orderId, orderNumber, storeId },
      'Order set to PENDING_CONFIRMATION',
    );

    // Push order to POS if integration is configured (non-blocking)
    posIntegrationService.pushOrder(tenantId, orderId).catch((err) => {
      logger.error({ tenantId, orderId, error: err.message }, 'POS pushOrder failed');
    });

    // Send WhatsApp notification to configured phones (non-blocking)
    this.sendOrderNotification(tenantId, updatedOrder, order.conversation).catch((err) => {
      logger.error({ tenantId, orderId, error: err.message }, 'Order notification failed');
    });

    return this.mapToDto(updatedOrder);
  }

  // ==================== CONFIRM (Restaurant Approval) ====================

  /**
   * Confirm order (called by restaurant/admin from panel).
   * Only works on PENDING_CONFIRMATION orders.
   * Sends WhatsApp notification to customer and creates print jobs.
   */
  async confirmOrder(
    tenantId: string,
    orderId: string,
    dto: ConfirmOrderDto
  ): Promise<OrderDto> {
    const order = await prisma.order.findFirst({
      where: { id: orderId, tenantId },
      include: {
        items: true,
        conversation: true,
      },
    });

    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    if (order.status !== 'PENDING_CONFIRMATION') {
      throw new AppError(400, 'INVALID_STATUS', `Cannot confirm order with status ${order.status}. Order must be in PENDING_CONFIRMATION.`);
    }

    // Update order
    const confirmedOrder = await prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: orderId },
        data: {
          status: 'CONFIRMED',
          confirmedAt: new Date(),
          deliveryAddress: dto.deliveryAddress || order.deliveryAddress,
          paymentMethod: dto.paymentMethod || order.paymentMethod,
          notes: dto.notes || order.notes,
        },
        include: {
          items: true,
          store: { select: { id: true, name: true } },
        },
      });

      // Create print jobs
      await this.createPrintJobs(tx, tenantId, updated);

      return updated;
    });

    // Count this toward the tenant's monthly order quota. Additions to an
    // existing order don't count as a new order. Failures here must never block
    // the confirmation, so we swallow errors.
    if (!confirmedOrder.parentOrderId) {
      try {
        await billingService.incrementOrderUsage(tenantId);
      } catch (error) {
        logger.error({ error, tenantId, orderId }, 'Failed to increment order usage counter');
      }
    }

    // Send WhatsApp notification to customer
    try {
      const isAddition = !!confirmedOrder.parentOrderId;
      const message = isAddition
        ? TEMPLATES.additionApproved(confirmedOrder.orderNumber || 0)
        : TEMPLATES.restaurantApproved(confirmedOrder.orderNumber || 0);
      await whatsappService.sendText(tenantId, order.conversationId, message);
    } catch (error) {
      logger.error({ error, tenantId, orderId }, 'Failed to send confirmation notification to customer');
    }

    logger.info(
      { tenantId, orderId, orderNumber: confirmedOrder.orderNumber },
      'Order confirmed by restaurant and customer notified',
    );

    return this.mapToDto(confirmedOrder);
  }

  // ==================== UPDATE STATUS ====================

  async updateOrderStatus(
    tenantId: string,
    orderId: string,
    status: OrderStatus
  ): Promise<OrderDto> {
    const order = await prisma.order.update({
      where: { id: orderId, tenantId },
      data: { status },
      include: {
        items: true,
        store: { select: { id: true, name: true } },
      },
    });

    // Send notification for status change (system message in DB)
    await chatbotService.sendOrderStatusNotification(tenantId, orderId, status);

    // Send real WhatsApp message to customer
    if (order.conversationId && order.orderNumber) {
      const messageMap: Partial<Record<OrderStatus, string>> = {
        PREPARING: TEMPLATES.orderPreparing(order.orderNumber),
        READY: TEMPLATES.orderReady(order.orderNumber),
        DELIVERED: TEMPLATES.orderDelivered(order.orderNumber),
        CANCELLED: TEMPLATES.orderCancelledNotification(order.orderNumber),
      };

      const whatsappMessage = messageMap[status];
      if (whatsappMessage) {
        try {
          await whatsappService.sendText(tenantId, order.conversationId, whatsappMessage);

          // Send satisfaction survey after delivery
          if (status === 'DELIVERED') {
            await this.sendSurvey(tenantId, order.conversationId, orderId, order.orderNumber);

            // Track broadcast conversion (async, non-blocking)
            import('./broadcast.service').then(({ broadcastService }) => {
              broadcastService.trackConversion(tenantId, order.customerPhone || '').catch(() => {});
            }).catch(() => {});

            // Learn customer preferences from delivered order (async, non-blocking)
            if (order.customerPhone) {
              import('./nlu/preferences.service').then(({ preferencesService }) => {
                preferencesService.learnFromOrder(
                  tenantId,
                  order.customerPhone!,
                  order.items.map((i: any) => ({
                    menuItemId: i.menuItemId,
                    menuItemName: i.menuItemName,
                    qty: i.qty,
                    optionsJson: i.optionsJson,
                    notes: i.notes,
                  })),
                  order.notes
                ).catch(() => {});
              }).catch(() => {});
            }
          }
        } catch (error) {
          logger.error({ error, tenantId, orderId, status }, 'Failed to send status update WhatsApp message');
        }
      }
    }

    logger.info({ tenantId, orderId, status }, 'Order status updated');
    return this.mapToDto(order);
  }

  // ==================== PRINT JOBS ====================

  private async createPrintJobs(
    tx: Prisma.TransactionClient,
    tenantId: string,
    order: any
  ): Promise<void> {
    const basePayload = {
      orderNumber: order.orderNumber,
      timestamp: new Date().toISOString(),
      storeName: order.store?.name || null,
      items: order.items.map((item: any) => ({
        name: item.menuItemName,
        qty: item.qty,
        options: (item.optionsJson as any[])?.map((o) => o.optionName) || [],
        notes: item.notes,
      })),
      notes: order.notes,
    };

    // Kitchen receipt
    const kitchenPayload: PrintJobPayload = {
      ...basePayload,
    };

    await tx.printJob.create({
      data: {
        tenantId,
        orderId: order.id,
        type: 'KITCHEN',
        status: 'PENDING',
        payloadJson: kitchenPayload as any,
      },
    });

    // Courier receipt
    const courierPayload: PrintJobPayload = {
      ...basePayload,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      deliveryAddress: order.deliveryAddress,
      paymentMethod: order.paymentMethod,
      totalPrice: Number(order.totalPrice),
    };

    await tx.printJob.create({
      data: {
        tenantId,
        orderId: order.id,
        type: 'COURIER',
        status: 'PENDING',
        payloadJson: courierPayload as any,
      },
    });
  }

  async reprintOrder(
    tenantId: string,
    orderId: string,
    type: 'KITCHEN' | 'COURIER'
  ): Promise<void> {
    const order = await prisma.order.findFirst({
      where: { id: orderId, tenantId },
      include: {
        items: true,
        store: { select: { name: true } },
      },
    });

    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    if (order.status === 'DRAFT') {
      throw new AppError(400, 'INVALID_STATUS', 'Cannot reprint draft order');
    }

    const payload: PrintJobPayload = {
      orderNumber: order.orderNumber || 0,
      timestamp: new Date().toISOString(),
      storeName: order.store?.name || null,
      items: order.items.map((item) => ({
        name: item.menuItemName,
        qty: item.qty,
        options: (item.optionsJson as any[])?.map((o: any) => o.optionName) || [],
        notes: item.notes,
      })),
      notes: order.notes,
      ...(type === 'COURIER'
        ? {
            customerName: order.customerName,
            customerPhone: order.customerPhone,
            deliveryAddress: order.deliveryAddress,
            paymentMethod: order.paymentMethod,
            totalPrice: Number(order.totalPrice),
          }
        : {}),
    };

    await prisma.printJob.create({
      data: {
        tenantId,
        orderId,
        type,
        status: 'PENDING',
        payloadJson: payload as any,
      },
    });

    logger.info({ tenantId, orderId, type }, 'Reprint job created');
  }

  // ==================== ORDER ADDITIONS & REJECTION ====================

  async findActiveOrderForConversation(
    tenantId: string,
    conversationId: string,
  ): Promise<OrderDto | null> {
    const order = await prisma.order.findFirst({
      where: {
        tenantId,
        conversationId,
        status: { in: ['PENDING_CONFIRMATION', 'CONFIRMED', 'PREPARING', 'READY'] },
        parentOrderId: null,
      },
      include: { items: true, store: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return order ? this.mapToDto(order) : null;
  }

  async addItemsToOrder(
    tenantId: string,
    orderId: string,
    items: Array<{
      menuItemId: string;
      menuItemName: string;
      qty: number;
      unitPrice: number;
      optionsJson: any;
      extrasJson: any;
      notes: string | null;
    }>,
  ): Promise<OrderDto> {
    const order = await prisma.order.findFirst({
      where: { id: orderId, tenantId },
      include: { items: true, store: { select: { id: true, name: true } } },
    });

    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    if (!['PENDING_CONFIRMATION', 'CONFIRMED', 'PREPARING', 'READY'].includes(order.status)) {
      throw new AppError(400, 'INVALID_STATUS', `Cannot add items to order with status ${order.status}`);
    }

    const addedAt = new Date();

    const result = await prisma.$transaction(async (tx) => {
      for (const item of items) {
        await tx.orderItem.create({
          data: {
            orderId,
            menuItemId: item.menuItemId,
            menuItemName: item.menuItemName,
            qty: item.qty,
            unitPrice: item.unitPrice,
            optionsJson: item.optionsJson || undefined,
            extrasJson: item.extrasJson || undefined,
            notes: item.notes,
            addedAt,
          },
        });
      }

      const allItems = await tx.orderItem.findMany({ where: { orderId } });
      const newTotal = allItems.reduce(
        (sum, i) => sum + Number(i.unitPrice) * i.qty, 0
      );

      const updated = await tx.order.update({
        where: { id: orderId },
        data: { totalPrice: newTotal },
        include: { items: true, store: { select: { id: true, name: true } } },
      });

      // Kitchen print job for added items only
      const additionPayload: PrintJobPayload = {
        orderNumber: updated.orderNumber || 0,
        timestamp: addedAt.toISOString(),
        storeName: (updated as any).store?.name || null,
        items: items.map((i) => ({
          name: i.menuItemName,
          qty: i.qty,
          options: (i.optionsJson as any[])?.map((o: any) => o.optionName) || [],
          notes: i.notes,
        })),
        notes: `EKLEME - Siparis #${updated.orderNumber}`,
      };

      await tx.printJob.create({
        data: {
          tenantId,
          orderId,
          type: 'KITCHEN',
          status: 'PENDING',
          payloadJson: additionPayload as any,
        },
      });

      return updated;
    });

    logger.info(
      { tenantId, orderId, addedItemsCount: items.length, newTotal: Number(result.totalPrice) },
      'Items added to existing order',
    );

    return this.mapToDto(result);
  }

  async createAdditionDraft(
    tenantId: string,
    conversationId: string,
    parentOrderId: string,
  ): Promise<OrderDto> {
    const parentOrder = await prisma.order.findFirst({
      where: { id: parentOrderId, tenantId },
    });
    if (!parentOrder) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Parent order not found');
    }

    const draft = await prisma.order.create({
      data: {
        tenantId,
        conversationId,
        parentOrderId,
        status: 'DRAFT',
        totalPrice: 0,
        storeId: parentOrder.storeId,
        customerPhone: parentOrder.customerPhone,
        customerName: parentOrder.customerName,
        deliveryAddress: parentOrder.deliveryAddress,
      },
      include: { items: true, store: { select: { id: true, name: true } } },
    });

    logger.info({ tenantId, parentOrderId, childOrderId: draft.id }, 'Addition draft created');
    return this.mapToDto(draft);
  }

  async rejectOrder(
    tenantId: string,
    orderId: string,
    reason: string,
    /** byCustomer: the customer cancelled from the chat — same refund path, "iptal edildi" wording */
    opts: { byCustomer?: boolean } = {},
  ): Promise<OrderDto> {
    const order = await prisma.order.findFirst({
      where: { id: orderId, tenantId },
      include: { items: true, conversation: true, orderPayments: true },
    });

    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    if (order.status !== 'PENDING_CONFIRMATION') {
      throw new AppError(400, 'INVALID_STATUS', `Cannot reject order with status ${order.status}`);
    }

    // Atomic: the status (and, for a customer cancel, "not sent to the POS
    // yet") is checked in the same write — the POS push starts in the
    // background when the order goes to PENDING_CONFIRMATION (review 28.11).
    const claimed = await prisma.order.updateMany({
      where: {
        id: orderId,
        tenantId,
        status: 'PENDING_CONFIRMATION',
        ...(opts.byCustomer ? { externalOrderId: null } : {}),
      },
      data: { status: 'CANCELLED', rejectionReason: reason },
    });
    if (claimed.count !== 1) {
      throw new AppError(409, 'ORDER_STATE_CHANGED', 'Order status changed before the reject was applied');
    }
    const updated = await prisma.order.findFirstOrThrow({
      where: { id: orderId, tenantId },
      include: { items: true, store: { select: { id: true, name: true } } },
    });

    // The restaurant learns that the CUSTOMER cancelled (kitchen must not cook it).
    if (opts.byCustomer) {
      await this.notifyStaff(
        tenantId,
        `*MÜŞTERİ SİPARİŞİ İPTAL ETTİ #${updated.orderNumber || 0}*\n\nMüşteri: ${order.conversation?.customerName || order.customerPhone || ''}\nTelefon: ${order.customerPhone || ''}\nSiparişi sohbetten iptal etti; hazırlamayın.`,
        `#${updated.orderNumber || 0} IPTAL (musteri)`,
      ).catch((error) => logger.warn({ error, tenantId, orderId }, 'Customer-cancel staff notice failed'));
    }

    // Send WhatsApp notification
    try {
      const orderNumber = updated.orderNumber || 0;
      const isAddition = !!updated.parentOrderId;
      const message = opts.byCustomer
        ? `*Siparişiniz iptal edildi.*\n\nSipariş No: #${orderNumber}\n\nYeni sipariş için istediğiniz ürünleri yazabilirsiniz.`
        : isAddition
          ? TEMPLATES.additionRejected(orderNumber, reason)
          : TEMPLATES.orderRejected(orderNumber, reason);
      await whatsappService.sendText(tenantId, order.conversationId, message);
    } catch (error) {
      logger.error({ error, tenantId, orderId }, 'Failed to send rejection notification');
    }

    // Initiate refund for card payment
    const successfulCardPayment = (order.orderPayments as any[]).find(
      (p) => p.method === 'CREDIT_CARD' && p.status === 'SUCCESS'
    );
    if (successfulCardPayment) {
      try {
        await orderPaymentService.initiateRefund(tenantId, successfulCardPayment.id);
        // Notify customer about refund
        try {
          await whatsappService.sendText(
            tenantId,
            order.conversationId,
            TEMPLATES.refundInitiated(updated.orderNumber || 0),
          );
        } catch (_) { /* ignore */ }
      } catch (error) {
        logger.error({ error, tenantId, orderId, paymentId: successfulCardPayment.id }, 'Failed to initiate refund');
      }
    }

    logger.info({ tenantId, orderId, reason }, 'Order rejected');
    return this.mapToDto(updated);
  }

  // ==================== HELPERS ====================

  private async getNextOrderNumber(tenantId: string): Promise<number> {
    // Atomik siparis numarasi - race condition onleme
    const result = await prisma.$queryRaw<Array<{ next_number: bigint }>>`
      SELECT COALESCE(MAX("orderNumber"), 0) + 1 AS next_number
      FROM orders
      WHERE "tenantId" = ${tenantId}
    `;
    return Number(result[0]?.next_number) || 1;
  }

  /**
   * A notice to the restaurant's notify phones: rich text first, the approved
   * 'order_alert' template as fallback when the 24h window is closed (the
   * template carries only `templateParam`). Used for "customer wants a
   * person" and "customer cancelled" (review 28.11: text-only notices were
   * silently lost outside the window).
   */
  async notifyStaff(tenantId: string, message: string, templateParam: string): Promise<number> {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { orderNotifyPhones: true } });
    const phones = tenant?.orderNotifyPhones ?? [];
    if (phones.length === 0) {
      logger.warn({ tenantId }, 'No order notify phones — staff notice not sent');
      return 0;
    }
    const waConfig = await whatsappConfigService.getDecryptedConfig(tenantId);
    if (!waConfig) {
      logger.warn({ tenantId }, 'WhatsApp config not found, staff notice not sent');
      return 0;
    }
    const cfg = { phoneNumberId: waConfig.phoneNumberId, accessToken: waConfig.accessToken };
    let sent = 0;
    for (const phone of phones) {
      try {
        await whatsappProviderService.sendTextWithConfig(phone, message, cfg);
        sent += 1;
      } catch (textErr: unknown) {
        try {
          await whatsappProviderService.sendTemplateWithConfig(
            phone,
            'order_alert',
            'tr',
            [{ type: 'body', parameters: [{ type: 'text', text: templateParam.slice(0, 60) }] }],
            cfg,
          );
          sent += 1;
        } catch (templateErr: unknown) {
          logger.error(
            { tenantId, phone, textError: String(textErr), templateError: String(templateErr) },
            'Staff notice failed via both text and template',
          );
        }
      }
    }
    return sent;
  }

  private async sendOrderNotification(tenantId: string, order: any, conversation: any): Promise<void> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { orderNotifyPhones: true },
    });

    if (!tenant?.orderNotifyPhones?.length) return;

    // Build order summary
    const items = order.items.map((i: any) => `${i.qty}x ${i.menuItemName} - ${Number(i.unitPrice) * i.qty} TL`).join('\n');
    const customerName = conversation.customerName || conversation.customerPhone;
    const customerPhone = conversation.customerPhone;

    // A written-address order (customer shared no pin) is flagged in its notes.
    // Its coordinates were cleared, so no stale map link from an older pin.
    const typedAddress = typeof order.notes === 'string' && order.notes.includes(TYPED_ADDRESS_NOTE);

    let mapsLink = '';
    if (!typedAddress && conversation.customerLat && conversation.customerLng) {
      mapsLink = `\nKonum: https://maps.google.com/?q=${conversation.customerLat},${conversation.customerLng}`;
    }

    const deliveryAddr = order.deliveryAddress ? `\nAdres: ${order.deliveryAddress}` : '';
    // Staff must see special requests ("Ozel istek: ...") and delivery notes.
    const notesLine = order.notes ? `\nNot: ${order.notes}` : '';
    const verifyLine = typedAddress
      ? '\n*DİKKAT: Konum paylaşılmadı, yazılı adres - teslimat bölgesini teyit edin.*'
      : '';

    // Text labels replace the emoji that used to carry the meaning here.
    const message = `*YENİ SİPARİŞ #${order.orderNumber}*\n\nMüşteri: ${customerName}\nTelefon: ${customerPhone}\n\n*Ürünler:*\n${items}\n\n*Toplam: ${Number(order.totalPrice)} TL*${deliveryAddr}${mapsLink}${notesLine}${verifyLine}`;

    // Get WhatsApp credentials for sending
    const waConfig = await whatsappConfigService.getDecryptedConfig(tenantId);
    if (!waConfig) {
      logger.warn({ tenantId }, 'WhatsApp config not found, skipping order notifications');
      return;
    }

    const tenantConfig = {
      phoneNumberId: waConfig.phoneNumberId,
      accessToken: waConfig.accessToken,
    };

    // Send text message first for the rich details (customer, items,
    // address, maps link). Text sends require an open 24h window between
    // the notify phone and the WhatsApp Business account — for restaurant
    // staff phones this is usually the case since they interact with the
    // bot regularly. If text fails (window closed), we fall back to the
    // approved template which has no window restriction but only carries
    // the order number.
    //
    // IMPORTANT: Do NOT swap the order back to template-first. The template
    // only has a single {{1}} parameter (order number) and will silently
    // succeed, hiding the rich details the user expects. User reported
    // 2026-04-15: "eskiden konum falan geliyordu şimdi gelmiyor" — bug
    // caused by template-first path never reaching the text fallback.
    for (const phone of tenant.orderNotifyPhones) {
      try {
        await whatsappProviderService.sendTextWithConfig(phone, message, tenantConfig);
        logger.info(
          { tenantId, phone, orderNumber: order.orderNumber, method: 'text' },
          'Order notification sent (rich text)',
        );
      } catch (textErr: unknown) {
        const textMsg = textErr instanceof Error ? textErr.message : String(textErr);
        logger.warn(
          { tenantId, phone, error: textMsg },
          'Rich text notification failed (likely 24h window closed), falling back to template',
        );
        try {
          await whatsappProviderService.sendTemplateWithConfig(
            phone,
            'order_alert',
            'tr',
            [{ type: 'body', parameters: [{ type: 'text', text: `#${order.orderNumber}` }] }],
            tenantConfig,
          );
          logger.info(
            { tenantId, phone, orderNumber: order.orderNumber, method: 'template' },
            'Order notification sent (template fallback)',
          );
        } catch (templateErr: unknown) {
          const tmplMsg = templateErr instanceof Error ? templateErr.message : String(templateErr);
          logger.error(
            { tenantId, phone, textError: textMsg, templateError: tmplMsg },
            'Failed to send order notification via both text and template',
          );
        }
      }
    }
  }

  private mapToDto(order: any): OrderDto {
    return {
      id: order.id,
      tenantId: order.tenantId,
      conversationId: order.conversationId,
      storeId: order.storeId || null,
      storeName: order.store?.name || null,
      orderNumber: order.orderNumber,
      status: order.status as OrderStatus,
      totalPrice: Number(order.totalPrice),
      notes: order.notes,
      customerPhone: order.customerPhone,
      customerName: order.customerName,
      deliveryAddress: order.deliveryAddress,
      paymentMethod: order.paymentMethod,
      items: order.items.map((item: any) => ({
        id: item.id,
        orderId: item.orderId,
        menuItemId: item.menuItemId,
        menuItemName: item.menuItemName,
        qty: item.qty,
        unitPrice: Number(item.unitPrice),
        optionsJson: item.optionsJson,
        extrasJson: item.extrasJson,
        notes: item.notes,
        addedAt: item.addedAt?.toISOString() || null,
      })),
      parentOrderId: order.parentOrderId || null,
      rejectionReason: order.rejectionReason || null,
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
      confirmedAt: order.confirmedAt?.toISOString() || null,
    };
  }

  /**
   * Send satisfaction survey after delivery
   */
  private async sendSurvey(
    tenantId: string,
    conversationId: string,
    orderId: string,
    orderNumber: number,
  ): Promise<void> {
    try {
      // Small delay so delivered message arrives first
      await new Promise((r) => setTimeout(r, 2000));

      // Store survey context in flowMetadata
      await prisma.conversation.update({
        where: { id: conversationId },
        data: {
          flowSubState: 'SURVEY_RATING',
          flowMetadata: JSON.stringify({ surveyOrderId: orderId, surveyOrderNumber: orderNumber }),
        },
      });

      // Send survey buttons
      await whatsappService.sendInteractiveButtons(
        tenantId,
        conversationId,
        TEMPLATES.surveyAsk(orderNumber),
        TEMPLATES.surveyButtons.buttons,
      );
    } catch (error) {
      logger.warn({ error, tenantId, orderId }, 'Failed to send satisfaction survey');
    }
  }
}

export const orderService = new OrderService();

