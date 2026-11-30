import 'dotenv/config';
import path from 'path';
import { fileURLToPath } from 'url';
import Fastify from 'fastify';
import middie from '@fastify/middie';
import fastifyStatic from '@fastify/static';
import { registerApiRoutes } from './src/server/routes/api.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT ?? 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function startServer(): Promise<void> {
  const app = Fastify({
    logger: {
      level: IS_PRODUCTION ? 'info' : 'warn',
    },
    trustProxy: true,
    bodyLimit: 4 * 1024 * 1024,
  });

  // Register Fastify REST API endpoints first
  await registerApiRoutes(app);

  if (!IS_PRODUCTION) {
    // Development mode: mount Vite middleware inside Fastify
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    await app.register(middie);
    app.use((req, res, next) => {
      if (req.url && (req.url === '/api' || req.url.startsWith('/api/'))) {
        next();
        return;
      }
      vite.middlewares(req, res, next);
    });
  } else {
    // Production mode: serve compiled static Vite bundle
    const distDir = path.resolve(__dirname, 'dist');
    await app.register(fastifyStatic, {
      root: distDir,
      prefix: '/',
    });

    app.setNotFoundHandler(async (request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'API route not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  await app.listen({ port: PORT, host: '0.0.0.0' });
  console.log(`RetailFlow POS server listening on http://0.0.0.0:${PORT}`);
}

startServer().catch((error) => {
  console.error('Failed to start RetailFlow POS server:', error);
  process.exit(1);
});
