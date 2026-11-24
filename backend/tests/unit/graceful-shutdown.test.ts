/**
 * Unit tests for the graceful shutdown sequence (src/lifecycle/graceful-shutdown.ts, G4).
 *
 * Every dependency is a fake:
 * - no HTTP server is started and no database is used;
 * - the test process is never exited (forceExit is a spy);
 * - ordering is driven by promises the test settles itself;
 * - the force-stop timer is a fake whose callback the test fires.
 *
 * All values below are fabricated.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  REPEATED_SIGNAL_LOG,
  SHUTDOWN_TIMED_OUT_LOG,
  createShutdownController,
} from '../../src/lifecycle/graceful-shutdown.js';

/** Sensitive-looking text placed in error messages; it must never reach a log call. */
const SECRET_TEXT = 'FAKE-secret postgres://fake_user:FAKE-password@db/fake_db';

/** A fake error whose message carries sensitive-looking text. */
function sensitiveError(name: string): Error {
  const error = new Error(`failed: ${SECRET_TEXT}`);
  error.name = name;
  return error;
}

function harness() {
  const events: string[] = [];
  const http = Promise.withResolvers<void>();
  const database = Promise.withResolvers<void>();
  let onTimeout: (() => void) | undefined;
  let exitCode: number | undefined;
  const cancelForceTimer = vi.fn(() => {
    events.push('force timer cleared');
  });
  const logger = {
    info: vi.fn((_fields: object, message: string) => {
      events.push(`info: ${message}`);
    }),
    error: vi.fn((_fields: object, message: string) => {
      events.push(`error: ${message}`);
    }),
  };
  const dependencies = {
    closeHttpServer: vi.fn((): Promise<void> => {
      events.push('http close started');
      return http.promise;
    }),
    closeIdleConnections: vi.fn(() => {
      events.push('idle connections closed');
    }),
    closeDatabasePools: vi.fn((): Promise<void> => {
      events.push('database close started');
      return database.promise;
    }),
    setExitCode: vi.fn((code: number) => {
      exitCode = code;
    }),
    forceExit: vi.fn((code: number) => {
      events.push(`forced exit ${String(code)}`);
    }),
    startForceTimer: vi.fn((callback: () => void, milliseconds: number) => {
      onTimeout = callback;
      events.push(`force timer started ${String(milliseconds)}`);
      return cancelForceTimer;
    }),
    describeError: (error: unknown): unknown => ({ type: error instanceof Error ? error.name : typeof error }),
    logger,
    timeoutMs: 10_000,
  };
  const controller = createShutdownController(dependencies);
  return {
    controller,
    dependencies,
    events,
    http,
    database,
    logger,
    cancelForceTimer,
    exitCode: (): number | undefined => exitCode,
    fireForceTimer: (): void => {
      if (onTimeout === undefined) {
        throw new Error('the force timer was not started');
      }
      onTimeout();
    },
  };
}

const allLogCalls = (h: ReturnType<typeof harness>): unknown[][] => [
  ...(h.logger.info.mock.calls as unknown[][]),
  ...(h.logger.error.mock.calls as unknown[][]),
];

describe('G4: shutdown order', () => {
  it('closes HTTP first, the database pools only after HTTP has closed, then clears the force timer', async () => {
    const h = harness();

    const done = h.controller.shutdown('SIGTERM', 0);
    // HTTP is still closing: the database must not be touched yet.
    expect(h.dependencies.closeDatabasePools).not.toHaveBeenCalled();
    h.http.resolve();
    h.database.resolve();
    await done;

    expect(h.events).toEqual([
      'info: Shutting down the API server',
      'force timer started 10000',
      'http close started',
      'idle connections closed',
      'info: API server stopped',
      'database close started',
      'info: Database pools closed',
      'force timer cleared',
    ]);
    expect(h.exitCode()).toBe(0);
    expect(h.dependencies.forceExit).not.toHaveBeenCalled();
    expect(h.logger.info).toHaveBeenCalledWith({ reason: 'SIGTERM' }, 'Shutting down the API server');
  });

  it('keeps the database open while an HTTP request is still active, even if a fatal error arrives meanwhile', async () => {
    const h = harness();

    const done = h.controller.shutdown('SIGINT', 0);
    // A request is still running (server.close has not called back), and a fatal error arrives.
    const duringShutdown = h.controller.shutdown('uncaughtException', 1);
    expect(duringShutdown).toBe(done);
    expect(h.dependencies.closeDatabasePools).not.toHaveBeenCalled();

    h.http.resolve(); // the last request has finished and its connection closed
    h.database.resolve();
    await done;

    expect(h.dependencies.closeDatabasePools).toHaveBeenCalledTimes(1);
    expect(h.events.indexOf('info: API server stopped')).toBeLessThan(h.events.indexOf('database close started'));
    expect(h.exitCode()).toBe(1); // the fatal error during shutdown is not hidden
  });
});

