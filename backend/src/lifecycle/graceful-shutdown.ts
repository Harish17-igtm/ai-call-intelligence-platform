/**
 * Graceful shutdown sequence for the API process (Phase 2, Checkpoint 2.2, G4).
 *
 * Order (the database stays open while HTTP requests are still running):
 *  1. mark the process as stopping and record the requested exit code;
 *  2. start the force-stop timer;
 *  3. stop accepting HTTP connections and close idle keep-alive connections;
 *  4. wait until every HTTP connection has closed, so active requests can finish;
 *  5. only then close the database pools (this also waits for clients still in use);
 *  6. any failure is logged (error type and safe code only) and sets exit code 1;
 *  7. after a fully successful cleanup the force-stop timer is cleared, and the process ends on
 *     its own with the recorded exit code. After a failed cleanup the timer stays, as a safety
 *     net in case something still keeps the process alive.
 *
 * Signals:
 * - the first SIGTERM or SIGINT starts this sequence (exit code 0);
 * - any later signal forces an immediate exit with code 1, without a second cleanup.
 *
 * Fatal errors (uncaught exception, unhandled rejection) start the sequence with exit code 1,
 * or raise the exit code to 1 if shutdown is already running. A server that failed to start
 * claims the process for its own fatal exit path (claimFailure), and no cleanup starts after
 * that.
 *
 * Every dependency is injected, so the sequence is unit-tested without a real server, database
 * or process exit.
 */

/** The logging calls this module makes: a fields object and a fixed message, nothing else. */
export interface ShutdownLogger {
  info(fields: object, message: string): void;
  error(fields: object, message: string): void;
}

export interface ShutdownDependencies {
  /** Stops accepting connections; resolves when every HTTP connection has closed (server.close). */
  readonly closeHttpServer: () => Promise<void>;
  /** Closes idle keep-alive connections at once (server.closeIdleConnections). */
  readonly closeIdleConnections: () => void;
  /** Closes the database pools (closeDatabasePools). */
  readonly closeDatabasePools: () => Promise<void>;
  /** Closes the Redis client used by shared platform rate limiting, if present. */
  readonly closePlatformRedis?: () => Promise<void>;
  /** Records the process exit code (process.exitCode). */
  readonly setExitCode: (code: number) => void;
  /** Ends the process at once (process.exit). Used only by the force-stop paths. */
  readonly forceExit: (code: number) => void;
  /** Starts the force-stop timer and returns a function that cancels it. */
  readonly startForceTimer: (onTimeout: () => void, milliseconds: number) => () => void;
  /** Turns an error into a loggable summary: its type and an allow-listed code, never the message. */
  readonly describeError: (error: unknown) => unknown;
  readonly logger: ShutdownLogger;
  /** How long cleanup may take before the force-stop timer ends the process. */
  readonly timeoutMs: number;
}

export interface ShutdownController {
  /**
   * Starts the graceful sequence once. Later calls never start another cleanup: they only
   * raise the recorded exit code (for example to 1 after a fatal error). Resolves when cleanup
   * has finished; it never rejects.
   */
  shutdown(reason: string, exitCode: number): Promise<void>;
  /** SIGTERM / SIGINT: the first one starts shutdown(signal, 0); any later one forces an exit. */
  handleSignal(signal: NodeJS.Signals): void;
  /**
   * For a server that could not start: returns true only if nothing else has begun stopping the
   * process. The caller then runs its own fatal exit path, and no cleanup starts afterwards.
   */
  claimFailure(): boolean;
}

export const SHUTDOWN_TIMED_OUT_LOG = 'Graceful shutdown timed out; forcing exit';
export const REPEATED_SIGNAL_LOG = 'Another shutdown signal received; forcing exit';

export function createShutdownController(dependencies: ShutdownDependencies): ShutdownController {
  const { logger } = dependencies;
  let phase: 'running' | 'stopping' | 'failed' = 'running';
  let exitCode = 0;
  let cleanup: Promise<void> = Promise.resolve();

  const recordExitCode = (code: number): void => {
    exitCode = Math.max(exitCode, code);
    dependencies.setExitCode(exitCode);
  };

  const forceStop = (message: string): void => {
    logger.error({}, message);
    dependencies.forceExit(1);
  };

  async function runCleanup(cancelForceTimer: () => void): Promise<void> {
    let failed = false;

    let httpClosed: Promise<void>;
    try {
      httpClosed = dependencies.closeHttpServer();
    } catch (error: unknown) {
      httpClosed = Promise.reject(error);
    }
    try {
      dependencies.closeIdleConnections();
    } catch (error: unknown) {
      failed = true;
      logger.error({ error: dependencies.describeError(error) }, 'Error while closing idle HTTP connections');
    }
    try {
      await httpClosed;
      logger.info({}, 'API server stopped');
    } catch (error: unknown) {
      failed = true;
      logger.error({ error: dependencies.describeError(error) }, 'Error while closing the HTTP server');
    }

    // Only now, with no HTTP request left, are the database pools closed.
    try {
      await dependencies.closeDatabasePools();
      logger.info({}, 'Database pools closed');
    } catch (error: unknown) {
      failed = true;
      logger.error({ error: dependencies.describeError(error) }, 'Error while closing the database pools');
    }

    if (dependencies.closePlatformRedis !== undefined) {
      try {
        await dependencies.closePlatformRedis();
        logger.info({}, 'Platform Redis client closed');
      } catch (error: unknown) {
        failed = true;
        logger.error({ error: dependencies.describeError(error) }, 'Error while closing the platform Redis client');
      }
    }

    if (failed) {
      recordExitCode(1);
      return;
    }
    cancelForceTimer();
  }

  function shutdown(reason: string, requestedExitCode: number): Promise<void> {
    if (phase !== 'running') {
      recordExitCode(requestedExitCode);
      return cleanup;
    }
    phase = 'stopping';
    recordExitCode(requestedExitCode);
    logger.info({ reason }, 'Shutting down the API server');
    const cancelForceTimer = dependencies.startForceTimer(() => {
      forceStop(SHUTDOWN_TIMED_OUT_LOG);
    }, dependencies.timeoutMs);
    cleanup = runCleanup(cancelForceTimer);
    return cleanup;
  }

  function handleSignal(signal: NodeJS.Signals): void {
    if (phase === 'running') {
      void shutdown(signal, 0);
      return;
    }
    forceStop(REPEATED_SIGNAL_LOG);
  }

  function claimFailure(): boolean {
    if (phase !== 'running') {
      return false;
    }
    phase = 'failed';
    return true;
  }

  return { shutdown, handleSignal, claimFailure };
}
