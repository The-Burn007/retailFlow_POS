import Fastify, { type FastifyInstance } from 'fastify';
import { registerApiRoutes, type ApiRouteOptions } from './routes/api.ts';

export async function createApiApp(options: ApiRouteOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    trustProxy: true,
    bodyLimit: 4 * 1024 * 1024,
  });

  await registerApiRoutes(app, options);
  return app;
}
