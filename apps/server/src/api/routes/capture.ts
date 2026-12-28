import type { FastifyInstance } from 'fastify';
import type { CaptureStatus } from '@flow/shared';

/** Read-only status of the order-flow capture (behind the app login like every /api route). */
export function captureRoutes(app: FastifyInstance, status: () => CaptureStatus | { enabled: false }): void {
  app.get('/api/capture/status', async () => status());
}
