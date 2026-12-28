import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createCrmApp } from './server/createApp.ts';
import {
  validateEncryptionKeyFormat,
  validateRuntimeSecurityConfig,
  validateSessionSecretFormat,
} from './server/securityConfig.ts';
import { flushStore, getPersistenceDiagnostics, initStoreAsync } from './server/store.ts';
import { isPostgresConfigured } from './server/postgresStore.ts';
import { closePool } from './src/db/index.ts';
import { disposeAllWhatsAppSockets, recoverLiveWhatsAppSessions } from './server/whatsapp.ts';

// Fail-closed security validation:
// - If Cloud SQL PostgreSQL is NOT configured, require both secrets immediately in production.
// - If Cloud SQL PostgreSQL IS configured, validate any explicitly provided env secrets immediately,
//   and allow missing secrets to be hydrated durably from Cloud SQL during initStoreAsync(),
//   followed by strict validateRuntimeSecurityConfig() before accepting authenticated/WA workloads.
try {
  if (!isPostgresConfigured()) {
    validateRuntimeSecurityConfig();
  } else if (process.env.NODE_ENV === 'production') {
    const errs: string[] = [];
    if ((process.env.AUTH_SESSION_SECRET || '').trim()) {
      const sCheck = validateSessionSecretFormat(process.env.AUTH_SESSION_SECRET);
      if (!sCheck.valid && sCheck.reason) errs.push(sCheck.reason);
    }
    if ((process.env.WA_AUTH_ENCRYPTION_KEY || '').trim()) {
      const eCheck = validateEncryptionKeyFormat();
      if (!eCheck.valid && eCheck.reason) errs.push(eCheck.reason);
    }
    if (errs.length > 0) {
      throw new Error(`FATAL: Production startup refused (fail-closed) due to invalid security secrets: ${errs.join(' ')}`);
    }
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Fatal security configuration error.');
  process.exit(1);
}

const { app, outgoingDispatcher } = createCrmApp();

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const distPath = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.join(distPath, 'index.html'));

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distPath));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Bind immediately to 0.0.0.0:PORT so Cloud Run health checks respond while DB hydration runs.
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`AutoRebh CRM running on http://0.0.0.0:${PORT}`);

    // Hydrate from Cloud SQL PostgreSQL (non-blocking for listener; API routes gate until ready)
    initStoreAsync()
      .then(() => {
        // Strict fail-closed check AFTER Cloud SQL secret hydration completes
        validateRuntimeSecurityConfig();

        try {
          const diag = getPersistenceDiagnostics();
          for (const w of diag.warnings) {
            console.warn(`[Storage Warning] ${w}`);
          }
          if (!diag.integrityOk) {
            console.error('[Storage Integrity Errors]', diag.integrityErrors);
          }
        } catch (storageErr) {
          console.error('[Storage Startup Check Error]', storageErr);
        }

        // Reconcile and recover pending outgoing queues safely (never blindly resends uncertain processing items)
        try {
          outgoingDispatcher.recoverOutgoingQueues();
        } catch (qErr) {
          console.error('[Outgoing Queue Recovery Error]', qErr);
        }

        // Recover previously authenticated WhatsApp sessions using encrypted credentials without clearing auth files
        recoverLiveWhatsAppSessions().catch((err) => {
          console.error('[WhatsApp Boot Recovery Error]', err);
        });
      })
      .catch((dbErr) => {
        console.error('[Storage FATAL Startup Error]', dbErr instanceof Error ? dbErr.message : dbErr);
        if (process.env.NODE_ENV === 'production') {
          process.exit(1);
        }
      });
  });

  // Graceful shutdown: close active Baileys sockets cleanly (WITHOUT logout/cred wipe), flush DB writes, close pool
  const shutdown = async (signal: string) => {
    console.info(`[Server] Received ${signal}. Closing WhatsApp sockets safely and flushing database writes...`);
    server.close();
    try {
      disposeAllWhatsAppSockets();
      outgoingDispatcher.dispose();
      await flushStore();
      await closePool();
    } catch (err) {
      console.error('[Server] Error during graceful shutdown:', err);
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });
}

startServer().catch((err) => {
  console.error('Server boot error:', err);
  process.exit(1);
});

process.on('uncaughtException', (err: Error & { code?: string }) => {
  if (err.code && (err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT' || err.code === 'EPIPE' || err.code === '57P01')) {
    console.warn('[Process Uncaught DB Exception Ignored]', err.message);
    return;
  }
  console.error('[Process Uncaught Exception]', err);
});

process.on('unhandledRejection', (reason: unknown) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  if (/Connection terminated unexpectedly|server closed the connection unexpectedly|ECONNRESET|ETIMEDOUT/i.test(msg)) {
    console.warn('[Process Unhandled Rejection Ignored]', msg);
    return;
  }
  console.error('[Process Unhandled Rejection]', reason);
});