describe('G4: repeated requests and signals', () => {
  it('repeated shutdown requests never start a second cleanup', async () => {
    const h = harness();

    const first = h.controller.shutdown('SIGTERM', 0);
    const second = h.controller.shutdown('SIGTERM', 0);
    const third = h.controller.shutdown('unhandledRejection', 1);
    h.http.resolve();
    h.database.resolve();
    await Promise.all([first, second, third]);

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(h.dependencies.startForceTimer).toHaveBeenCalledTimes(1);
    expect(h.dependencies.closeHttpServer).toHaveBeenCalledTimes(1);
    expect(h.dependencies.closeDatabasePools).toHaveBeenCalledTimes(1);
    expect(h.exitCode()).toBe(1);
  });

  it('the first signal starts graceful shutdown; a second signal forces an immediate exit without a second cleanup', () => {
    const h = harness();

    h.controller.handleSignal('SIGTERM');
    expect(h.dependencies.forceExit).not.toHaveBeenCalled();
    h.controller.handleSignal('SIGINT');

    expect(h.dependencies.forceExit).toHaveBeenCalledTimes(1);
    expect(h.dependencies.forceExit).toHaveBeenCalledWith(1);
    expect(h.logger.error).toHaveBeenCalledWith({}, REPEATED_SIGNAL_LOG);
    expect(h.dependencies.closeHttpServer).toHaveBeenCalledTimes(1);
    expect(h.dependencies.startForceTimer).toHaveBeenCalledTimes(1);
  });
});

describe('G4: failures', () => {
  it('an HTTP close failure is logged safely, the database pools are still closed, and the exit code becomes 1', async () => {
    const h = harness();

    const done = h.controller.shutdown('SIGTERM', 0);
    h.http.reject(sensitiveError('ServerCloseError'));
    h.database.resolve();
    await done;

    expect(h.dependencies.closeDatabasePools).toHaveBeenCalledTimes(1);
    expect(h.logger.error).toHaveBeenCalledWith({ error: { type: 'ServerCloseError' } }, 'Error while closing the HTTP server');
    expect(h.exitCode()).toBe(1);
    expect(h.cancelForceTimer).not.toHaveBeenCalled(); // kept as a safety net after a failed cleanup
  });

  it('an HTTP close that throws synchronously is handled the same way', async () => {
    const h = harness();
    h.dependencies.closeHttpServer.mockImplementationOnce(() => {
      throw sensitiveError('ServerNotRunningError');
    });

    const done = h.controller.shutdown('SIGTERM', 0);
    h.database.resolve();
    await done;

    expect(h.dependencies.closeDatabasePools).toHaveBeenCalledTimes(1);
    expect(h.exitCode()).toBe(1);
  });

  it('a database close failure is logged safely and produces exit code 1', async () => {
    const h = harness();

    const done = h.controller.shutdown('SIGTERM', 0);
    h.http.resolve();
    h.database.reject(sensitiveError('DatabasePoolCloseError'));
    await done;

    expect(h.logger.error).toHaveBeenCalledWith(
      { error: { type: 'DatabasePoolCloseError' } },
      'Error while closing the database pools',
    );
    expect(h.exitCode()).toBe(1);
    expect(h.cancelForceTimer).not.toHaveBeenCalled();
    expect(h.dependencies.forceExit).not.toHaveBeenCalled();
  });

  it('when cleanup does not finish in time, the force-stop timer ends the process with code 1', () => {
    const h = harness();

    void h.controller.shutdown('SIGTERM', 0); // HTTP never finishes closing
    h.fireForceTimer();

    expect(h.dependencies.startForceTimer).toHaveBeenCalledWith(expect.any(Function), 10_000);
    expect(h.logger.error).toHaveBeenCalledWith({}, SHUTDOWN_TIMED_OUT_LOG);
    expect(h.dependencies.forceExit).toHaveBeenCalledWith(1);
    expect(h.dependencies.closeDatabasePools).not.toHaveBeenCalled();
  });

  it('logs never contain error messages, connection strings or secrets', async () => {
    const h = harness();

    const done = h.controller.shutdown('SIGTERM', 0);
    h.http.reject(sensitiveError('ServerCloseError'));
    h.database.reject(sensitiveError('DatabasePoolCloseError'));
    await done;
    h.controller.handleSignal('SIGINT');
    h.fireForceTimer();

    const text = JSON.stringify(allLogCalls(h));
    for (const fragment of ['FAKE-secret', 'postgres://', 'FAKE-password', 'fake_user', 'failed:']) {
      expect(text).not.toContain(fragment);
    }
  });
});

describe('G4: server start failure (existing behaviour)', () => {
  it('a server that failed to start claims the exit path; no cleanup starts afterwards', async () => {
    const h = harness();

    expect(h.controller.claimFailure()).toBe(true);
    expect(h.controller.claimFailure()).toBe(false);
    await h.controller.shutdown('uncaughtException', 1);

    expect(h.dependencies.closeHttpServer).not.toHaveBeenCalled();
    expect(h.dependencies.closeDatabasePools).not.toHaveBeenCalled();
    expect(h.dependencies.startForceTimer).not.toHaveBeenCalled();
    expect(h.exitCode()).toBe(1);
  });

  it('a start failure reported after shutdown has begun is ignored, as before', () => {
    const h = harness();

    void h.controller.shutdown('SIGTERM', 0);

    expect(h.controller.claimFailure()).toBe(false);
  });
});
