import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { json, text, urlencoded } from 'express';
import { securityHeaders } from './common/security/security-headers';
import { checkProductionEnv } from './common/security/env-check';

// Ensure BigInt (e.g. ActivityLog ID) serializes cleanly to JSON string
(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};

async function bootstrap() {
  // Refuse to start in production with missing or weak secrets / open CORS.
  checkProductionEnv();
  const isProduction = process.env.NODE_ENV === 'production';

  const app = await NestFactory.create(AppModule);
  const http = app.getHttpAdapter().getInstance();
  http.disable('x-powered-by');
  // Behind a load balancer / reverse proxy, trust it for the client address (rate limits use it).
  if (process.env.TRUST_PROXY) {
    const hops = Number(process.env.TRUST_PROXY);
    http.set('trust proxy', Number.isFinite(hops) ? hops : process.env.TRUST_PROXY);
  }
  app.use(securityHeaders(isProduction));

  // Request body limit (base64 logos and institutional assets fit well within this).
  const bodyLimit = process.env.BODY_LIMIT || '10mb';
  // ADMS biometric devices (eSSL / ZKTeco) POST plain-text ATTLOG payloads.
  app.use('/api/v1/hr/attendance/iclock', text({ type: '*/*', limit: bodyLimit }));
  app.use('/iclock', text({ type: '*/*', limit: bodyLimit }));
  // Razorpay webhooks are signed over the exact request bytes, so keep a copy of the raw body for them only.
  app.use(json({
    limit: bodyLimit,
    verify: (req: any, _res, buf) => {
      if (typeof req.originalUrl === 'string' && req.originalUrl.includes('/payments/razorpay/webhook/')) req.rawBody = Buffer.from(buf);
    },
  }));
  app.use(urlencoded({ extended: true, limit: bodyLimit }));

  // CORS Configuration: Dynamic whitelist supporting development, production domains, and env overrides
  const envAllowed = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim())
    : [];

  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (mobile clients, curl, server-to-server)
      if (!origin) return callback(null, true);

      // Production: only the exact origins listed in ALLOWED_ORIGINS.
      if (isProduction) {
        return callback(null, envAllowed.includes(origin));
      }

      const isAllowed =
        /^https?:\/\/(?:[a-zA-Z0-9-]+\.)*localhost:5173$/.test(origin) ||
        /^https?:\/\/127\.0\.0\.1:5173$/.test(origin) ||
        /^https?:\/\/(?:localhost|127\.0\.0\.1):(3000|3001)$/.test(origin) ||
        /^https?:\/\/(?:[a-zA-Z0-9-]+\.)*unilms\.(?:com|io|in|app)$/.test(origin) ||
        envAllowed.includes(origin);

      if (isAllowed) {
        return callback(null, true);
      }

      // Reject non-whitelisted origins gracefully without throwing server exceptions
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Tenant-Code',
      'X-Tenant-ID',
      'X-Tenant-Domain',
      'x-tenant-code',
      'x-tenant-id',
      'x-tenant-domain',
      'X-API-Key',
      'x-api-key',
      'X-Supervisor-Token',
      'x-supervisor-token',
      'Accept',
      'Origin',
      'X-Requested-With',
    ],
    exposedHeaders: ['X-Skipped-No-Uan'],
  });

  // Global prefix for all API endpoints
  app.setGlobalPrefix('api/v1');

  // Global Validation Pipe for DTOs
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
    }),
  );

  // Global Response Envelope Interceptor
  app.useGlobalInterceptors(new TransformInterceptor());

  // Global Exception Filter for symmetrical error structures
  app.useGlobalFilters(new HttpExceptionFilter());

  // Swagger OpenAPI Documentation
  const config = new DocumentBuilder()
    .setTitle('UniLMS Multi-Tenant Enterprise API')
    .setDescription('Unified REST API for UniLMS SaaS & PaaS Architecture')
    .setVersion('1.0.0')
    .addBearerAuth()
    .addApiKey({ type: 'apiKey', name: 'X-Tenant-Code', in: 'header' }, 'X-Tenant-Code')
    .build();

  // API docs are for development; in production only when SWAGGER_ENABLED=true.
  const swaggerEnabled = !isProduction || String(process.env.SWAGGER_ENABLED).toLowerCase() === 'true';
  if (swaggerEnabled) {
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = process.env.PORT || 3000;
  await app.listen(port, '0.0.0.0');
  console.log(`🚀 UniLMS Backend running on: http://localhost:${port}/api/v1`);
  if (swaggerEnabled) {
    console.log(`📑 Interactive Swagger Docs: http://localhost:${port}/api/docs`);
  }
}
bootstrap();
