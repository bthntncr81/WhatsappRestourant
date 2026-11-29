import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { ApiResponse, OrderDto, PrintJobDto } from '@whatres/shared';
import { orderService } from '../services/order.service';
import { customerService, CustomerDetailDto } from '../services/customer.service';
import { printJobService } from '../services/print-job.service';
import { posIntegrationService, PosFailureAlert } from '../services/pos-integration.service';
import { requireAuth, requireRole } from '../middleware/auth.middleware';
import { AppError } from '../middleware/error-handler';

const router = Router();

router.use(requireAuth);
router.use(requireRole(['OWNER', 'ADMIN', 'AGENT']));

// Validation schemas
const orderQuerySchema = z.object({
  status: z
    .enum(['DRAFT', 'PENDING_CONFIRMATION', 'CONFIRMED', 'PREPARING', 'READY', 'DELIVERED', 'CANCELLED'])
    .optional(),
  conversationId: z.string().optional(),
  limit: z.coerce.number().min(1).max(100).optional(),
  offset: z.coerce.number().min(0).optional(),
});

const confirmOrderSchema = z.object({
  deliveryAddress: z.string().optional(),
  paymentMethod: z.string().optional(),
  notes: z.string().optional(),
});

const updateStatusSchema = z.object({
  status: z.enum([
    'DRAFT',
    'PENDING_CONFIRMATION',
    'CONFIRMED',
    'PREPARING',
    'READY',
    'DELIVERED',
    'CANCELLED',
  ]),
});

const reprintSchema = z.object({
  type: z.enum(['KITCHEN', 'COURIER']),
});

/**
 * GET /orders
 * List orders
 */
router.get(
  '/',
  async (req: Request, res: Response<ApiResponse<{ orders: OrderDto[]; total: number }>>, next: NextFunction) => {
    try {
      const validation = orderQuerySchema.safeParse(req.query);
      if (!validation.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid query', {
          errors: validation.error.flatten().fieldErrors,
        });
      }

      const result = await orderService.getOrders(req.tenantId!, validation.data);
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /orders/pos-alerts
 * Open orders that never reached the POS (all retries failed, last 24 h) — the panel shell rings for them.
 */
router.get('/pos-alerts', async (req: Request, res: Response<ApiResponse<PosFailureAlert[]>>, next: NextFunction) => {
  try {
    res.json({ success: true, data: await posIntegrationService.listPosFailures(req.tenantId!) });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /orders/:id/pos-ack
 * "Elle girdim" on the panel POS band: the order was entered into the POS by
 * hand, its alert stops. OWNER / ADMIN / AGENT, tenant-scoped.
 */
router.post(
  '/:id/pos-ack',
  requireRole(['OWNER', 'ADMIN', 'AGENT']),
  async (req: Request, res: Response<ApiResponse<{ acknowledgedAt: string }>>, next: NextFunction) => {
    try {
      res.json({ success: true, data: await posIntegrationService.acknowledgePosFailure(req.tenantId!, req.params.id) });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /orders/customer/:phone
 * Get customer details aggregated by phone number
 */
const customerPhoneSchema = z.object({
  phone: z.string().min(10).max(20),
});

router.get(
  '/customer/:phone',
  async (req: Request, res: Response<ApiResponse<CustomerDetailDto>>, next: NextFunction) => {
    try {
      const validation = customerPhoneSchema.safeParse(req.params);
      if (!validation.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid phone number', {
          errors: validation.error.flatten().fieldErrors,
        });
      }

      const details = await customerService.getCustomerDetails(
        req.tenantId!,
        validation.data.phone,
      );
      res.json({ success: true, data: details });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /orders/:id
 * Get single order
 */
router.get(
  '/:id',
  async (req: Request, res: Response<ApiResponse<OrderDto>>, next: NextFunction) => {
    try {
      const order = await orderService.getOrder(req.tenantId!, req.params.id);
      res.json({ success: true, data: order });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /orders/:id/confirm
 * Confirm order and create print jobs
 */
router.post(
  '/:id/confirm',
  async (req: Request, res: Response<ApiResponse<OrderDto>>, next: NextFunction) => {
    try {
      const validation = confirmOrderSchema.safeParse(req.body);
      if (!validation.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', {
          errors: validation.error.flatten().fieldErrors,
        });
      }

      const order = await orderService.confirmOrder(req.tenantId!, req.params.id, validation.data);
      res.json({ success: true, data: order, message: 'Order confirmed' });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * PATCH /orders/:id/status
 * Update order status
 */
router.patch(
  '/:id/status',
  async (req: Request, res: Response<ApiResponse<OrderDto>>, next: NextFunction) => {
    try {
      const validation = updateStatusSchema.safeParse(req.body);
      if (!validation.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', {
          errors: validation.error.flatten().fieldErrors,
        });
      }

      const order = await orderService.updateOrderStatus(
        req.tenantId!,
        req.params.id,
        validation.data.status
      );
      res.json({ success: true, data: order });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /orders/:id/reprint
 * Create reprint job
 */
router.post(
  '/:id/reprint',
  async (req: Request, res: Response<ApiResponse<void>>, next: NextFunction) => {
    try {
      const validation = reprintSchema.safeParse(req.body);
      if (!validation.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', {
          errors: validation.error.flatten().fieldErrors,
        });
      }

      await orderService.reprintOrder(req.tenantId!, req.params.id, validation.data.type);
      res.json({ success: true, message: 'Reprint job created' });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /orders/:id/reject
 * Reject a pending order with reason
 */
const rejectOrderSchema = z.object({
  reason: z.string().min(1).max(500),
});

router.post(
  '/:id/reject',
  async (req: Request, res: Response<ApiResponse<OrderDto>>, next: NextFunction) => {
    try {
      const validation = rejectOrderSchema.safeParse(req.body);
      if (!validation.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', {
          errors: validation.error.flatten().fieldErrors,
        });
      }

      const order = await orderService.rejectOrder(
        req.tenantId!,
        req.params.id,
        validation.data.reason
      );
      res.json({ success: true, data: order });
    } catch (error) {
      next(error);
    }
  }
);

export const orderRouter = router;


